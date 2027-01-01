import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.104.1";
import webpush from "npm:web-push@3.6.7";
import { serviceRoleAuthorizedAny } from "./auth.js";
import { deliverOutbox, findOutbox, outboxFromRequest, pushContext } from "./deliver.js";
import { withSentry } from "../_shared/sentry.ts";
import { BODY_LIMIT, readJsonBody } from "../_shared/readBody.js";

// Database webhooks call this with the service role key. config.toml keeps
// verify_jwt = true, so the gateway rejects a missing or bad token. The
// function also compares the bearer, in constant time, to
// SUPABASE_SERVICE_ROLE_KEY. Decoding the payload is not a check: a forged
// token can claim role=service_role, and a deploy with --no-verify-jwt
// would otherwise let it through.

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });

serve(withSentry("send-push", async (req) => {
  if (req.method !== "POST") return json({ ok: false, reason: "method" }, 405);
  // The platform now injects the new sb_secret_ key as
  // SUPABASE_SERVICE_ROLE_KEY. That value is not a JWT, so it cannot pass
  // the gateway's verify_jwt check. The database webhook therefore sends
  // the legacy service_role JWT, stored as PUSH_SERVICE_ROLE_JWT. The
  // supabase-js client below still uses SUPABASE_SERVICE_ROLE_KEY, which
  // is the working admin key on this project.
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const webhookJwt = Deno.env.get("PUSH_SERVICE_ROLE_JWT") ?? "";
  if (!serviceRoleAuthorizedAny(req.headers.get("Authorization"), [webhookJwt, serviceKey])) {
    return json({ ok: false, reason: "forbidden" }, 401);
  }

  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
  const subject = Deno.env.get("VAPID_SUBJECT") ?? "";
  if (!publicKey || !privateKey || !subject) {
    return json({ ok: false, reason: "unconfigured" }, 503);
  }

  const parsed = await readJsonBody(req, BODY_LIMIT.push);
  if (!parsed.ok) return json({ ok: false, reason: "missing" }, 400);
  const body = parsed.value;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  );

  let record = outboxFromRequest(body);
  const outboxId = body && typeof body === "object" && "outbox_id" in body
    ? String((body as { outbox_id?: string }).outbox_id || "")
    : "";
  if (!record && outboxId) record = await findOutbox(supabase, outboxId);
  if (!record) return json({ ok: false, reason: "missing" }, 400);
  if (record.sent_at) return json({ ok: true, sent: 0, reason: "sent" });

  webpush.setVapidDetails(subject, publicKey, privateKey);

  const result = await deliverOutbox(record, pushContext(supabase, webpush));

  // Every device that could be tried failed, so the row stays unsent (sent_at
  // null) and this is not a 2xx: the webhook's response log shows it, and
  // posting {"outbox_id": "<id>"} again replays it. A Sentry report would be
  // noise: the push service said no, the function did not break.
  if (result.retry) {
    console.warn("send-push: left unsent", record.id, JSON.stringify(result.statuses));
    return json({ ok: false, reason: "retry", ...result }, 503);
  }
  return json({ ok: true, ...result });
}));
