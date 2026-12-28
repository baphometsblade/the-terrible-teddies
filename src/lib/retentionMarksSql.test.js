import { describe, expect, it } from 'vitest';
import { LEVEL_TRACK } from './levelTrack';
import { latestFunction } from './migrationSql';
import { PLAQUES } from './plaques';
import { RETENTION_MARKS } from './retentionMarks';
import { MARKED_CHAPTERS, STORY_CHAPTERS } from './storyCampaign';
import { FRESH_START } from '@/stores/gameStore';

// claim_retention_mark records what the Back Room has just paid, and
// retention_earned decides whether it was earned. The rewards moved down the
// curve once and the SQL did not follow, so the account refused every plaque
// and half the level rewards at the level the game gives them. Everything here
// is read off the client's own tables: move a row and this fails until a new
// migration moves with it.

const earned = latestFunction('retention_earned');
const claim = latestFunction('claim_retention_mark');

// The CASE that turns a mark into a level: { plaque_10: 7, level_2: 2, ... }.
const levels = Object.fromEntries(
  [...earned.body.matchAll(/WHEN\s+'((?:plaque|level)_\d+)'\s+THEN\s+(\d+)/g)]
    .map(([, mark, level]) => [mark, Number(level)]),
);

// What a story chapter asks for, by the variable the SQL counts it in.
const VARIABLE = {
  wins: 'v_wins', fights: 'v_fights', cards: 'v_cards', level: 'v_level', damage: 'v_damage', crew: 'v_crew',
};
const gateOf = (id) => {
  const from = earned.body.indexOf(`p_mark = '${id}'`);
  return from < 0 ? '' : earned.body.slice(from, earned.body.indexOf('END IF', from));
};

describe('what the account asks for a mark', () => {
  it('is the level the game asks, for every level reward and every plaque', () => {
    expect(levels).toEqual({
      ...Object.fromEntries(LEVEL_TRACK.map((row) => [`level_${row.mark}`, row.level])),
      ...Object.fromEntries(PLAQUES.map((plaque) => [plaque.id, plaque.level])),
    });
  });

  it('is never read out of the number in the mark', () => {
    expect(earned.body).not.toMatch(/substring\(\s*p_mark\s*,\s*7\s*\)/);
  });

  it('is what the chapter asks, for every chapter the account marks', () => {
    for (const id of MARKED_CHAPTERS) {
      const chapter = STORY_CHAPTERS.find((row) => row.id === id);
      const gate = gateOf(id);
      for (const { fact, need } of chapter.beats) {
        expect(VARIABLE[fact], `the SQL has no count of ${fact}`).toBeTruthy();
        expect(gate, `${id} asks ${need} ${fact}`).toMatch(new RegExp(`${VARIABLE[fact]} >= ${need}\\b`));
      }
      if (chapter.requires) expect(gate).toContain(`mark = '${chapter.requires}'`);
      else expect(gate).not.toContain('retention_marks');
    }
  });

  it('counts the cards everyone starts with', () => {
    const list = earned.body.match(/v_starters\s+TEXT\[\]\s*:=\s*ARRAY\[([^\]]*)\]/)?.[1] ?? '';
    expect([...list.matchAll(/'([^']+)'/g)].map(([, id]) => id)).toEqual(FRESH_START.cardIds.map(String));
  });

  it('counts wins from the book that is never pruned', () => {
    expect(earned.body).toMatch(/FROM public\.pack_wallet/);
  });

  it('knows every mark the client can send, and no other', () => {
    const list = claim.body.slice(claim.body.indexOf('NOT IN ('), claim.body.indexOf("'unknown mark'"));
    expect([...list.matchAll(/'([a-z0-9_]+)'/g)].map(([, id]) => id).sort()).toEqual([...RETENTION_MARKS].sort());
  });
});

describe('who may ask', () => {
  it('stays a pinned definer function, closed to players', () => {
    expect(earned.head).toMatch(/retention_earned\(p_uid UUID, p_mark TEXT\)\s+RETURNS BOOLEAN/);
    expect(earned.head).toMatch(/SECURITY DEFINER/);
    expect(earned.head).toMatch(/SET search_path = ''/);
  });
});
