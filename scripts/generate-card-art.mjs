/**
 * Card-art generator: renders every card's illustration through a
 * self-hosted Stable Diffusion endpoint (Fooocus via Fooocus-API, or any
 * AUTOMATIC1111-compatible /sdapi server) and writes CSP-safe static
 * assets to public/cards/<id>.webp — the ArtOrEmoji slot picks them up
 * with zero code changes.
 *
 * Run with vite-node so the store's `@/` aliases resolve and ALL_CARDS
 * stays the single source of truth:
 *
 *   FOOOCUS_URL=https://<your-tunnel-or-lan-host> npm run art:generate
 *
 * The endpoint must be reachable FROM THIS MACHINE. A Fooocus instance on
 * your own box needs a tunnel (e.g. `cloudflared tunnel --url http://127.0.0.1:8888`
 * against Fooocus-API, or ngrok) unless you run this repo on the same LAN.
 *
 * Env:
 *   FOOOCUS_URL     required. Base URL of the endpoint.
 *   FOOOCUS_FLAVOR  'fooocus' (Fooocus-API, default) | 'a1111' (AUTOMATIC1111 webui --api)
 *   FOOOCUS_AUTH    optional. Sent as the Authorization header verbatim.
 *
 *   ART_MONITOR_PORT  port for the forced progress dashboard (default 8877)
 *   ART_SFW           1/true/yes/on strips the raunchy register marker
 *   ART_HEAT          naughty | nasty. Appends a short legacy heat tail
 *                     after the scene. Ignored when ART_SFW is set. Opt-in:
 *                     the default deck is already at CLIP's 77-token ceiling.
 *
 * Flags:
 *   --only 1,6,30      generate only these card ids
 *   --force            regenerate even if public/cards/<id>.webp exists
 *   --dry-run          print every prompt and exit
 *   --manifest <path>  write the prompts as JSON for the python diffusers
 *                      runner, then exit
 *   --monitor          keep the dashboard serving after the batch finishes
 *   --no-monitor       skip the dashboard entirely (CI / headless)
 *   --self-test        run against a built-in mock server (no endpoint needed)
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import sharp from 'sharp';
import { startMonitor, statusWriter, openInBrowser } from './art-monitor.mjs';
import { writeCardVariants } from './lib/card-art-variants.mjs';
import { bibleFor } from './bear-bibles.mjs';

// The game store touches localStorage at import time (zustand persist);
// stub it before pulling in ALL_CARDS.
globalThis.localStorage ??= {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
const { ALL_CARDS } = await import('@/stores/gameStore');
// fur/visual/scene were split out of ALL_CARDS into a store-adjacent data
// file so they don't ship in the client bundle (see src/data/cardArt.js for
// why). Re-merge them here so promptFor() and everything below sees the same
// shape it always did.
const { CARD_ART } = await import('@/data/cardArt');
const { heatClause } = await import('@/lib/nsfwArt.js');

// Chuck's goons (GameBoard.jsx opponent deck, base stats). They have no
// descriptions in code, so the character lines live here.
const GOONS = [
  { id: 101, name: 'Repo Ted', type: 'action', medium: '80s toy-commercial VHS still', fur: 'gunmetal grey', visual: 'adult burly bear in a hi-vis vest and cap with a tow hook', scene: 'Hooking a tiny toy car onto his toy tow truck while a smaller teddy protests.' },
  { id: 102, name: 'Loan-Shark Larry', type: 'action', medium: 'aquarium-glass photo', fur: 'silver white', visual: 'adult sleek bear in a shark-fin hat and pinstripe suit, gold tooth', scene: 'Counting a fat stack of cash at a desk while sharks circle in the tank wall behind.' },
  { id: 103, name: 'Off-the-Grid Greg', type: 'action', medium: 'corkboard flash photo', fur: 'sand beige', visual: 'adult twitchy bear in tinfoil and a foil hat, mismatched button eyes', scene: 'Ripping a coiled phone cord from the wall in front of a corkboard of red string and maps.' },
  { id: 104, name: 'Unhinged Cuddles', type: 'action', medium: '80s horror VHS cover', fur: 'bubblegum pink', visual: 'adult bear with a too-wide stitched grin, stuffing bursting from popped seams', scene: 'Lunging for a hug out of a dark green hallway on a scuffed tape cover.' },
  { id: 105, name: 'Whiskey Whiskers', type: 'action', medium: 'Victorian caricature watercolour', fur: 'russet ginger', visual: 'adult grizzled big-headed bear with a vast whiskey-soaked handlebar moustache', scene: 'Stroking the moustache like a professor in a green leather club chair, a tiny tumbler in paw.' },
  { id: 106, name: 'Landlord Lucifur', type: 'action', medium: 'Renaissance hellscape panel', fur: 'crimson black', visual: 'adult horned bear with a pitchfork and a huge ring of keys', scene: 'Collecting rent from a queue of tiny teddy tenants in a fiery underworld tenement.' },
  { id: 108, name: 'Void Where Prohibited', type: 'action', medium: 'glitch art', fur: 'matte void black', visual: 'adult bear with glowing hollow eyes melting into corrupted pixels', scene: 'Perched on a broken TV leaking colour bars, half of him datamoshed away.' },
];

// Kept terse on purpose: CLIP truncates at 77 tokens, so subject identity
// and the raunchy dive-bar mood must land before any tail gets clipped.
//
// Note this is only a FALLBACK, for a card with no `scene` of its own — and
// there is no such card: cardSchema.test.js fails the build unless every entry
// in CARD_ART has a non-empty, unique `scene`, and the GOONS below all carry
// one inline. So MOOD contributes nothing to any prompt actually sent, and
// trimming words out of it saves no tokens. Left in place as the guard rail it
// is; just don't optimise it expecting an effect.
const MOOD = 'warm dive-bar bokeh, amber light, hyper detailed';

// Cards whose prompt exceeds CLIP's window, and so has its `scene` tail
// silently discarded. Verified empty — every one of the 72 prompts fits, and
// the set peaks at exactly 77.
//
// It was previously listed as [6, 19, 20, 21, 53, 55, 58, 60, 66, 68] at
// "78-81 tokens". That measurement was an encoding artefact, not a real
// overrun. Every prompt separates subject from scene with an em-dash (U+2014);
// read the text as cp1252 rather than UTF-8 — the Windows console default, the
// same trap that was crashing the Python runner on its own progress glyphs —
// and that single character becomes three mojibake characters worth about four
// extra tokens. Re-measuring with the em-dash deliberately mis-decoded
// reproduces that exact ten-id list and that exact 78-81 range, because those
// are precisely the ten prompts sitting within four tokens of the ceiling.
//
// So: nothing needs rewording. Don't rewrite ten jokes to fix a mojibake.
// Re-measure any time with `npm run art:tokens` (scripts/check-art-tokens.py),
// which runs CLIP's real tokenizer and pins the encoding so this can't recur.
export const CARD_ART_OVERLONG = [];
const NEGATIVE =
  'cartoon, illustration, drawing, flat colors, cel shading, text, letters, watermark, ' +
  'logo, signature, human, person, extra limbs, deformed, blurry, frame, border';
// Whether this list does anything depends on WHICH runner renders:
//
//   - This script (Fooocus / A1111 endpoints) always sends it. Fooocus applies
//     its own guidance (no value is passed below), A1111 runs at cfg_scale 7,
//     so on these paths the negatives are live.
//   - scripts/generate-card-art-diffusers.py (manifest from --manifest) reads
//     SD_GUIDANCE, default 0.0 for sdxl-turbo, and at 0.0 it does not send the
//     negative at all — classifier-free guidance is off, so it could not act.
//     The shipped deck was rendered that way, so for the art actually in
//     public/cards/ this list constrained nothing.
//
// SD_GUIDANCE is read ONLY by the diffusers runner. Setting it on an
// `npm run art:generate` command line changes nothing.

// Raunchy R-rated-comedy art direction: worn plush bears living badly.
//
// Every card carries three hand-authored fields, because names and descriptions
// are jokes ("It felt nice for exactly one second") and give a diffusion model
// nothing to paint: `fur` (colour), `visual` (build/wardrobe/props) and `scene`
// (action, camera, setting, lighting).
//
// Two rules are load-bearing, both learned by shipping the failure first:
//   1. Colour leads and is stated twice. The prior for "teddy bear" is
//      overwhelmingly brown plush; a colour buried mid-sentence loses to it.
//   2. Composition is per-card. A shared "chest-up, facing viewer, centered,
//      blurred background" made 41 bears read as recolours of one portrait
//      however different their fur and wardrobe were, so there is no global
//      framing tail at all now.
//
// Segment order doubles as a truncation strategy: CLIP hard-cuts at 77 tokens
// and silently drops the overflow, so medium, colour and subject are
// front-loaded and the scene's lighting clause sits last — an overflow costs an
// adjective rather than a wardrobe. Check with `--dry-run` after editing.
// Adult register. The game is an 18+ dive-bar comedy, so this is ON by default;
// set ART_SFW=1 for a tamer pass. It pushes the tone to the raunchy, crude,
// suggestive, morning-after end the writing already lives at — innuendo and bad
// decisions, deliberately NOT explicit anatomy or sex acts (the subjects are
// plush toys and the joke is the squalor, not pornography).
//
// The marker sits EARLY — right after the medium/colour clause, before the
// per-card subject — so CLIP's 77-token cut can never drop it.
//
// It is also kept to TWO WORDS, and that is not cosmetic. Measured with the
// real CLIP tokenizer (openai/clip-vit-large-patch14), the SFW prompt set peaks
// at 76 of the 77 available tokens — one token of headroom. The first version
// of this marker was ", raunchy adult NSFW comedy, risqué, suggestive" (~13
// tokens), which pushed 29 of 72 prompts over the limit, peaking at 89. What
// CLIP discarded was the tail: the `scene` clause — the per-card action, camera
// and lighting that exists precisely to stop every bear reading as the same
// portrait. So the NSFW pass was silently destroying the differentiation an
// earlier pass had been built to add, on 40% of the set, with no error anywhere.
//
// Keep this short. src/data/cardArt.test.js fails the build if any prompt
// exceeds the budget, so an overlong marker or scene is caught rather than
// silently truncated.
const SFW = /^(1|true|yes|on)$/i.test(process.env.ART_SFW ?? '');
const ADULT = SFW ? '' : ', raunchy NSFW';
// Legacy naughty/nasty tail from teddy-mischief-mania. Empty unless ART_HEAT
// is set, and empty again when ART_SFW is on, so a tamer pass stays tamer.
const HEAT = heatClause(process.env);
const tail = HEAT ? ` ${HEAT}` : '';

const promptFor = (card) => {
  const subject = card.visual || card.description || card.name;
  const scene = card.scene || MOOD;
  if (card.type === 'trap' || card.type === 'special') {
    return `Product photo${ADULT}, single object filling the frame — ${subject}. ${scene}${tail}`;
  }
  const fur = card.fur ? `${card.fur} ` : '';
  // Each bear names its own medium (cartoon cel, woodblock, thermal camera...).
  // A fixed "RAW photo" lead shot every bear as the same plush photograph.
  const medium = card.medium || 'RAW photo';
  return `${medium}, ${fur}plush teddy bear, ${fur}fur${ADULT} — ${subject}. ${scene}${tail}`;
};

// Non-brown bears fight the model's brown-plush prior, so they get an
// anti-brown negative. Sent on every request by this script; the diffusers
// runner sends it only when SD_GUIDANCE > 0, and drops it otherwise.
const BROWNISH = /brown|tan|chocolate|espresso|caramel|amber|auburn|khaki|russet|beige|oxblood/i;
const negativeFor = (card) =>
  card.type === 'action' && card.fur && !BROWNISH.test(card.fur)
    ? `${NEGATIVE}, brown fur, tan fur, beige fur`
    : NEGATIVE;

const seedFor = (id) => {
  // Numbered cards keep the seeds they were rendered with. A prefixed id
  // hashes to its own stable seed instead of becoming NaN.
  if (typeof id === 'number' && Number.isFinite(id)) return 40_000 + id * 97;
  let h = 2166136261;
  const text = String(id);
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return 40_000 + (h >>> 0) % 1_000_000;
};

// ---------------------------------------------------------------------------
// Endpoint flavors
// ---------------------------------------------------------------------------
async function callFooocus(base, auth, prompt, seed, negative = NEGATIVE) {
  const res = await fetch(`${base.replace(/\/$/, '')}/v1/generation/text-to-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify({
      prompt,
      negative_prompt: negative,
      style_selections: ['Fooocus V2', 'Fooocus Sharp'],
      performance_selection: 'Speed',
      aspect_ratios_selection: '896*1152',
      image_number: 1,
      image_seed: seed,
      require_base64: true,
      async_process: false,
    }),
  });
  if (!res.ok) throw new Error(`Fooocus-API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const first = Array.isArray(data) ? data[0] : data.images?.[0] ?? data[0];
  const b64 = first?.base64 ?? first;
  if (typeof b64 !== 'string' || b64.length < 100) {
    throw new Error(`Fooocus-API returned no image (finish_reason: ${first?.finish_reason ?? 'unknown'})`);
  }
  return Buffer.from(b64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
}

async function callA1111(base, auth, prompt, seed, negative = NEGATIVE) {
  const res = await fetch(`${base.replace(/\/$/, '')}/sdapi/v1/txt2img`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify({
      prompt,
      negative_prompt: negative,
      width: 896,
      height: 1152,
      seed,
      steps: 30,
      cfg_scale: 7,
    }),
  });
  if (!res.ok) throw new Error(`A1111 ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const b64 = data.images?.[0];
  if (typeof b64 !== 'string' || b64.length < 100) throw new Error('A1111 returned no image');
  return Buffer.from(b64, 'base64');
}

// ---------------------------------------------------------------------------
// Post-processing: 3:4 cover crop, webp stepped down to <= 150 KB
// ---------------------------------------------------------------------------
async function toCardWebp(buf) {
  for (const quality of [85, 75, 65, 55]) {
    const out = await sharp(buf)
      .resize(768, 1024, { fit: 'cover', position: 'attention' })
      .webp({ quality })
      .toBuffer();
    if (out.length <= 150 * 1024) return out;
  }
  // Last resort: smaller canvas, regardless of budget.
  return sharp(buf).resize(576, 768, { fit: 'cover' }).webp({ quality: 50 }).toBuffer();
}

// ---------------------------------------------------------------------------
// Built-in mock endpoint (--self-test): serves a generated placeholder PNG in
// both flavors so the whole pipeline can be exercised without a real backend.
// ---------------------------------------------------------------------------
async function startMockServer() {
  const png = await sharp({
    create: { width: 896, height: 1152, channels: 3, background: { r: 42, g: 27, b: 61 } },
  }).png().toBuffer();
  const body = png.toString('base64');
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url.includes('/v1/generation/')) res.end(JSON.stringify([{ base64: body, finish_reason: 'SUCCESS' }]));
      else if (req.url.includes('/sdapi/')) res.end(JSON.stringify({ images: [body] }));
      else { res.statusCode = 404; res.end('{}'); }
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  const has = (f) => args.includes(f);
  const argOf = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

  const selfTest = has('--self-test');
  const outDir = selfTest
    ? fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'card-art-'))
    : path.resolve('public/cards');

  let mock = null;
  let base = process.env.FOOOCUS_URL;
  let flavor = (process.env.FOOOCUS_FLAVOR ?? 'fooocus').toLowerCase();
  const auth = process.env.FOOOCUS_AUTH ?? null;

  const cards = [...ALL_CARDS.map((c) => ({ ...c, ...(CARD_ART[c.id] ?? {}) })), ...GOONS];
  const onlyRaw = argOf('--only');
  const only = onlyRaw
    ? onlyRaw.split(',').map((part) => part.trim()).filter(Boolean).map((part) => (
      /^[1-9]\d*$/.test(part) ? Number(part) : part
    ))
    : null;
  const asked = cards.filter((c) => !only || only.includes(c.id));

  if (has('--dry-run')) {
    for (const c of asked) console.log(`#${c.id} [seed ${seedFor(c.id)}] ${promptFor(c)}\n`);
    console.log(`${asked.length} cards.`);
    return;
  }

  // A card with a guard is one whose first picture read as a child's toy. The
  // short prompts here cannot carry what the redraw needs (docs/ART_DIRECTION.md,
  // "The grown guard"), so only art:fooocus draws it.
  const guarded = asked.filter((c) => bibleFor(c.id)?.guard);
  const todo = asked.filter((c) => !guarded.includes(c));
  if (guarded.length) {
    console.log(`left out ${guarded.length}: npm run art:fooocus -- --force --only ${guarded.map((c) => c.id).join(',')} --out-root ../art-preview`);
  }

  // Machine-readable prompt manifest, so external backends (e.g. a python
  // diffusers runner) can reuse the exact same prompts and seeds.
  const manifestPath = argOf('--manifest');
  if (manifestPath) {
    const manifest = todo.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      prompt: promptFor(c),
      negative: negativeFor(c),
      seed: seedFor(c.id),
    }));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    console.log(`wrote ${manifest.length} prompts to ${manifestPath}`);
    return;
  }

  if (selfTest) {
    mock = await startMockServer();
    base = mock.url;
  }
  if (!base) {
    console.error(
      'FOOOCUS_URL is not set.\n' +
      'Point it at a reachable Fooocus-API (or A1111 --api) endpoint, e.g.\n' +
      '  FOOOCUS_URL=https://your-tunnel.example npm run art:generate\n' +
      'From a cloud session your local instance needs a tunnel:\n' +
      '  cloudflared tunnel --url http://127.0.0.1:8888   (Fooocus-API default port)'
    );
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const call = flavor === 'a1111' ? callA1111 : callFooocus;
  let done = 0, skipped = 0, failed = 0;

  // Live dashboard — forced on for every generation run so there's always
  // a window to watch (opt out with --no-monitor; self-test stays headless).
  let monitorServer = null;
  const wantMonitor = !has('--no-monitor') && !selfTest;
  if (wantMonitor) {
    monitorServer = await startMonitor({ dir: outDir });
    openInBrowser(`http://127.0.0.1:${Number(process.env.ART_MONITOR_PORT ?? 8877)}`);
  }
  const pending = todo.filter((c) => has('--force') || !fs.existsSync(path.join(outDir, `${c.id}.webp`)));
  const status = statusWriter(pending);

  for (const card of todo) {
    const dest = path.join(outDir, `${card.id}.webp`);
    if (!has('--force') && fs.existsSync(dest)) { skipped++; continue; }
    const t0 = Date.now();
    status.generating(card.id);
    try {
      // Pass the per-card negative (anti-brown for non-brown bears) — the
      // endpoint runners previously ignored it and always sent the global
      // NEGATIVE, so the brown-plush prior was never fought at generation time.
      const raw = await call(base, auth, promptFor(card), seedFor(card.id), negativeFor(card));
      const webp = await toCardWebp(raw);
      fs.writeFileSync(dest, webp);
      // Thumb and mid sizes, WebP and AVIF, beside the new master, so the
      // card is served like every other (scripts/lib/card-art-variants.mjs).
      await writeCardVariants(dest, { force: true });
      done++;
      status.done(card.id, +(webp.length / 1024).toFixed(1), Date.now() - t0);
      console.log(`✓ #${card.id} ${card.name} (${(webp.length / 1024).toFixed(1)} KB)`);
    } catch (err) {
      failed++;
      status.failed(card.id);
      console.error(`✗ #${card.id} ${card.name}: ${err.message}`);
      if (failed >= 3 && done === 0) {
        console.error('First three calls all failed — aborting. Check FOOOCUS_URL/FOOOCUS_FLAVOR.');
        break;
      }
    }
  }
  status.finish();

  console.log(`\n${done} generated, ${skipped} skipped (exist), ${failed} failed → ${outDir}`);
  if (has('--monitor') && wantMonitor) {
    console.log('monitor is still serving — Ctrl-C to exit');
    return; // keep the server (and process) alive for browsing the results
  }
  if (monitorServer) {
    monitorServer.close();
    console.log('monitor closed — browse results any time with: npm run art:monitor');
  }
  // A batch that attempted renders and produced nothing is a failure, not a
  // success — otherwise a broken/unreachable endpoint (every call throwing)
  // exits 0 and a CI or scripted run reads it as "art regenerated".
  if (!selfTest && done === 0 && failed > 0) {
    console.error(`All ${failed} render(s) failed — exiting non-zero.`);
    process.exit(1);
  }
  if (selfTest) {
    // Exercise the a1111 flavor once too, then clean up.
    const raw = await callA1111(base, null, 'self-test', 1);
    const webp = await toCardWebp(raw);
    if (webp.length === 0) throw new Error('a1111 self-test produced empty output');
    console.log(`a1111 flavor self-test OK (${(webp.length / 1024).toFixed(1)} KB)`);
    mock.server.close();
    fs.rmSync(outDir, { recursive: true, force: true });
    if (failed > 0 || done === 0) process.exit(1);
    console.log('SELF-TEST PASSED');
  }
}

await main();
