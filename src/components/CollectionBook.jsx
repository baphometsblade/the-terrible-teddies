import { useLayoutEffect, useRef, useState } from 'react';
import { Check, BookOpen, Star } from 'lucide-react';
import { Progress } from '@/components/ui/progress';
import { useGameStore, ALL_CARDS, coinsForDuplicate } from '../stores/gameStore';
import { albumAttention, albumLead, bookOf } from '@/lib/collectionBook';
import { BUNDLED_SEASON_IDS, evergreenCards } from '@/data/seasonsCatalog';
import { countdownMs, formatCountdown, showInAlbum } from '@/lib/seasons';
import { useSeasonClock, useSeasonSnapshot, useVisibleSeasons } from '@/hooks/useSeasonSnapshot';
import { closesLine, floorClock, floorProgress, ownedOf } from '@/lib/seasonFloorCopy';
import VaultMark from './VaultMark';
import { ArtOrEmoji } from './TeddyCard';
import { STAR_CAP, nextStarTarget, starCost, starSetReady, starringUnlocked, starCount } from '@/lib/cardStars';
import { starMark } from '@/lib/retentionMarks';
import { claimRetentionMark } from '@/utils/supabaseClient';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';
import { RARITY, RARITY_METAL } from '@/lib/rarity';
import { hasAuthSession } from '@/lib/coinGrants';
import { rehydrateSave } from '@/lib/saveBinding';
import {
  claimCollectionSetOnServer, claimStarSetOnServer, serverPaid, serverUnavailable,
} from '@/lib/rewardClaimClient';

const rewardWords = (reward) => {
  const parts = [];
  if (reward.coins) parts.push(`${reward.coins.toLocaleString()} coins`);
  if (reward.packs) parts.push(`${reward.packs} ${reward.packs === 1 ? 'card pack' : 'card packs'}`);
  return parts.join(' and ');
};

// What the last round bought: the card, small, with the star it came home with.
const StarredCard = ({ card, stars }) => (
  <div data-star-card={card.id} className="mt-3 flex items-center gap-3">
    <span
      aria-hidden="true"
      className={`relative grid h-16 w-12 shrink-0 place-items-center overflow-hidden rounded-md bg-gradient-to-b ring-1 ring-white/10 ${RARITY[card.rarity].bg}`}
    >
      <ArtOrEmoji teddy={card} sizes="48px" emojiClassName="text-xl" imgClassName="absolute inset-0 h-full w-full object-cover" />
    </span>
    <div className="min-w-0">
      <p className="text-sm font-semibold text-white">{card.name} came home again. Star {stars} of {STAR_CAP}.</p>
      <span aria-hidden="true" className="mt-1 flex gap-1">
        {Array.from({ length: STAR_CAP }, (_, i) => (
          <Star key={i} className={`h-4 w-4 ${i < stars ? 'fill-brass-300 text-brass-300' : 'text-plush-300'}`} strokeWidth={2} />
        ))}
      </span>
    </div>
  </div>
);

