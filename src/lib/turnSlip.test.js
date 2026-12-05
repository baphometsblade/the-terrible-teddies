import { describe, expect, it } from 'vitest';
import { emptySlip, foeLine, noteHeal, noteHit, noteHold, notePlay, noteTrap, shownRound, slipLine } from './turnSlip';

describe('turn slip', () => {
  it('reads a quiet round as a quiet round', () => {
    expect(slipLine(emptySlip())).toBe('Your round: hands stayed in your lap.');
  });

  it('tallies plays, damage, kills, face and healing in one line', () => {
    let slip = emptySlip();
    slip = notePlay(slip);
    slip = notePlay(slip);
    slip = noteHit(slip, { damage: 4, killed: true, face: 1 });
    slip = noteHeal(slip, 3);
    expect(slipLine(slip)).toBe('Your round: played 2, dealt 4, dropped 1, 1 on the mouth, patched 3.');
    expect(slipLine(slip).length).toBeLessThanOrEqual(80);
  });

  it('does not mutate the slip it is given', () => {
    const slip = emptySlip();
    notePlay(slip);
    noteHit(slip, { damage: 2, killed: true });
    noteHold(slip);
    expect(slip).toEqual(emptySlip());
  });
});

describe('the other side of the round', () => {
  it('says when the other stool passed, held, or glanced', () => {
    expect(foeLine(emptySlip())).toBe("Chuck's round: passed the bottle.");
    expect(foeLine(noteHold(emptySlip()), 'Donna')).toBe("Donna's round: held the swing.");
    expect(foeLine(noteHit(emptySlip(), { damage: 0 }))).toBe("Chuck's round: swung, and it glanced off.");
  });

  it('tallies his round in the same words, and stays on one line', () => {
    let slip = emptySlip();
    slip = notePlay(slip);
    slip = noteHit(slip, { damage: 4, killed: true, face: 1 });
    slip = noteHeal(slip, 3);
    expect(foeLine(slip)).toBe("Chuck's round: played 1, dealt 4, dropped 1, 1 on the mouth, patched 3.");
    const long = foeLine(slip, 'The Wrong-Number Wingman Who Would Not Leave');
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long).toBe("The Wrong-Number Wingman Who Would Not Leave's round: dealt 4, dropped 1.");
  });

  it('keeps a held swing in the line when the round also did something else', () => {
    const slip = noteHold(notePlay(emptySlip()));
    expect(foeLine(slip)).toBe("Chuck's round: played 1, held a swing.");
  });

  it('calls a trap a trap, not a pass and not a glance', () => {
    expect(foeLine(noteTrap(emptySlip()))).toBe("Chuck's round: walked into a trap.");
    expect(foeLine(noteTrap(notePlay(emptySlip())))).toBe("Chuck's round: played 1, walked into a trap.");
  });

  it('keeps his line up until this round actually does something', () => {
    const his = "Chuck's round: dealt 4.";
    expect(shownRound(emptySlip(), his)).toBe(his);
    expect(shownRound(emptySlip(), '')).toBe('Your round: hands stayed in your lap.');
    expect(shownRound(notePlay(emptySlip()), his)).toBe('Your round: played 1.');
  });
});
