import { useState } from 'react';
import { Check } from 'lucide-react';
import { ALL_CARDS, useGameStore } from '@/stores/gameStore';
import { useSeasonClock, useSeasonSnapshot } from '@/hooks/useSeasonSnapshot';
import { countdownMs, formatCountdown } from '@/lib/seasons';
import { abilityLabel } from '@/lib/abilities';
import { moveFor } from '@/lib/moves';
import { DOOR_KICKER, peekLine } from '@/lib/seasonDoorCopy';
import {
  FLOOR_KICKER, closesLine, floorClock, floorPacks, floorProgress, ownedOf,
} from '@/lib/seasonFloorCopy';
import { questReady, questState, questsFor } from '@/lib/seasonQuests';
import { usePartyDoor } from '@/hooks/usePartyDoor';
import PartyDoor from './PartyDoor';
import { CardBack } from './TeddyCard';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { hasAuthSession } from '@/lib/coinGrants';
import { rehydrateSave } from '@/lib/saveBinding';
import { claimSeasonQuestOnServer, serverPaid, serverUnavailable } from '@/lib/rewardClaimClient';
import { Progress } from '@/components/ui/progress';
import { responsiveThumb } from '@/lib/preloadArt';

const rewardWords = (reward) => {
  const parts = [];
  if (reward.coins) parts.push(`${reward.coins} coins`);
  if (reward.packs) parts.push(`${reward.packs} ${reward.packs === 1 ? 'card pack' : 'card packs'}`);
  return parts.join(' and ');
};

/**
 * The season tab. An upcoming row is the peek: names, no buttons, nothing
 * for sale. Once the server says the party is on, the same tab is the list
 * you are collecting, the night it closes, and the quests the back room pays.
 */