// One rarity, owned and missing, with its completion reward. Missing names
// stay behind a control so a set of twenty does not bury the next one.
const SetRow = ({ row, claimed, onClaim, star, onStar, starred, starReady, starClaimed, onStarClaim }) => {
  const [open, setOpen] = useState(false);
  const percent = row.total ? (row.owned / row.total) * 100 : 0;
  return (
    <section className="panel-glass rounded-2xl p-4">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-1 h-3 w-3 shrink-0 rounded-full ring-1 ring-black/40"
          style={{ background: RARITY_METAL[row.id] }}
        />
        <div className="min-w-0 flex-1">
          <h2 data-tier={row.id} tabIndex={-1} className="font-display text-lg font-extrabold leading-tight text-white focus:outline-none">{row.name}</h2>
          <p className="mt-0.5 text-sm text-plush-200">{row.blurb}</p>
          <p className="mt-0.5 text-sm text-plush-300">
            <span className="tabular-nums">{row.owned} of {row.total}</span>
            {' · '}
            {rewardWords(row.reward)}
          </p>
          <Progress
            value={percent}
            aria-label={`${row.name}: ${row.owned} of ${row.total}`}
            className="mt-3 h-2 bg-night-950/70 ring-1 ring-inset ring-white/[0.06] [&>div]:bg-gradient-to-r [&>div]:from-brass-200 [&>div]:to-brass-500"
          />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {row.missing.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? `Hide the list, ${row.name}` : `${row.name}. Haven’t had, ${row.missing.length}`}
            onClick={() => setOpen((value) => !value)}
            className={`btn-glass h-11 rounded-lg px-3 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
          >
            {open ? 'Hide the list' : `Haven’t had, ${row.missing.length}`}
          </button>
        )}
        {row.complete && !claimed && (
          <button
            type="button"
            onClick={onClaim}
            aria-label={`Claim ${row.name}`}
            className={`btn-brass h-11 rounded-lg px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
          >
            Claim
          </button>
        )}
        {claimed && (
          <span className="inline-flex h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-plush-200">
            <Check aria-hidden="true" className="h-4 w-4 text-emerald-300" strokeWidth={3} />
            Claimed
          </span>
        )}
        {row.complete && !claimed && (
          <span className="sr-only">{row.name} is complete.</span>
        )}
        {star && (
          <button
            type="button"
            onClick={onStar}
            onKeyDown={ignoreKeyRepeat}
            aria-label={`${row.name}. Another round, ${star.cost} coins`}
            className={`btn-glass h-11 rounded-lg px-3 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
          >
            Another round, {star.cost} coins
          </button>
        )}
        {starReady && !starClaimed && (
          <button
            type="button"
            onClick={onStarClaim}
            aria-label={`${row.name}. They all stayed`}
            className={`btn-brass h-11 rounded-lg px-3 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
          >
            They all stayed
          </button>
        )}
        {starClaimed && <span className="text-sm text-plush-300">The whole tier came home.</span>}
      </div>

      {star && (
        <p data-star-next="" className="mt-2 text-sm text-plush-300">
          A round stars one card you own here, the least starred first. Next is {star.name}, star {star.next} of {STAR_CAP}.
        </p>
      )}
      <div role="status">{starred && <StarredCard {...starred} />}</div>

      {open && row.missing.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-white/10 pt-3">
          {row.missing.map((card) => (
            <li key={card.id} className="text-sm text-plush-200">{card.name}</li>
          ))}
        </ul>
      )}
    </section>
  );
};

