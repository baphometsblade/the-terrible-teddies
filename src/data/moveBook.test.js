import { describe, expect, it } from 'vitest';
import { hashString } from '@/lib/combat/rng';
import { hasMoves, HOUSE_ENGINES } from '@/lib/houseEngine';
import { GROWTH_MAX, MOVE_BOOK } from '@/lib/moves';
import { LOW_HP } from '@/lib/moveStats';
import { BEAR_MOVES } from './bearMoves';

// A fight that has been played is walked again against BEAR_MOVES: a replay by
// its hash, a reward ticket by its log. So the rules of a row that has shipped
// are kept as they were, whatever happens to its name and its joke.
//
// Each book below is one figure for the two numbers the rules share and one for
// every bear, so a change here names the bear that moved. `engine` is the first
// house engine that plays by the book.
const PINNED = {
  1: {
    engine: 4,
    rows: `
      LOW_HP:1beb2a44 GROWTH_MAX:360caa42 1:6ea9e81b 2:68b358ac 3:5d400e28 4:244f0591 5:fb34ee4e 6:90d5cf6d 7:6a3e84ff 8:d4d1a02d
      9:21125c65 10:96e2acc3 11:80366842 12:48f5dd28 13:733ce55d 14:51ee42a3 15:93f412b6 16:ddf2dff6 17:df3d0adc 18:96e2acc3
      19:2f5c0849 20:61399ecb 21:75657d06 22:2a7f9e99 23:db18c795 24:59015bbf 25:9ed232fc 26:9acff3f0 27:9defbe6f 50:b40374c
      51:2a7f9e99 52:3b860321 53:8a809f15 54:d4d1a02d 55:2a7f9e99 56:4d2307ed 57:b3fd9f68 58:402f3a7c 59:9acff3f0 60:b1f08757
      61:8282790c 62:244f0591 63:950c379c 64:e05c9d05 65:5166fdf1 66:b71401c4 67:9d0a4e95 68:3303d80 69:4aba0bc2 80:f51f154a
      81:7b8cc2d1 82:274c27f6 83:93f412b6 84:56859dde 85:422501d 86:90d5cf6d 87:78e395a0 88:cb30c707 89:3cbf9c48 90:3289e28b
      91:68bf709a 92:a1adc20a 93:209cc69f 94:32d603fd 95:979618cb 96:b6e89015 97:56bee494 98:d718b6bb 99:aab7f179 101:c8bc96e8
      102:d83e266 103:21125c65 104:eecac8b7 105:68e1b135 106:8f7c7f99 108:9acff3f0 109:75194da2 hd-sash:873f3ed7 hd-veil:edca3447
      hd-chorus:14042f9d hd-shot:7fe8afc3 hd-lap:2a7f9e99 hd-bree:402f3a7c hd-honour:2ed275be hd-petra:d4d1a02d hd-bride:8cde0d93
      hd-luxe:2a7f9e99 lo-velvet-rope:28e1e06a lo-two-for-one:50daf6dc lo-last-pour:5d400e28 lo-on-the-house:1e43105c
      lo-firm-hand:4d3d0b37 lo-sorry-mate:96c0fd4d lo-lights-down:4a831bef lo-cut-the-line:8fccde5f lo-still-standing:ad307e22
      lo-owners-round:584c5b5e ma-1:fb87207 ma-2:189e2c63 ma-3:6aa7fc3b ma-4:95fe8ac1 ma-5:96e2acc3 ma-6:ef788c1d ma-7:750eab38
      ck-tabitha:7bba583 ck-chuck:56859dde ck-offduty:e123f6b1 ck-rita:4d2307ed ck-closing:2c3caffe xm-desk:3b860321 xm-reply:b9ee76c0
      xm-ozzy:4c75c6fd xm-holly:189e2c63 xm-nog:4d2307ed xm-elf:52f2ff06 xm-secret:efb661e3 xm-mistletoe:f14b89d7 xm-list:32195740
      xm-santa:19c6b517 lg-butler:9fa54565 lg-duke:9107e67a lg-bodyguard:83bb0548 lg-knight:2c50abf2 lg-consort:81eb9968
      lg-lord:eccfa47f lg-wretch:fb34ee4e lg-dominator:bf4c8f7
    `,
  },
};

