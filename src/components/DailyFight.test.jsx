import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import DailyFight from './DailyFight';
import { dailyFightFor, nightlyNextLine, previousLocalDate, NIGHTLY_MILESTONES, packWords } from '@/lib/dailyFight';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
const fight = dailyFightFor(new Date(2026, 10, 6, 21));

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const cell = (term) => [...container.querySelectorAll('dt')].find((dt) => dt.textContent === term)?.nextElementSibling?.textContent;
const nextLine = () => container.querySelector('[data-nightly-next]')?.textContent;

describe('Nightly', () => {
  it('states the rules in plain words and starts the fight', async () => {
    const onStart = vi.fn();
    await act(async () => {
      root.render(<DailyFight fight={fight} record={{}} onClose={() => {}} onStart={onStart} />);
    });
    expect(container.querySelector('[data-daily-rules]').textContent).toBe(fight.modifier.rules);
    expect(container.textContent).toContain(fight.crew.name);
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  // A sat night can be shown off from the briefing too: the result and the
  // streak, never the rules or the crew printed above the button.
  it('offers a sat night to share, and an open one nothing', async () => {
    await act(async () => {
      root.render(<DailyFight fight={fight} record={{}} onClose={() => {}} onStart={() => {}} />);
    });
    expect(container.querySelector('[data-share-nightly]')).toBeNull();
    await act(async () => {
      root.render(
        <DailyFight
          fight={fight}
          record={{ dailyKey: fight.key, dailyResult: 'win', dailyStreak: 2, dailyBest: 4 }}
          onClose={() => {}}
          onStart={() => {}}
        />,
      );
    });
    const share = container.querySelector('[data-share-nightly]');
    expect(share?.textContent.trim()).toBe('Share');
    const said = share.getAttribute('aria-label');
    expect(said).toBe('Share this Nightly. Still standing. Streak 2. Best 4. 18 plus.');
    for (const secret of [fight.modifier.name, fight.modifier.rules, fight.crew.name]) expect(said).not.toContain(secret);
    // Last night's result is not tonight's to share.
    await act(async () => {
      root.render(
        <DailyFight
          fight={fight}
          record={{ dailyKey: previousLocalDate(fight.key), dailyResult: 'win', dailyStreak: 2, dailyBest: 4 }}
          onClose={() => {}}
          onStart={() => {}}
        />,
      );
    });
    expect(container.querySelector('[data-share-nightly]')).toBeNull();
  });

  it('will not offer a second sitting once tonight is booked', async () => {
    const onStart = vi.fn();
    await act(async () => {
      root.render(
        <DailyFight
          fight={fight}
          record={{ dailyKey: fight.key, dailyResult: 'win', dailyStreak: 2, dailyBest: 4 }}
          onClose={() => {}}
          onStart={onStart}
        />,
      );
    });
    expect(button('Take the seat')).toBeFalsy();
    expect(container.textContent).toContain('You already won tonight');
    expect(container.textContent).toContain('2');
  });

  // The Streak is the one a win tonight carries on, and the line under it
  // names the next paying night and the wins left to it. Seeded one win short
  // of the first paying night, read from the table rather than restated.
  const first = NIGHTLY_MILESTONES[0];

  it('shows a live streak and the wins left to the next payout', async () => {
    const streak = first.night - 1;
    const record = { dailyKey: previousLocalDate(fight.key), dailyResult: 'win', dailyStreak: streak, dailyBest: streak };
    await act(async () => {
      root.render(<DailyFight fight={fight} record={record} onClose={() => {}} onStart={() => {}} />);
    });
    expect(cell('Streak')).toBe(String(streak));
    expect(nextLine()).toBe(nightlyNextLine(record, fight.key));
    expect(nextLine()).toContain('1 to go');
    expect(button('Take the seat')).toBeTruthy();
  });

  it('reads a dead streak as 0, with its best kept, and names the first payout', async () => {
    const record = {
      dailyKey: previousLocalDate(previousLocalDate(fight.key)), dailyResult: 'win', dailyStreak: 5, dailyBest: 5,
    };
    await act(async () => {
      root.render(<DailyFight fight={fight} record={record} onClose={() => {}} onStart={() => {}} />);
    });
    expect(cell('Streak')).toBe('0');
    expect(cell('Best')).toBe('5');
    expect(nextLine()).toBe(nightlyNextLine({}, fight.key));
    expect(nextLine()).toContain(`Win ${first.night} nights running: ${packWords(first.packs)}.`);
  });
});
