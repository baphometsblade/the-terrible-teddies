import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.104.1";
import { userIdFromAuth } from "../_shared/jwt.ts";
import { captureEdgeError } from "../_shared/sentry.ts";
import { answerSave, asError, isMissingFunction, isPlainObject, privacyArg, THROTTLE_MISSING_LINE } from "./guards.js";
import { BODY_LIMIT, readJsonBody } from "../_shared/readBody.js";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const service = createClient(url, serviceKey, { auth: { persistSession: false } });

function cors(origin: string | null) {
  const allowed = [
    Deno.env.get("ALLOWED_ORIGIN"),
    ...(Deno.env.get("DENO_ENV") !== "production"
      ? ["http://localhost:8080", "http://127.0.0.1:8090"]
      : []),
  ].filter(Boolean) as string[];
  const ok = origin && allowed.includes(origin) ? origin : (allowed[0] || "");
  return {
    "Access-Control-Allow-Origin": ok,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

async function userId(header: string | null) {
  return userIdFromAuth(header, anon, url);
}

// The address the edge saw. cf-connecting-ip is the one the platform writes.
// The right-most forwarded hop is the fallback; the left end is the caller's.
function visitorKey(req: Request) {
  const cf = (req.headers.get("cf-connecting-ip") || "").trim();
  if (cf && cf.length <= 64) return cf;
  const forwarded = req.headers.get("x-forwarded-for") || "";
  const hop = forwarded.split(",").pop()?.trim() || "";
  if (hop && hop.length <= 64) return hop;
  return "anon";
}

serve(async (req) => {
  const headers = cors(req.headers.get("Origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  try {
    const parsed = await readJsonBody(req, BODY_LIMIT.replay);
    const body = parsed.ok ? parsed.value : null;
    // `null`, a list or a number is valid JSON and not a request.
    if (!isPlainObject(body)) return json({ ok: false, error: "bad" }, 400, headers);
    const op = String(body.op || "open");
    const db = createClient(url, anon, {
      global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
      auth: { persistSession: false },
    });
    if (op === "save") {
      // Only a save needs to know here. The database reads the token itself for
      // the rest, and a tape opens for a viewer whose token nobody can check.
      const user = await userId(req.headers.get("Authorization"));
      if (!user) return json({ ok: false, error: "auth" }, 401, headers);
      const log = body.log;
      const answer = await answerSave(log, {
        // Asked before the log is walked, so a flood of saves is a flood of
        // counter updates and not of engine runs. A failure to ask (the
        // function missing, the database away) is a server error, not a free
        // pass.
        throttle: async () => {
          const { data, error } = await service.rpc("replay_throttle", {
            p_uid: user,
            p_action: "replay_save",
          });
          if (error) throw error;
          return data === true;
        },
        // Writes the log it is handed, not the one that came in: the names may
        // have been cut down to ones the bar can print, and the hash with them.
        put: async (kept: unknown) => {
          const { data, error } = await service.rpc("replay_put", {
            p_owner: user,
            p_opponent: null,
            p_match: null,
            p_log: kept,
          });
          if (error) {
            console.error("replay put", error);
            return { ok: false, error: "server" };
          }
          return data;
        },
        // Hears what the save turns into an answer: a pace that cannot be asked
        // (the player gets 'server' and cannot fix it) and an engine that throws
        // on a log. Both reach the reporter as an Error it can group, and a
        // database that has not had replay_throttle yet is named in the log for
        // whoever reads it.
        report: (err: unknown) => {
          console.error("replay save", err);
          if (isMissingFunction(err)) console.error(THROTTLE_MISSING_LINE);
          captureEdgeError(asError(err), "replay-save");
        },
      });
      return json(answer, 200, headers);
    }
    // A signed-out open is paced on the visitor, then opened with the service
    // role. The database would otherwise see only this function's address and
    // put every signed-out viewer in one bucket. A token nobody can check
    // still goes to replay_open, which reads the token itself.
    if (op === "open") {
      let viewer: string | null | undefined;
      try {
        viewer = await userId(req.headers.get("Authorization"));
      } catch {
        viewer = undefined;
      }
      if (viewer === null) {
        const paced = await service.rpc("lookup_visitor", {
          p_key: visitorKey(req),
          p_action: "lookup_replay",
        });
        if (paced.error) throw paced.error;
        if (paced.data !== true) return json({ ok: false, error: "slow" }, 200, headers);
        const opened = await service.rpc("replay_open_as", {
          p_viewer: null,
          p_id: body.id || null,
          p_code: body.code || "",
        });
        if (opened.error) return json({ ok: false, error: "server" }, 200, headers);
        return json(opened.data, 200, headers);
      }
    }
    const { data, error } = await db.rpc(
      op === "mine" ? "replay_mine"
        : op === "feed" ? "replay_feed"
          : op === "for-match" ? "replay_for_match"
            : op === "star" ? "replay_star"
              : op === "share" ? "replay_share"
                : op === "unshare" ? "replay_unshare"
                  : "replay_open",
      op === "open" ? { p_id: body.id || null, p_code: body.code || "" }
        : op === "for-match" ? { p_match: body.matchId }
          : op === "star" ? { p_id: body.id, p_on: !!body.on }
            : op === "share" ? { p_id: body.id, p_privacy: privacyArg(body.privacy) }
              : op === "unshare" ? { p_id: body.id }
                : {},
    );
    if (error) return json({ ok: false, error: "server" }, 200, headers);
    return json(data, 200, headers);
  } catch (err) {
    console.error("replay", err);
    return json({ ok: false, error: "server" }, 500, headers);
  }
});

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}