/** What a fight reads of a row: everything on it but the name and the joke, in any order. */
const rulesOf = ({ name: _name, line: _line, ...rules }) => JSON.stringify(Object.entries(rules).sort(([a], [b]) => (a < b ? -1 : 1)));
const figures = () => ({
  LOW_HP: hashString(LOW_HP),
  GROWTH_MAX: hashString(GROWTH_MAX),
  ...Object.fromEntries(Object.entries(BEAR_MOVES).map(([id, row]) => [id, hashString(rulesOf(row))])),
});
const pinned = (book) => Object.fromEntries(PINNED[book].rows.trim().split(/\s+/).map((entry) => entry.split(':')));
const asPinned = (rows) => Object.entries(rows).map((entry) => entry.join(':')).join(' ');

const HELP = (changed) => `
The rules of ${changed.join(', ')} are not the ones move book ${MOVE_BOOK} was pinned with.
Every stored replay and every open reward ticket is walked again against these rows,
so a changed rule makes an old fight end another way.

If you did not mean to change a rule: put it back in src/data/bearMoves.js
(LOW_HP is in src/lib/moveStats.js, GROWTH_MAX in src/lib/moves.js).

If you did, and book ${MOVE_BOOK} has been deployed:
  1. leave the old row as it is, for the fights played on it, and put the new rules under a key of their
     own, which stampMove (src/lib/moves.js) stamps on a bear in the new version and not before;
  2. add that version in src/lib/houseEngine.js, with its figures in src/lib/houseBattle.events.test.js;
  3. raise MOVE_BOOK in src/lib/moves.js, which refuses the older replays instead of misplaying them;
  4. add the new book to PINNED in this file, with that engine and the figures printed below;
  5. redeploy the functions that bundle the book: pvp-queue, pvp-invite, pvp-action, pvp-timeout, replay
     and verify-house-reward.

If book ${MOVE_BOOK} has never left this machine, replace its figures with these:
${asPinned(figures())}
`;

describe('the move book', () => {
  it('has a pin for the book the game plays by', () => {
    expect(Object.keys(PINNED).map(Number), `MOVE_BOOK is ${MOVE_BOOK}: pin it in PINNED with these figures:\n${asPinned(figures())}`)
      .toContain(MOVE_BOOK);
  });

  it('keeps the rules it was pinned with', () => {
    const now = figures();
    const changed = Object.entries(pinned(MOVE_BOOK)).filter(([key, figure]) => now[key] !== figure).map(([key]) => key);
    expect(changed, HELP(changed)).toEqual([]);
  });

  it('has a figure for every bear in it', () => {
    // A new bear is in no fight that has been played, so its row needs no new book.
    const kept = pinned(MOVE_BOOK);
    const fresh = Object.entries(figures()).filter(([key]) => !kept[key]);
    expect(fresh.map(([key]) => key), `New rows. Add their figures to book ${MOVE_BOOK} in PINNED:\n${asPinned(Object.fromEntries(fresh))}`)
      .toEqual([]);
  });

  it('comes with a house engine of its own', () => {
    const engines = Object.values(PINNED).map((book) => book.engine);
    expect(engines[0]).toBe(HOUSE_ENGINES.find(hasMoves));
    expect(engines.filter((engine, i) => !HOUSE_ENGINES.includes(engine) || engine <= (engines[i - 1] ?? 0))).toEqual([]);
  });

  it('lets a name and a joke be reworded, and nothing else', () => {
    for (const [id, row] of Object.entries(BEAR_MOVES)) {
      const { name, line, ...rules } = row;
      expect(rulesOf({ line: `${line} Again.`, ...rules, name: `${name}!` }), id).toBe(rulesOf(row));
      for (const [key, value] of Object.entries(rules)) {
        const { [key]: _gone, ...without } = row;
        const other = Array.isArray(value) ? [...value, ['heal', 1]] : `${value}1`;
        expect(rulesOf(without), `${id} without ${key}`).not.toBe(rulesOf(row));
        expect(rulesOf({ ...row, [key]: other }), `${id} with another ${key}`).not.toBe(rulesOf(row));
      }
      expect(rulesOf({ ...row, extra: 1 }), id).not.toBe(rulesOf(row));
    }
  });
});