const SeasonFloor = ({ season, comingSoon }) => {
  const snap = useSeasonSnapshot();
  const elapsed = useSeasonClock(season?.id || '', snap.serverNow, season?.status || '');
  const ownedCards = useGameStore((state) => state.ownedCards);
  const seasonQuest = useGameStore((state) => state.seasonQuest);
  const [said, setSaid] = useState('');
  const party = usePartyDoor();
  if (!season) return null;

  const preview = !comingSoon && season.status === 'preview';
  const live = !comingSoon && !preview;
  const left = live ? countdownMs(season, snap.serverNow, elapsed) : null;
  const clock = left == null || left <= 0 ? '' : formatCountdown(left);
  const ids = season.card_ids || [];
  const held = ownedOf(ids, ownedCards);
  const progress = floorProgress(held, ids.length);
  const closes = live ? closesLine(season.ends_at) : '';
  const packs = live ? floorPacks(season.pack_weight_boost) : '';
  const quests = live ? questsFor(season.id) : [];
  const questProgress = questState(seasonQuest, live ? season : null);

  const claim = async (quest) => {
    let paid = null;
    if (hasAuthSession()) {
      const owner = useGameStore.getState().ownerUserId;
      const receipt = await claimSeasonQuestOnServer(quest.id, owner);
      rehydrateSave();
      if (owner && useGameStore.getState().ownerUserId && useGameStore.getState().ownerUserId !== owner) return;
      if (serverPaid(receipt)) {
        useGameStore.getState().applyServerReward(receipt);
        paid = { coins: receipt.coins || 0, packs: receipt.packs || 0 };
      } else if (!serverUnavailable(receipt)) {
        setSaid('Not yet.');
        return;
      }
    }
    if (!paid) paid = useGameStore.getState().claimSeasonQuest(quest.id);
    setSaid(paid ? `${quest.name} paid. ${rewardWords(paid)}.` : 'Not yet.');
  };

  return (
    <div className="panel-glass rounded-2xl p-5">
      <p className={`label-caps ${comingSoon ? 'text-brass-200' : 'text-red-200'}`}>
        {comingSoon ? DOOR_KICKER : preview ? 'Limited' : FLOOR_KICKER}
      </p>
      <h3 className="mt-1 font-display text-2xl font-extrabold text-white">{season.name}</h3>
      <div role="status" className="sr-only">{said}</div>

      {comingSoon ? (
        <p className="mt-2 text-sm text-plush-200">{peekLine(ids.length)}</p>
      ) : (
        <>
          {clock ? (
            <p className="mt-1 font-display text-lg font-extrabold tabular-nums leading-tight text-brass-200" data-season-clock>
              {floorClock(clock)}
            </p>
          ) : null}
          {closes ? <p className="text-sm text-plush-300" data-season-closes>{closes}</p> : null}
          {progress ? (
            <>
              <p className="mt-2 text-sm text-plush-200" data-season-progress>{progress}</p>
              <Progress
                value={ids.length ? (held / ids.length) * 100 : 0}
                aria-label={`${season.name}: ${held} of ${ids.length}`}
                className="mt-2 h-2 bg-night-950/70 ring-1 ring-inset ring-white/[0.06] [&>div]:bg-gradient-to-r [&>div]:from-brass-200 [&>div]:to-brass-500"
              />
            </>
          ) : null}
          {packs ? <p className="mt-3 text-sm leading-snug text-plush-200" data-season-weight>{packs}</p> : null}
          {preview && (
            <p className="mt-2 text-sm text-plush-300">Preview. The server has not put them in packs yet.</p>
          )}
        </>
      )}

      {live && (
        <PartyDoor door={party.door} pending={party.pending} said={party.said} onClaim={party.claim} />
      )}

      {quests.length > 0 && (
        <div className="mt-5 border-t border-white/10 pt-4">
          <h4 className="font-display text-lg font-extrabold text-white">While the party is on</h4>
          <ul className="mt-2 space-y-3">
            {quests.map((quest) => {
              const done = questProgress.claimed.includes(quest.id);
              const ready = questReady(quest, questProgress);
              const have = questProgress[quest.stat] || 0;
              return (
                <li key={quest.id} className="text-sm text-plush-200">
                  <span className="font-semibold text-white">{quest.name}. </span>
                  {quest.line} {have}/{quest.target}.
                  {ready && (
                    <button
                      type="button"
                      onClick={() => claim(quest)}
                      onKeyDown={ignoreKeyRepeat}
                      className={`btn-brass mt-2 flex h-11 w-full items-center justify-center rounded-xl px-4 font-display text-sm font-bold sm:w-auto ${FOCUS_OUTLINE}`}
                    >
                      {`Take ${quest.name}`}
                    </button>
                  )}
                  {done && (
                    <span className="mt-1 flex items-center gap-1.5 text-plush-300">
                      <Check aria-hidden="true" className="h-4 w-4 text-emerald-300" strokeWidth={3} />
                      Taken.
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {live ? (
        <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {ids.map((id) => {
            const card = ALL_CARDS.find((row) => row.id === id);
            if (!card) return null;
            const mine = ownedOf([id], ownedCards) > 0;
            const art = responsiveThumb(card.id, card.artThumb);
            return (
              <li key={id} className="overflow-hidden rounded-xl bg-night-950/50 ring-1 ring-inset ring-white/10">
                <div className="relative aspect-[3/4] bg-night-950">
                  {!art && <CardBack className="absolute inset-0 h-full w-full" mini framed="out" />}
                  {art && (
                    <picture className="contents">
                      {art.avifSrcSet && (
                        <source type="image/avif" srcSet={art.avifSrcSet} sizes={art.sizes} />
                      )}
                      <img
                        src={art.src}
                        srcSet={art.webpSrcSet || undefined}
                        sizes={art.webpSrcSet ? art.sizes : undefined}
                        alt=""
                        width={art.width}
                        height={art.height}
                        loading="lazy"
                        decoding="async"
                        className={`h-full w-full object-cover ${mine ? '' : 'opacity-45 grayscale'}`}
                      />
                    </picture>
                  )}
                </div>
                <p className="px-2 pt-1.5 text-xs font-semibold leading-tight text-white">{card.name}</p>
                <p className="px-2 pb-2 text-[11px] leading-snug text-plush-200">
                  {mine ? 'On your list' : 'Not yet'}
                  {' · '}
                  {card.rarity}
                </p>
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className="mt-4 space-y-2">
          {ids.map((id) => {
            const card = ALL_CARDS.find((row) => row.id === id);
            if (!card) return null;
            const move = moveFor(card);
            return (
              <li key={id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm text-plush-100">
                <span className="font-semibold text-white">{card.name}</span>
                <span className="text-plush-300">
                  {card.rarity} · {card.cost} cost · {card.attack}/{card.defense}
                  {card.ability && card.ability !== 'none' ? ` · ${abilityLabel(card.ability)}` : ''}
                  {move ? ` · ${move.name}` : ''}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default SeasonFloor;
