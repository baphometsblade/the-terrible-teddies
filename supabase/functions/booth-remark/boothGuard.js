// Decisions for the optional booth commentator. Plain JS so Vitest can
// reach them: there is no Deno in CI. The Gemini key never belongs in a
// URL, a client bundle, or a response body.

import { COMMENTATOR_PROMPT, OPPONENT_PERSONA } from '../../../src/lib/boothPrompt.js';
import {
  acceptBoothLine,
  sanitizeHeat,
  sanitizeSituation,
} from '../../../src/lib/boothFilter.js';
import { resolveOrigin } from '../create-checkout-session/checkoutGuards.js';

export const BOOTH_MODEL = 'gemini-2.5-flash';

export const GEMINI_GENERATE_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/${BOOTH_MODEL}:generateContent`;

export { acceptBoothLine, resolveOrigin, sanitizeHeat, sanitizeSituation };

export function allowedOrigins(allowedOrigin, denoEnv) {
  return [
    allowedOrigin,
    ...(denoEnv !== 'production'
      ? ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:8080']
      : []),
  ].filter(Boolean);
}

export function corsHeaders(requestOrigin, allowedOrigin, denoEnv) {
  const origin = resolveOrigin(requestOrigin, allowedOrigins(allowedOrigin, denoEnv));
  return {
    'Access-Control-Allow-Origin': origin ?? '',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}

export function readRemarkRequest(body) {
  const src = body && typeof body === 'object' ? body : {};
  return {
    situation: sanitizeSituation(src.situation) || 'A turn is starting at the bar. Comment on it.',
    heat: sanitizeHeat(src.heat),
  };
}

export function geminiRequestBody(situation, heat) {
  const asked = readRemarkRequest({ situation, heat });
  return {
    systemInstruction: {
      parts: [{
        text: `${COMMENTATOR_PROMPT}\n\n${OPPONENT_PERSONA}\nHeat: ${asked.heat}.`,
      }],
    },
    contents: [{
      role: 'user',
      parts: [{ text: asked.situation }],
    }],
    generationConfig: { temperature: 0.9, maxOutputTokens: 50 },
  };
}

export function geminiHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };
}

export function modelText(data) {
  return data?.candidates?.[0]?.content?.parts?.[0]?.text;
}

/** Server answer: a filtered line, or null so the client stays canned. */
export function remarkFromModel(data) {
  return { line: acceptBoothLine(modelText(data)) };
}
