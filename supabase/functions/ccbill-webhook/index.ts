// ════════════════════════════════════════════════════════════════════════════
//  GO-LIVE GATE. Do not set CCBILL_SALT, and do not build the shop with
//  VITE_PAYMENT_PROVIDER=ccbill, until ONE of these is true:
//
//    A. CCBill itself confirms the billed amount for the transactionId before
//       a credit (a DataLink transaction lookup, signed with its own secret).
//       NOT BUILT. It cannot be tested offline.
//    B. CCBILL_WEBHOOK_IPS is set and the address header has been proved
//       against the real platform, end to end: a forged request is refused and
//       a CCBill test post is accepted (docs/payments-ccbill.md, "Prove the
//       address header").
//
//  Why. The digest checked below is MD5(subscriptionId + "1" + salt). It
//  covers the subscription id and NOTHING else. The user, the bundle, the
//  price, the currency and the transaction id are read from the same unsigned
//  post, and the price is compared with the post's own claim of it. CCBill
//  returns that digest to the buyer's browser when a dynamic-pricing sale is
//  approved (its documentation; not checkable offline), so anyone who completes
//  one 0.99 sale holds a (subscriptionId, digest) pair that authenticates a
//  post naming ANY account, ANY bundle at its own price and a fresh
//  transactionId: a gem mint. The same pair also signs Refund, Chargeback and
//  Void posts, which claw gems back from whoever the post names.
//
//  What is in place, and what it does not do:
//    - In production this function answers 500 unless an IP allowlist is set,
//      and reads the caller's address from one platform-set header only
//      (webhook.js, clientIpFromHeaders), never from x-real-ip.
//    - purchases.payment_intent is unique (20261212110000), so one captured
//      pair buys one credit, not unlimited ones. That one is still credited at
//      whatever bundle and price the forger names (a 0.99 sale can mint one
//      gems_mega), so only A or B stops a forged post.
// ════════════════════════════════════════════════════════════════════════════
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.104.1";
import {
  ACTION, authenticateWebhook, routeEvent, saleCredit,
  fulfillmentSuccessResponse, fulfillmentErrorResponse, reversalResponse,
  parseWebhookIps, clientIpFromHeaders, mergeWebhookPayload, parseWebhookBody,
  eventCreatedSeconds, webhookConfigProblem,
} from "./webhook.js";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
);

// Authoritative prices in USD cents. Must match the other three tables.
// The credit uses this, never the price echoed in a custom field.
const GEM_BUNDLES: Record<string, { gems: number; bonus: number; price: number }> = {
  gems_small:      { gems: 50,   bonus: 0,   price: 99 },
  gems_medium:     { gems: 150,  bonus: 10,  price: 299 },
  gems_large:      { gems: 500,  bonus: 50,  price: 999 },
  gems_huge:       { gems: 1200, bonus: 200, price: 1999 },
  gems_mega:       { gems: 3000, bonus: 750, price: 4999 },
  starter_bundle:  { gems: 300,  bonus: 0,   price: 499 },
  weekly_gem_pass: { gems: 350,  bonus: 0,   price: 599 },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const salt = Deno.env.get("CCBILL_SALT") ?? "";
  const allowlist = parseWebhookIps(Deno.env.get("CCBILL_WEBHOOK_IPS"));
  // Before the body is even read: a deployment that is missing its salt, or in
  // production its allowlist, takes no post at all (see the go-live gate).
  const problem = webhookConfigProblem({ salt, allowlist, env: Deno.env.get("DENO_ENV") });
  if (problem) {
    console.error("Webhook not configured:", problem);
    return new Response("Webhook not configured", { status: 500 });
  }

  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > 65536) {
    return new Response("Invalid body", { status: 400 });
  }

  let text: string;
  try {
    text = await req.text();
  } catch (err) {
    console.error("Unreadable webhook body:", err);
    return new Response("Unreadable body", { status: 400 });
  }
  if (new TextEncoder().encode(text).length > 65536) {
    return new Response("Invalid body", { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = parseWebhookBody(text, req.headers.get("content-type"));
  } catch (err) {
    console.error("Webhook body rejected:", err);
    return new Response("Invalid body", { status: 400 });
  }

  const query = Object.fromEntries(new URL(req.url).searchParams.entries());
  const merged = mergeWebhookPayload(query, body);
  if (merged.error || !merged.payload) {
    return new Response("Event type mismatch", { status: 400 });
  }
  const payload = merged.payload;

  // One header, named by CCBILL_WEBHOOK_IP_HEADER (default cf-connecting-ip),
  // that the platform sets and a caller cannot. Missing means denied.
  const ip = clientIpFromHeaders(req.headers, Deno.env.get("CCBILL_WEBHOOK_IP_HEADER"));
  const auth = authenticateWebhook(payload, { salt, allowlist, ip });
  if (!auth.ok) {
    // The address goes in the log so that a header which is not the one the
    // platform sets shows up as "no client address", not as a silent 403.
    console.error("Webhook rejected:", auth.error, ip ?? "no client address");
    return new Response(auth.error ?? "Forbidden", { status: auth.status });
  }

  const route = routeEvent(payload);

  if (route.action === ACTION.FULFILL) {
    const credit = saleCredit(payload, GEM_BUNDLES);
    if (!credit.ok || !credit.rpc) {
      console.error("Refusing to credit:", credit.error);
      return new Response(credit.error ?? "Refused", { status: credit.status ?? 500 });
    }
    try {
      const { data: outcome, error: rpcError } = await supabase.rpc("fulfill_gem_purchase", credit.rpc);
      if (rpcError) {
        const decision = fulfillmentErrorResponse(rpcError);
        console.error("Fulfillment failed:", decision.outcome, credit.rpc.p_session_id, rpcError);
        const message = decision.outcome === "one_per_account_refund_required"
          ? "Duplicate one-per-account sale was not credited; refund it in CCBill"
          : "Fulfillment failed";
        return new Response(message, { status: decision.status });
      }
      const done = fulfillmentSuccessResponse(outcome);
      return json(done.body, done.status);
    } catch (err) {
      console.error("Fulfillment error:", err);
      return new Response("Fulfillment failed", { status: 500 });
    }
  }

  if (route.action === ACTION.REVERSE) {
    try {
      const { data: outcome, error: rpcError } = await supabase.rpc("reverse_gem_purchase", {
        p_payment_intent: route.paymentIntent,
        p_reason: route.reversalReason,
      });
      if (rpcError) {
        console.error("Reversal failed:", rpcError, route.paymentIntent);
        return new Response("Reversal failed", { status: 500 });
      }
      const now = Math.floor(Date.now() / 1000);
      const created = eventCreatedSeconds(payload) ?? now;
      const done = reversalResponse(outcome, created, now);
      return json(done.body, done.status);
    } catch (err) {
      console.error("Reversal error:", err);
      return new Response("Reversal failed", { status: 500 });
    }
  }

  return json({ received: true, ignored: route.ignored ?? "unhandled" });
});
