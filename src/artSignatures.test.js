// @vitest-environment node
/**
 * Bear signature uniqueness (Mark, Nov 2026: "the bears are very heavily
 * stylized towards their name so they're individualizable by eye").
 *
 * Every bear in art/bear-bibles.json has an explicit signature, and the set
 * must not overlap: scripts/bear-signatures.mjs holds the rules, this suite
 * runs them on the real bibles and proves each rule fires on a planted clash.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  checkSignatures, colourKey, fieldsFor, isPlush, mediumFamily, promptSimilarity, signatureText,
  PROMPT_SIMILARITY_LIMIT, PLUSH_ONLY_FIELDS,
} from '../scripts/bear-signatures.mjs';
import {
  composePrompt, composeNegative, stylesFor, BEAR_GUARD, PLUSH_GUARD, headOf, bodyOf, guardOf, promptFrom, negativeFrom, MEDIUM_WEIGHT, GAG_WEIGHT,
} from '../scripts/bear-bibles.mjs';
import { COMBAT_CATALOG } from './lib/combat/catalog.js';
import { PICTURES_OUT } from './data/picturesOut.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIBLES = JSON.parse(readFileSync(join(ROOT, 'art/bear-bibles.json'), 'utf8'));
const BEARS = BIBLES.bears;
const HELD = JSON.parse(readFileSync(join(ROOT, 'art/held/legacy-wave.json'), 'utf8')).cards;
const clone = () => JSON.parse(JSON.stringify(BEARS));

describe('bear signatures', () => {
  it('give every bear a full signature', () => {
    expect(Object.keys(BEARS).length).toBeGreaterThanOrEqual(117);
    for (const [id, bear] of Object.entries(BEARS)) {
      // Pure battle cards (plush: false) have no fur/outfit; every other field is required.
      for (const field of fieldsFor(bear)) expect(bear[field], `${id}.${field}`).toBeTruthy();
      expect(bear.palette.length, id).toBeGreaterThanOrEqual(2);
      expect(bear.palette.length, id).toBeLessThanOrEqual(3);
      expect(bear.name_gag.toLowerCase(), id).toContain(bear.name.toLowerCase());
    }
  });

  it('pass every uniqueness rule on the real set', () => {
    const { errors, maxSimilarity } = checkSignatures(BEARS);
    expect(errors).toEqual([]);
    expect(maxSimilarity).toBeLessThanOrEqual(PROMPT_SIMILARITY_LIMIT);
  });

  it('fail two bears with the same medium and palette', () => {
    const bears = clone();
    bears['2'].medium = bears['1'].medium;
    bears['2'].palette = [...bears['1'].palette];
    const { errors } = checkSignatures(bears);
    expect(errors.some((e) => e.includes('same medium + palette'))).toBe(true);
    expect(errors.some((e) => e.includes('same medium'))).toBe(true);
  });

  it('fail two bears with the same setting and prop', () => {
    const bears = clone();
    bears['3'].setting = bears['1'].setting;
    bears['3'].prop = bears['1'].prop.toUpperCase();
    const { errors } = checkSignatures(bears);
    expect(errors.some((e) => e.includes('1 and 3 share the same setting + prop'))).toBe(true);
  });

  it('fail an identical signature tuple', () => {
    const bears = clone();
    bears.copy = { ...bears['1'], name: 'Copycat Ted', name_gag: 'Copycat Ted: the same bear twice' };
    const { errors } = checkSignatures(bears);
    expect(errors.some((e) => e.includes('same signature tuple'))).toBe(true);
  });

  it('fail two bears of one kind of picture in one palette, compared by hue', () => {
    expect(colourKey("Chuck's teal")).toBe(colourKey('thread teal'));
    expect(mediumFamily('Victorian steel engraving')).toBe('print');
    expect(mediumFamily('telephoto safari wildlife documentary photograph')).toBe('photo');
    const bears = clone();
    bears['2'].palette = ['ink black', 'cream', 'fuse orange'];
    bears['2'].medium = '1950s rubber-hose cartoon strip';
    bears['1'].medium = '1940s rubber-hose cartoon animation cel';
    const { errors } = checkSignatures(bears);
    expect(errors.some((e) => e.includes('1 and 2 are both'))).toBe(true);
  });

  it('flag prompts whose words are too alike', () => {
    const bears = clone();
    bears['2'] = { ...bears['2'], gag: bears['1'].gag, pose: bears['1'].pose, setting: `${bears['1'].setting}, again` };
    const pair = promptSimilarity(bears).find((p) => [p.a, p.b].sort().join() === '1,2');
    expect(pair.score).toBeGreaterThan(PROMPT_SIMILARITY_LIMIT);
    expect(checkSignatures(bears).errors.some((e) => e.includes('too alike'))).toBe(true);
  });

  it('fail a name gag that does not say the name', () => {
    const bears = clone();
    bears['1'].name_gag = 'a bear with a match';
    expect(checkSignatures(bears).errors).toContain('1: name_gag must say the name "Shitstarter Ted"');
  });

  it('tie every trap and special signature to a catalog card of that type, with its effect plate on record', () => {
    const byId = new Map(COMBAT_CATALOG.map((card) => [String(card.id), card]));
    const PROV = JSON.parse(readFileSync(join(ROOT, 'art/renders/specials-effect.json'), 'utf8'));
    const recorded = new Set(PROV.plates.map((plate) => plate.id));
    const effectCards = Object.entries(BEARS).filter(([, bear]) => bear.kind === 'trap' || bear.kind === 'special');
    expect(effectCards.length).toBeGreaterThan(0);
    for (const [id, bear] of effectCards) {
      expect(byId.get(id)?.type, id).toBe(bear.kind);
      expect(recorded.has(id), `${id} has no row in art/renders/specials-effect.json`).toBe(true);
    }
    for (const plate of PROV.plates) expect(BEARS[plate.id]?.kind, plate.id).toMatch(/^(trap|special)$/);
  });

  it('let a pure battle card go without a plush identity, and only a battle card', () => {
    const battle = Object.entries(BEARS).filter(([, bear]) => !isPlush(bear)).map(([id]) => id).sort();
    expect(battle).toEqual(['ck-quiet-word', 'ck-top-up']);
    for (const id of battle) {
      expect(BEARS[id].kind, id).toBe('battle');
      for (const field of [...PLUSH_ONLY_FIELDS, 'character']) expect(BEARS[id][field], `${id}.${field}`).toBeUndefined();
      expect(signatureText(BEARS[id]), id).not.toMatch(/plush|teddy|chuck|bear/i);
    }
    const bears = clone();
    bears['ck-top-up'].fur = 'honey-brown';
    bears['1'].plush = false;
    delete bears['1'].fur;
    delete bears['1'].outfit;
    const { errors } = checkSignatures(bears);
    expect(errors).toContain('ck-top-up: battle card (plush: false) must not set "fur"');
    expect(errors).toContain('1: plush: false is only for kind "battle"');
    const missing = clone();
    delete missing['1'].fur;
    expect(checkSignatures(missing).errors).toContain('1: missing signature field "fur"');
  });

  it("leave Chuck's fixed look out of the comparison", () => {
    const text = signatureText(BEARS['ck-chuck']);
    expect(text).not.toContain('one gold tooth');
    expect(BEARS['ck-chuck'].character).toBe('chuck');
  });
});

describe('composed bear prompts', () => {
  it('lead with the weighted medium and gag, with the plush guard after', () => {
    // Every plush card carries the guard. Pure battle cards (plush: false) are
    // checked in the next test: they must carry no plush at all.
    for (const id of Object.keys(BEARS).filter((key) => isPlush(BEARS[key]))) {
      const prompt = composePrompt(id);
      expect(prompt.startsWith(`(${BEARS[id].medium}`), id).toBe(true);
      expect(prompt, id).toContain(`:${MEDIUM_WEIGHT})`);
      expect(prompt, id).toContain(`:${GAG_WEIGHT})`);
      expect(prompt.indexOf(guardOf(BEARS[id])), id).toBeGreaterThan(prompt.indexOf(`:${GAG_WEIGHT})`));
      expect(prompt, id).toMatch(PLUSH_GUARD);
      expect(prompt, id).toMatch(/not a human/);
      expect(composeNegative(id), id).toMatch(/minor/);
      expect(composeNegative(id), id).toMatch(/lettering/);
      expect(Array.isArray(stylesFor(id)), id).toBe(true);
    }
  });

  it('compose pure battle cards as object still lifes with no bear in them', () => {
    for (const id of Object.keys(BEARS).filter((key) => !isPlush(BEARS[key]))) {
      const prompt = composePrompt(id);
      expect(prompt.startsWith(`(${BEARS[id].medium}`), id).toBe(true);
      expect(prompt, id).toContain(`:${GAG_WEIGHT})`);
      expect(prompt, id).toContain(guardOf(BEARS[id]));
      expect(prompt, id).not.toContain(BEAR_GUARD);
      expect(prompt, id).not.toMatch(/plush|teddy|chuck|\bbears?\b|wearing|fur:/i);
      const negative = composeNegative(id);
      expect(negative, id).toMatch(/teddy bear, plush toy, stuffed animal/);
      expect(negative, id).toMatch(/minor/);
      expect(negative, id).toMatch(/lettering/);
      expect(negative, id).not.toMatch(/brown fur, tan fur, honey fur/);
    }
  });

  it('are what the manifests carry', () => {
    const rows = [
      ...JSON.parse(readFileSync(join(ROOT, 'art/fooocus-manifest.json'), 'utf8')).cards,
      ...['chuck', 'hen-do-havoc', 'last-orders', 'morning-after', 'naughty-list', 'legacy-wave']
        .flatMap((name) => JSON.parse(readFileSync(join(ROOT, `art/fooocus-manifest.d/${name}.json`), 'utf8'))),
    ];
    let checked = 0;
    for (const row of rows) {
      if (!BEARS[row.id]) continue;
      expect(row.prompt, `${row.id}: run node scripts/bear-bibles.mjs`).toBe(composePrompt(row.id));
      expect(row.negative_prompt, row.id).toBe(composeNegative(row.id));
      expect(row.styles, row.id).toEqual(stylesFor(row.id));
      expect(row.performance, row.id).toBe('Quality');
      checked += 1;
    }
    expect(checked).toBe(Object.keys(BEARS).length);
  });
});

describe('pictures that have to be drawn again', () => {
  // A picture comes down, or a card is held, because the bear in it could be
  // taken for a child's. Drawing it again with the toy guard asks for the
  // same bear, so those signatures carry the grown one.
  //
  // By name, and for good: once a redraw is up its card has left both lists,
  // and a later edit could quietly hand it the toy guard back. lg-blast is held
  // too, but there is no bear in it.
  const SIGNATURES = { ...BEARS, ...Object.fromEntries(HELD.map(({ card, signature }) => [card.id, signature])) };
  const REDRAWS = [
    '8', '19', '27', '65', '78', '89', '90', '91', '96', 'ck-rita', 'hd-honour', 'hd-lap', 'lo-last-pour', 'lg-stiff',
    'lg-affair', 'lg-nap', 'lg-baron', 'lg-honey', 'lg-pillow', 'lg-veteran', 'lg-assassin', 'lg-viscount', 'lg-photo', 'lg-seducer', 'lg-gossip',
  ];

  it('ask for a grown bear, never a stuffed toy', () => {
    const { cards: record } = JSON.parse(readFileSync(join(ROOT, 'art/held/pictures-out.json'), 'utf8'));
    const ids = new Set([...REDRAWS, ...PICTURES_OUT, ...record.map((row) => row.id), ...HELD.map(({ card }) => card.id)]);
    for (const id of ids) {
      const bear = SIGNATURES[id];
      expect(bear, `${id} has no signature`).toBeTruthy();
      if (!isPlush(bear)) continue;
      expect(bear.guard, id).toMatch(/^(grown|pair)$/);
      const prompt = promptFrom(id, bear);
      // What makes the bear grown goes right behind the gag, not last.
      expect(prompt, id).toContain(`:${GAG_WEIGHT}), ${bodyOf(bear)}, `);
      expect(bodyOf(bear), id).toMatch(/adult body proportions/);
      expect(promptFrom(id, bear), id).not.toMatch(/stuffed plush teddy bear toy|button eyes/);
      expect(promptFrom(id, bear), id).toMatch(PLUSH_GUARD);
      expect(negativeFrom(bear), id).toMatch(/baby proportions/);
      expect(negativeFrom(bear), id).toMatch(/\(nude, lingerie, pin-up pose:/);
    }
  });

  it('ask for a bear first, and never push one away', () => {
    // The first redraws came back as women in ball gowns: the bear's head was
    // nowhere in the first window of the prompt, "small head" stood for it
    // further down, and the negative said "bear" seven times over.
    for (const id of REDRAWS) {
      const bear = SIGNATURES[id];
      const prompt = promptFrom(id, bear);
      expect(prompt.startsWith(`(${bear.medium}`), id).toBe(true);
      expect(prompt.indexOf(`:${MEDIUM_WEIGHT}), ${headOf(bear)}, (`), id).toBe(prompt.indexOf(`:${MEDIUM_WEIGHT})`));
      expect(headOf(bear), id).toMatch(/furry (bear )?heads?/);
      expect(headOf(bear), id).toMatch(/round bear ears/);
      expect(headOf(bear).endsWith(`:${MEDIUM_WEIGHT})`), id).toBe(true);
      expect(prompt, id).not.toMatch(/small heads?\b/);
      // "Her gown" draws a woman; the clothes say who the bear is.
      expect(prompt, id).not.toMatch(/\b(he|she|him|his|her|hers)\b/i);
      expect(prompt, `${id}: "behind its," is a pronoun turned the wrong way`).not.toMatch(/\bits\s*(?:[,.;:)]|$)/);
      const negative = negativeFrom(bear);
      expect(negative, id).not.toMatch(/\b(bears?|teddy|teddies|grizzly|pooh)\b|wildlife|wild animal|realistic animal/i);
      expect(negative.startsWith('(woman, lady, girl, man, human face'), id).toBe(true);
      expect(negative, id).toMatch(/child, children, kid, kids, baby, toddler, teen, minor, underage/);
    }
  });

  it('leave bare fur alone where the costume shows it', () => {
    // A bear in trunks has its arms, chest and legs out. Pushed away, they come
    // back as sleeves or a shirt, and the wrestler is no longer a wrestler.
    const bare = /\bbare (?:arms|shoulders|chest|legs)\b/;
    const open = REDRAWS.filter((id) => /trunks|shorts/.test(SIGNATURES[id].outfit));
    expect(open).toEqual(expect.arrayContaining(['8', '27', 'lg-veteran']));
    for (const id of REDRAWS) {
      const negative = negativeFrom(SIGNATURES[id]);
      if (open.includes(id)) expect(negative, id).not.toMatch(/\bbare (?:chest|legs)\b/);
      else expect(negative, id).toMatch(bare);
      // A person stays pushed away on every one of them.
      expect(negative, id).toMatch(/human face, human skin, human hair, human hands/);
    }
  });

  it('refuse to drop a word the negative does not have', () => {
    expect(() => negativeFrom({ ...BEARS['hd-lap'], negative_drop: ['bare chests'] })).toThrow(/"bare chests"/);
  });

  it('turn a pronoun into the right one', () => {
    const lit = { ...BEARS['hd-lap'], lighting: 'warm light behind her, a lamp on her face' };
    expect(promptFrom('hd-lap', lit)).toContain('warm light behind it, a lamp on its face');
  });

  it('leave every card that was not redrawn with the prompt it was drawn from', () => {
    const bare = (text) => text.replace(/[()]/g, '').trim();
    for (const id of Object.keys(BEARS).filter((key) => !BEARS[key].guard)) {
      const bear = BEARS[id];
      const words = BIBLES.negative.split(', ').filter((word) => !(bear.negative_drop || []).includes(word));
      // Word for word: no head in between, and no "her" turned into "its".
      expect(composePrompt(id), id).toContain(`:${MEDIUM_WEIGHT}), (${bare(bear.gag)}:${GAG_WEIGHT}), `);
      expect(composeNegative(id), id).toContain(words.join(', '));
      if (!isPlush(bear)) expect(composeNegative(id), id).toMatch(/teddy bear, plush toy/);
    }
  });

  it('say what the bear is doing once', () => {
    for (const id of REDRAWS) expect(SIGNATURES[id].gag, `${id}: the pose is not a piece of the gag, so it is sent twice`).toContain(SIGNATURES[id].pose);
  });

  it('refuse a guard nobody has written', () => {
    const typo = { ...BEARS['hd-lap'], guard: 'grow' };
    expect(() => promptFrom('hd-lap', typo)).toThrow(/unknown guard "grow"/);
    expect(checkSignatures({ 'hd-lap': typo }).errors.join('\n')).toMatch(/hd-lap: guard is "grown" or "pair"/);
  });

  it('keep the toy guard and the old bar style from coming back through the renderer', () => {
    // The renderer puts style_prefix[prefix] in front of a prompt that lacks it.
    const { cards } = JSON.parse(readFileSync(join(ROOT, 'art/fooocus-manifest.json'), 'utf8'));
    for (const row of cards.filter(({ id }) => BEARS[id])) expect(row.prefix, row.id).toBe('');
  });

  it('are as unlike each other and the cards in the game as every other bear', () => {
    const { errors } = checkSignatures({ ...BEARS, ...Object.fromEntries(HELD.map(({ card, signature }) => [card.id, signature])) });
    expect(errors).toEqual([]);
    for (const { card, signature, manifest } of HELD) {
      expect(manifest.prompt, `${card.id}: run node scripts/bear-bibles.mjs`).toBe(promptFrom(card.id, signature));
      expect(manifest.negative_prompt, card.id).toBe(negativeFrom(signature));
    }
  });
});
