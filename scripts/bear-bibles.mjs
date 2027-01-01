/**
 * Per-bear art direction for the Fooocus manifests.
 *
 * art/bear-bibles.json holds one signature per bear card: the medium, 2-3
 * named palette colours, fur, outfit, signature prop, setting, lighting,
 * camera, pose and the name gag. The only thing every bear shares is the
 * plush guard: `shared`, or the `shared_grown` lines for a picture drawn again.
 * scripts/bear-signatures.mjs checks that no two signatures overlap. See
 * docs/ART_DIRECTION.md.
 *
 * Run `node scripts/bear-bibles.mjs` to write the composed prompts into
 * art/fooocus-manifest.json and art/fooocus-manifest.d/*.json in place.
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BIBLES = JSON.parse(readFileSync(join(ROOT, 'art/bear-bibles.json'), 'utf8'));
export const BEAR_GUARD = BIBLES.shared;
// The shared guard asks for a stuffed toy with button eyes. Behind a full
// costume that is right; where the costume does not land it is a shop teddy,
// and beside the game's words a shop teddy reads as a child. A picture that
// was taken down or held for that (`guard: "grown"` in its signature) asks for
// a grown bear made of plush instead, and "pair" for exactly two of them.
// `guard_eyes` replaces the eyes where the scene shuts or covers one.
const EYES = 'small dark eyes under a heavy brow';
export const GROWN_GUARDS = ['grown', 'pair'];
const isGrown = (b) => {
  if (!b.guard) return false;
  // A typo here would fall back to the toy guard without a word.
  if (!GROWN_GUARDS.includes(b.guard)) throw new Error(`unknown guard "${b.guard}": ${GROWN_GUARDS.join(' or ')}`);
  return true;
};
// The head goes between the medium and the gag, inside the first 75 tokens the
// encoder reads together. Without it a ball gown, pearls and "middle-aged" are
// all a picture has to go on, and Fooocus draws the woman who wears them.
export const headOf = (b) => {
  if (!isGrown(b)) return '';
  return b.guard === 'pair' ? BIBLES.shared_pair_head : BIBLES.shared_grown_head;
};
// The half that makes the bear a grown-up, sent right behind the gag: at the
// end of a long prompt CLIP hears it last and least.
export const bodyOf = (b) => {
  if (!isGrown(b)) return '';
  return b.guard === 'pair' ? BIBLES.shared_pair : BIBLES.shared_grown.replace('{eyes}', clean(b.guard_eyes) || EYES);
};
export const guardOf = (b) => {
  if (b.plush === false) return b.guard_text || OBJECT_GUARD;
  if (!isGrown(b)) return BEAR_GUARD;
  return b.guard === 'pair' ? BIBLES.shared_pair_tail : BIBLES.shared_grown_tail;
};
// What every plush prompt says, whichever guard it carries.
export const PLUSH_GUARD = /\((?:stuffed plush teddy bear toy|grown adult bear character made of plush fabric|two grown adult bears made of plush fabric):1\.2\)/;
// Pure battle cards (plush: false) get this instead of the plush guard, and
// their negative pushes away every bear, plush and body part.
export const OBJECT_GUARD = BIBLES.shared_object;
export const OBJECT_NEGATIVE = BIBLES.negative_object;
export const isPlushCard = (id) => (BIBLES.bears[String(id)] || {}).plush !== false;

// Morning After plates also carry an explicit refusal line its tests pin.
const TAIL = {
  ma: ' No humans, no children, no cubs.',
};

export const bibleFor = (id) => BIBLES.bears[String(id)] || null;

// Fooocus-friendly order (tuned on MatrixMonster, Nov 2026). SDXL weighs the
// front of the prompt most and drops what CLIP's window cuts, so the medium
// leads at 1.35 and the name gag follows at 1.25; the plush guard comes after
// them. With the guard first (the old order) Fooocus drew a generic plush on
// every card and the medium and the joke washed out.
export const MEDIUM_WEIGHT = 1.35;
export const GAG_WEIGHT = 1.25;

// Commas inside a weighted group are fine; parentheses would close it early.
const clean = (text) => String(text || '').replace(/[()]/g, '').trim();

// "Her gown" asks for a woman as surely as the word does.
const PRONOUNS = { he: 'it', she: 'it', him: 'it', his: 'its', her: 'its', hers: 'its own', himself: 'itself', herself: 'itself' };
// "Light behind her, a lamp" is an object, not a possessive: it, not its.
const asBear = (text) => text.replace(/\bher\b(?=\s*(?:[,.;:)]|$))/gi, 'it').replace(/\b(?:he|she|him|his|her|hers|himself|herself)\b/gi, (word) => PRONOUNS[word.toLowerCase()]);

export const promptFrom = (id, b) => {
  const tail = TAIL[String(id).split('-')[0]] || '';
  const medium = [b.medium, b.medium_detail].filter(Boolean).map(clean).join(', ');
  const plush = b.plush !== false;
  const parts = [
    `(${medium}:${MEDIUM_WEIGHT})`,
    ...(plush && b.guard ? [headOf(b)] : []),
    `(${clean(b.gag)}:${GAG_WEIGHT})`,
    ...(plush && b.guard ? [bodyOf(b)] : []),
    // The pose leads the gag in most bibles; it is only repeated when new.
    ...(clean(b.gag).includes(clean(b.pose)) ? [] : [clean(b.pose)]),
    ...(plush ? [`wearing ${clean(b.outfit)}`] : []),
    `signature prop: ${clean(b.prop)}`,
    `setting: ${clean(b.setting)}`,
    `colour palette of ${b.palette.map(clean).join(', ')}`,
    `lighting: ${clean(b.lighting)}`,
    `camera: ${clean(b.camera)}`,
  ];
  if (!plush) return `${parts.join(', ')}. ${guardOf(b)}. Cheeky adult humour, no text.${tail}`;
  const whole = `${parts.join(', ')}. ${guardOf(b)}, fur: ${clean(b.fur)}. Cheeky adult humour, no text.${tail}`;
  return b.guard ? asBear(whole) : whole;
};
export const composePrompt = (id) => (bibleFor(id) ? promptFrom(id, bibleFor(id)) : null);

// A teddy defaults to honey-brown. When the bible asks for another colour,
// push brown away so the palette survives.
const BROWNISH = /brown|tan\b|chocolate|espresso|caramel|amber|auburn|khaki|russet|beige|oxblood|honey|sand|copper|terracotta|ginger/i;

// SDXL letters anything that looks like a poster or a cover, and draws a
// person when a costume is described. Both are pushed down hard.
const NO_TEXT = '(text, lettering, letters, words, typography, title, caption:1.3)';
const NO_PEOPLE = '(human, man, woman, person, human face, human hands:1.3)';
// What the shared negative says to keep a toy from turning into wildlife. A
// grown bear has lost the toy guard that pulled the other way, so for that
// guard these words push the bear itself out of the picture.
const WILD = /\bbear\b|wildlife|wild animal|realistic animal/;
const PAINTERLY_NEG = 'photo, photograph, photorealistic, depth of field, bokeh';

export const negativeFrom = (b) => {
  // A bear's own negative goes first and carries its own weight: what that
  // medium or scene tends to turn into (a pin-up for a jazz sleeve, a cat for
  // origami, a car for a lowrider mural).
  const plush = b.plush !== false;
  // `negative_drop` takes a word out of the lists every bear shares, for the
  // one that needs it (a vampire's fangs against "sharp teeth", a wrestler in
  // trunks against "bare chest"). It never reaches the first or last word of a
  // weighted group, which carry the brackets.
  const grown = plush && isGrown(b);
  const drop = b.negative_drop || [];
  const known = [BIBLES.negative, ...(grown ? [BIBLES.negative_grown] : [])].join(', ').split(', ');
  const unknown = drop.find((word) => !known.includes(word));
  if (unknown) throw new Error(`negative_drop "${unknown}" is in no shared negative`);
  const keep = (list) => list.split(', ').filter((word) => !drop.includes(word));
  const shared = keep(BIBLES.negative).filter((word) => !(grown && WILD.test(word))).join(', ');
  const parts = [
    ...(grown ? [keep(BIBLES.negative_grown).join(', ')] : []),
    ...(b.negative_extra ? [b.negative_extra] : []),
    ...(plush ? [] : [OBJECT_NEGATIVE]),
    NO_TEXT, NO_PEOPLE, shared,
  ];
  parts.push(b.painterly ? PAINTERLY_NEG : BIBLES.negative_photo_extra);
  if (plush && !BROWNISH.test(b.fur)) parts.push('brown fur, tan fur, honey fur');
  return parts.join(', ');
};
export const composeNegative = (id) => (bibleFor(id) ? negativeFrom(bibleFor(id)) : null);

// Fooocus styles for bear plates. A bear's signature may name Fooocus style
// presets that match its medium (Papercraft, Embroidery, Origami...). With
// none named it gets no preset at all: "Fooocus V2" rewrites the prompt with
// generic words and "Fooocus Sharp" pulls every plate toward one grade.
export const stylesFor = (id) => {
  const b = bibleFor(id);
  return b && Array.isArray(b.styles) ? b.styles : [];
};

// Sampler settings the tuning settled on: the Quality preset (60 steps) and a
// guidance a notch above Fooocus's default so the medium and gag hold.
export const BEAR_RENDER = { performance: 'Quality', guidance_scale: 6 };

export const apply = () => {
  let count = 0;
  const mainPath = join(ROOT, 'art/fooocus-manifest.json');
  const main = JSON.parse(readFileSync(mainPath, 'utf8'));
  main.style_prefix.bear = BEAR_GUARD;
  for (const entry of main.cards) {
    const prompt = composePrompt(entry.id);
    if (!prompt) continue;
    Object.assign(entry, { prompt, negative_prompt: composeNegative(entry.id), styles: stylesFor(entry.id), ...BEAR_RENDER });
    // The renderer puts the prefix in front of a prompt that lacks it. A
    // composed prompt is whole: the prefix would hand a grown bear the toy
    // guard back, first in line, and give a trap the old bar style.
    entry.prefix = '';
    count += 1;
  }
  writeFileSync(mainPath, `${JSON.stringify(main, null, 2)}\n`);
  const dir = join(ROOT, 'art/fooocus-manifest.d');
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.json')).sort()) {
    const path = join(dir, name);
    const rows = JSON.parse(readFileSync(path, 'utf8'));
    for (const row of rows) {
      const prompt = composePrompt(row.id);
      if (!prompt) continue;
      Object.assign(row, { prompt, negative_prompt: composeNegative(row.id), styles: stylesFor(row.id), ...BEAR_RENDER });
      count += 1;
    }
    writeFileSync(path, `${JSON.stringify(rows, null, 2)}\n`);
  }
  // The cards that wait for a better picture carry their own signature.
  const heldPath = join(ROOT, 'art/held/legacy-wave.json');
  const held = JSON.parse(readFileSync(heldPath, 'utf8'));
  for (const { card, signature, manifest } of held.cards) {
    Object.assign(manifest, { prompt: promptFrom(card.id, signature), negative_prompt: negativeFrom(signature), styles: signature.styles || [], ...BEAR_RENDER });
  }
  writeFileSync(heldPath, `${JSON.stringify(held, null, 2)}\n`);
  const missing = Object.keys(BIBLES.bears).length - count;
  console.log(`applied ${count} bear bibles and ${held.cards.length} held ones${missing ? `, ${missing} bibles had no manifest row` : ''}`);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) apply();