const CollectionBook = () => {
  const {
    ownedCards, claimedSets, claimCollectionSet, cardStars, coins, claimedStarSets,
    raiseCardStar, claimStarSet,
  } = useGameStore();
  const snap = useSeasonSnapshot();
  const seasons = useVisibleSeasons();
  const live = seasons.find((row) => row.status === 'active') || null;
  const elapsed = useSeasonClock(live?.id || '', snap.serverNow, live?.status || '');
  const evergreen = evergreenCards(ALL_CARDS);
  const rows = bookOf(evergreen, ownedCards);
  const lead = albumLead(albumAttention(rows, claimedSets));
  const seasonal = ALL_CARDS.filter((card) => (
    BUNDLED_SEASON_IDS.has(card.id) && showInAlbum(card.id, ownedCards.includes(card.id), seasons, BUNDLED_SEASON_IDS)
  ));
  const partyHeld = ownedOf(seasonal.map((card) => card.id), ownedCards);
  const partyProgress = floorProgress(partyHeld, seasonal.length);
  const partyLeft = live ? countdownMs(live, snap.serverNow, elapsed) : null;
  const partyClock = partyLeft == null || partyLeft <= 0 ? '' : formatCountdown(partyLeft);
  const [said, setSaid] = useState('');
  // The last round bought, drawn and said in the row it was bought in.
  const [round, setRound] = useState(null);
  const starsOpen = starringUnlocked(ownedCards);
  const quietUntil = useRef(0);

  // Claim goes once it is pressed, and so does a round the coins no longer
  // stretch to. The focus went to the top of the page with them; it stays in
  // the tier they were pressed in.
  const book = useRef(null);
  const pressed = useRef(null);
  useLayoutEffect(() => {
    const tier = pressed.current;
    pressed.current = null;
    if (tier === null || document.activeElement !== document.body) return;
    book.current?.querySelector(`[data-tier="${tier}"]`)?.focus({ preventScroll: true });
  });

  const claim = async (row) => {
    let paid = null;
    if (hasAuthSession()) {
      const owner = useGameStore.getState().ownerUserId;
      const receipt = await claimCollectionSetOnServer(row.id, owner);
      rehydrateSave();
      if (owner && useGameStore.getState().ownerUserId && useGameStore.getState().ownerUserId !== owner) return;
      if (serverPaid(receipt)) {
        useGameStore.getState().applyServerReward(receipt);
        paid = { coins: receipt.coins || 0, packs: receipt.packs || 0 };
      } else if (!serverUnavailable(receipt)) {
        return;
      }
    }
    if (!paid) paid = claimCollectionSet(row.id);
    if (!paid) return;
    pressed.current = row.id;
    setSaid(`${row.name} claimed: ${rewardWords(paid)}.`);
  };

  // The second tap of a double tap is not another round.
  const star = (row) => {
    if (Date.now() < quietUntil.current) return;
    const paid = raiseCardStar(row.id);
    if (!paid) return;
    quietUntil.current = Date.now() + DOUBLE_PRESS_MS;
    pressed.current = row.id;
    setRound({ setId: row.id, card: evergreen.find((card) => card.id === paid.id), stars: paid.stars });
  };

  const starSet = async (row) => {
    let paid = null;
    if (hasAuthSession()) {
      const owner = useGameStore.getState().ownerUserId;
      const receipt = await claimStarSetOnServer(row.id, owner);
      rehydrateSave();
      if (owner && useGameStore.getState().ownerUserId && useGameStore.getState().ownerUserId !== owner) return;
      if (serverPaid(receipt)) {
        useGameStore.getState().applyServerReward(receipt);
        paid = { coins: receipt.coins || 0, packs: receipt.packs || 0 };
      } else if (!serverUnavailable(receipt)) {
        return;
      }
    }
    if (!paid) paid = claimStarSet(row.id);
    if (!paid) return;
    claimRetentionMark(starMark(row.id));
    pressed.current = row.id;
    setSaid(`${row.name}: they all stayed. ${rewardWords(paid)}.`);
  };

  return (
    <div ref={book} className="mb-8 space-y-3">
      <div className="flex items-center gap-2 px-1">
        <BookOpen aria-hidden="true" className="h-4 w-4 text-brass-300" strokeWidth={2.2} />
        <p className="text-sm text-plush-300">
          {starsOpen
            ? 'Fill a tier. Stars are another night with them. They do not hit harder.'
            : 'Fill a tier. The house buys the next round, once.'}
        </p>
      </div>
      {lead ? <p className="px-1 text-sm font-semibold text-brass-200" data-album-chase="">{lead}</p> : null}
      <div role="status" className="sr-only">{said}</div>
      {seasonal.length > 0 && (
        <section className="panel-glass rounded-2xl p-4">
          <h2 className="font-display text-lg font-extrabold text-white">The Naughty List</h2>
          <p className="mt-1 text-sm text-plush-200">Office party. They leave the packs when the night does. Copies you own stay.</p>
          {partyClock ? (
            <p className="mt-1 font-display text-base font-extrabold tabular-nums text-brass-200" data-season-clock>{floorClock(partyClock)}</p>
          ) : null}
          {live ? <p className="text-sm text-plush-300">{closesLine(live.ends_at)}</p> : null}
          {partyProgress ? (
            <>
              <p className="mt-2 text-sm text-plush-200" data-season-progress>{partyProgress}</p>
              <Progress
                value={seasonal.length ? (partyHeld / seasonal.length) * 100 : 0}
                aria-label={`The Naughty List: ${partyHeld} of ${seasonal.length}`}
                className="mt-2 h-2 bg-night-950/70 ring-1 ring-inset ring-white/[0.06] [&>div]:bg-gradient-to-r [&>div]:from-brass-200 [&>div]:to-brass-500"
              />
            </>
          ) : null}
          <ul className="mt-3 space-y-2">
            {seasonal.map((card) => (
              <li key={card.id} className="text-sm text-plush-200">
                <span className="font-semibold text-white">{card.name}</span>
                <span className="text-plush-300"> · {card.rarity} · {card.cost} cost · {card.attack}/{card.defense}</span>
                {ownedCards.includes(card.id) ? <span className="text-plush-300"> · owned</span> : null}
                <span className="mt-1 block"><VaultMark cardId={card.id} seasons={seasons} /></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {rows.map((row) => {
        const target = starsOpen ? nextStarTarget(evergreen, ownedCards, cardStars, row.id) : null;
        const cost = target ? starCost(target.id, cardStars, coinsForDuplicate) : null;
        const starred = evergreen
          .filter((card) => card.rarity === row.id && ownedCards.includes(card.id))
          .reduce((n, card) => n + (starCount(cardStars, card.id) > 0 ? 1 : 0), 0);
        return (
          <SetRow
            key={row.id}
            row={{ ...row, blurb: starsOpen && starred ? `${row.blurb} ${starred} starred.` : row.blurb }}
            claimed={claimedSets.includes(row.id)}
            onClaim={() => claim(row)}
            star={target && cost != null && coins >= cost
              ? { cost, name: target.name, next: starCount(cardStars, target.id) + 1 } : null}
            onStar={() => star(row)}
            starred={round?.setId === row.id ? { card: round.card, stars: round.stars } : null}
            starReady={starsOpen && starSetReady(evergreen, ownedCards, cardStars, row.id)}
            starClaimed={claimedStarSets.includes(row.id)}
            onStarClaim={() => starSet(row)}
          />
        );
      })}
    </div>
  );
};

export default CollectionBook;
