// Optional booth commentator. The browser never sees the Gemini key and
// never calls Google: it asks this function, which holds GEMINI_API_KEY,
// filters the model line, and otherwise answers { line: null } so the
// canned booth stays the log. verify_jwt is on.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { userIdFromAuth } from "../_shared/jwt.ts";
import {
  GEMINI_GENERATE_URL,
  corsHeaders,
  geminiHeaders,
  geminiRequestBody,
  modelText,
  readRemarkRequest,
  remarkFromModel,
} from "./boothGuard.js";
import { BODY_LIMIT, readJsonBody } from "../_shared/readBody.js";

const url = Deno.env.get("SUPABASE_URL") ?? "";
const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const GEMINI_TIMEOUT_MS = 8_000;
const MIN_GAP_MS = 1_500;
const lastCall = new Map<string, number>();

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

serve(async (req) => {
  const headers = corsHeaders(
    req.headers.get("Origin"),
    Deno.env.get("ALLOWED_ORIGIN"),
    Deno.env.get("DENO_ENV"),
  );

  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ line: null }, 405, headers);

  let user: string | null;
  try {
    user = await userIdFromAuth(req.headers.get("authorization"), anon, url);
  } catch (error) {
    // Nobody could check the token. The canned booth has this turn.
    console.error(`booth-remark: ${error instanceof Error ? error.message : "failed"}`);
    return json({ line: null }, 200, headers);
  }
  if (!user) return json({ line: null }, 401, headers);

  const apiKey = Deno.env.get("GEMINI_API_KEY") ?? "";
  if (!apiKey) return json({ line: null, unconfigured: true }, 200, headers);

  const now = Date.now();
  const previous = lastCall.get(user) ?? 0;
  if (now - previous < MIN_GAP_MS) return json({ line: null }, 200, headers);
  lastCall.set(user, now);

  let payload: unknown = {};
  const parsed = await readJsonBody(req, BODY_LIMIT.booth);
  if (parsed.ok) payload = parsed.value;
  else if (parsed.reason === "too_large") return json({ line: null }, 200, headers);
  const asked = readRemarkRequest(payload);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  try {
    const res = await fetch(GEMINI_GENERATE_URL, {
      method: "POST",
      headers: geminiHeaders(apiKey),
      body: JSON.stringify(geminiRequestBody(asked.situation, asked.heat)),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.error(`booth-remark: Gemini answered ${res.status}`);
      // A key or a model it will not serve is the same next turn: stop asking.
      const unconfigured = [400, 401, 403, 404].includes(res.status);
      return json({ line: null, ...(unconfigured ? { unconfigured } : {}) }, 200, headers);
    }
    const data = await res.json();
    if (!modelText(data)) {
      console.error(`booth-remark: no text, finishReason ${data?.candidates?.[0]?.finishReason ?? "none"}`);
    }
    return json(remarkFromModel(data), 200, headers);
  } catch (error) {
    console.error(`booth-remark: ${error instanceof Error ? error.name : "failed"}`);
    return json({ line: null }, 200, headers);
  } finally {
    clearTimeout(timer);
  }
});
