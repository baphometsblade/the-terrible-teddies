import { Check, Clock, Footprints, Gift, Martini } from 'lucide-react';
import { FOCUS_RING } from '@/lib/focus';
import { Progress } from '@/components/ui/progress';
import { CRAWL_UNLOCK_BATTLES } from '@/lib/barCrawl';
import { questReady } from '@/lib/seasonQuests';
import { Block, Payout, RoomButton } from './bits';

const MINUTE = 60 * 1000;

/** "2h 30m" or "12m": what is left of the walk, never "0m" while it is on. */
export const walkLeft = (ms) => {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
};

/** The night that is on, and saying you are in. */
export const TonightEvent = ({ live, spent, armed, onArm }) => (
  <Block icon={Martini} title={live ? live.name : 'A quiet night'} className={armed && !spent ? 'trim-brass relative' : ''}>
    <p className="mt-2 text-sm leading-relaxed text-plush-100">
      {live ? live.blurb : 'Nothing special is on. Everyone is at home with the person they married.'}
    </p>
    {live?.preview && (
      <p className="mt-2 text-sm text-plush-300">The room is dressed. The payout waits for the server.</p>
    )}
    {live && !live.preview && !spent && (
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <RoomButton onClick={onArm} aria-pressed={armed ? 'true' : undefined} className={armed ? 'text-brass-200' : ''}>
          {armed && <Check aria-hidden="true" className="h-4 w-4 text-emerald-300" strokeWidth={3} />}
          {armed ? 'You are in' : 'I’m in'}
        </RoomButton>
        {armed && <p className="min-w-0 flex-1 text-sm text-plush-200">Your next fight takes it.</p>}
      </div>
    )}
    {live && spent && <p className="mt-2 text-sm text-plush-300">You already took tonight’s round.</p>}
  </Block>
);

/** This week's crawl as a route: where you have been, and where you are. */
export const Crawl = ({ crawl, onSkip, hereRef }) => {
  const at = crawl.stops.findIndex((stop) => !stop.met);
  const walked = crawl.stops.filter((stop) => stop.met).length;
  return (
    <Block
      icon={Footprints}
      title={crawl.title || 'Bar crawl'}
      aside={crawl.unlocked && <Payout coins={crawl.reward.coins} packs={crawl.reward.packs} dim={crawl.claimed} />}
    >
      {!crawl.unlocked ? (
        <p className="mt-2 text-sm leading-relaxed text-plush-100">
          {`${CRAWL_UNLOCK_BATTLES === 3 ? 'Three' : CRAWL_UNLOCK_BATTLES} fights, then the crawl. The bars can wait.`}
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-plush-200">
            {crawl.claimed
              ? 'This week’s crawl already bought the round.'
              : `${walked} of ${crawl.stops.length} stops this week, in order.`}
          </p>
          <ol className="mt-3">
            {crawl.stops.map((stop, i) => {
              const here = i === at;
              const last = i === crawl.stops.length - 1;
              return (
                <li key={stop.id} className="relative flex gap-3 pb-3 last:pb-0">
                  {!last && (
                    <span aria-hidden="true" className={`absolute left-[11px] top-6 h-full w-0.5 ${stop.met ? 'bg-emerald-300/45' : 'bg-white/10'}`} />
                  )}
                  <span
                    aria-hidden="true"
                    className={`relative mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-night-900 font-display text-xs font-extrabold tabular-nums ring-1 ring-inset ${
                      stop.met ? 'text-emerald-300 ring-emerald-300/50' : here ? 'text-brass-200 ring-brass-300/70' : 'text-plush-300 ring-white/15'}`}
                  >
                    {stop.met ? <Check className="h-3.5 w-3.5" strokeWidth={3.2} /> : i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p
                      ref={here ? hereRef : undefined}
                      tabIndex={here ? -1 : undefined}
                      className={`rounded font-display text-[15px] font-bold leading-tight ${FOCUS_RING} ${here || stop.met ? 'text-white' : 'text-plush-200'}`}
                    >
                      {stop.name}
                      <span className="sr-only">{stop.met ? ', done' : here ? ', next' : ''}</span>
                    </p>
                    <p className="mt-0.5 text-sm leading-snug text-plush-200">{stop.line}</p>
                    {here && crawl.waiting && (
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                        <p className="inline-flex items-center gap-1.5 text-sm font-semibold tabular-nums text-brass-200">
                          <Clock aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                          {`${walkLeft(crawl.waitMs)} to walk`}
                        </p>
                        <RoomButton onClick={onSkip}>{`Skip the walk · ${crawl.skipGems} gems`}</RoomButton>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {crawl.done && !crawl.claimed && (
            <p ref={hereRef} tabIndex={-1} className={`mt-3 rounded text-sm font-semibold text-brass-200 ${FOCUS_RING}`}>
              Walked. Your round is on the bar, at the top.
            </p>
          )}
        </>
      )}
    </Block>
  );
};

/** The party's own list, while the server says there is one. */
export const PartyQuests = ({ party, quests, progress }) => (
  <Block icon={Gift} title={`${party.name} quests`}>
    <ul className="mt-3 space-y-3.5">
      {quests.map((quest) => {
        const done = progress.claimed.includes(quest.id);
        const ready = party.status === 'active' && questReady(quest, progress);
        const have = Math.min(quest.target, progress[quest.stat] || 0);
        return (
          <li key={quest.id}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-display text-[15px] font-bold leading-tight text-white">{quest.name}</p>
                <p className="mt-0.5 text-sm leading-snug text-plush-200">{quest.line}</p>
              </div>
              <Payout coins={quest.reward.coins} packs={quest.reward.packs} dim={done} />
            </div>
            {done ? (
              <p className="mt-1.5 inline-flex items-center gap-1.5 text-sm text-plush-200">
                <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-300" strokeWidth={3} />
                Taken.
              </p>
            ) : ready ? (
              <p className="mt-1.5 text-sm font-semibold text-brass-200">Done. It is on the bar, at the top.</p>
            ) : (
              <div className="mt-2 flex items-center gap-3">
                <Progress
                  aria-label={`${quest.name}: ${have} of ${quest.target}`}
                  value={(have / quest.target) * 100}
                  className="h-2 flex-1 bg-night-950/70 ring-1 ring-inset ring-white/[0.08] [&>div]:bg-gradient-to-r [&>div]:from-brass-200 [&>div]:to-brass-500"
                />
                <span aria-hidden="true" className="text-sm font-semibold tabular-nums text-plush-100">{`${have} of ${quest.target}`}</span>
              </div>
            )}
            {party.status !== 'active' && !done && (
              <p className="mt-1.5 text-sm text-plush-300">The server has not opened this list.</p>
            )}
          </li>
        );
      })}
    </ul>
  </Block>
);
