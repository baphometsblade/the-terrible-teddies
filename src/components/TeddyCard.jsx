import { useLayoutEffect, useRef, useState } from 'react';
import { useGameStore } from '@/stores/gameStore';
import { motion } from 'framer-motion';
import {
  Shield, Crosshair, ShieldHalf, Ghost, Castle, Flame, Bug, Crown, Rabbit, Beer, Heart, Moon,
  Layers, Bomb, Swords, Sparkles, Wine, Clock, Ban, Receipt,
} from 'lucide-react';
import { abilityLabel } from '@/lib/abilities';
import { RARITY, RARITY_METAL } from '@/lib/rarity';

// Signed-in cards catch a brighter lip. Kept off rarity.js: that table is on
// the boot path, and the entry chunk has almost no gzip room left.
const HOUSE_RARITY_METAL = {
  common: 'linear-gradient(160deg, #f5f5f4 0%, #a8a29e 22%, #57534e 48%, #d6d3d1 72%, #44403c 100%)',
  uncommon: 'linear-gradient(160deg, #d1fae5 0%, #34d399 22%, #047857 48%, #6ee7b7 72%, #064e3b 100%)',
  rare: 'linear-gradient(160deg, #e0f2fe 0%, #38bdf8 22%, #0369a1 48%, #7dd3fc 72%, #0c4a6e 100%)',
  epic: 'linear-gradient(160deg, #fae8ff 0%, #e879f9 22%, #7e22ce 48%, #f0abfc 72%, #4c1d95 100%)',
  legendary: 'linear-gradient(160deg, #fff7d6 0%, #fde68a 18%, #b45309 42%, #fef3c7 64%, #78350f 82%, #fbbf24 100%)',
};
import { BrassCoin } from '@/components/ui/coin';
import { COSMETIC_FRAMES } from '@/lib/cosmetics';
import { cardBackId } from '@/lib/wardrobe';
import { gleamFor, ringId, wearsHolo } from '@/lib/cardFinish';
import MoveMark, { MoveIcon } from './MoveMark';
import { hasLastOrdersArt, LastOrdersFigure } from './LastOrdersArt';
import { ART_WIDTHS, cardArtSources, isHouseFile } from '@/lib/preloadArt';
import { pictureIsOut } from '@/data/picturesOut';

// Dark-face fallbacks for cards without a rarity (typed opponent cards).
const TYPE_STYLES = {
  action: { bg: 'from-amber-900 to-night-800', border: 'border-amber-500', text: 'text-amber-300' },
  trap: { bg: 'from-purple-900 to-night-800', border: 'border-purple-500', text: 'text-purple-300' },
  special: { bg: 'from-cyan-900 to-night-800', border: 'border-cyan-500', text: 'text-cyan-300' },
};
// Battle Pass border cosmetics replace the rarity's metal with their own and
// add a glow (COSMETIC_FRAMES, in src/lib/cosmetics.js); the rarity stays
// readable from the type line.

// One icon set for every ability and effect. These were emoji, which every
// platform draws differently and which looked like stickers next to the
// photographic card art.
export const ABILITY_ICONS = {
  taunt: Shield,
  piercing: Crosshair,
  shield: ShieldHalf,
  stealth: Ghost,
  protect: Castle,
  fury: Flame,
  swarm: Bug,
  royal: Crown,
  rush: Rabbit,
  hungover: Beer,
  smitten: Heart,
  blackout: Moon,
  pour: Wine,
  orders: Clock,
  cutoff: Ban,
  tab: Receipt,
};
const EFFECT_ICONS = {
  heal: Heart,
  draw: Layers,
  damage: Bomb,
  buff: Swords,
  topUp: Wine,
  lastOrders: Clock,
  cutOff: Ban,
  onTab: Receipt,
};

const getTeddyEmoji = (teddy) => {
  if (teddy.type === 'trap') return '🪤';
  if (teddy.type === 'special') return '✨';

  // All-bear cast: every action card's art is a teddy variant. Rarity is
  // already communicated by the frame, badge, and shine — the art's job is
  // to keep the world 100% teddy.
  const rarityEmojis = {
    legendary: ['🐻‍❄️', '🧸'],
    epic: ['🐻‍❄️', '🐻'],
    rare: ['🐻', '🧸'],
    uncommon: ['🧸', '🐻'],
    common: ['🧸', '🐻'],
  };
  const options = rarityEmojis[teddy.rarity] || ['🧸', '🐻'];
  const n = typeof teddy.id === 'number'
    ? teddy.id
    : [...String(teddy.id || '')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  return options[Math.abs(n) % options.length];
};

// Card art slot: shows the generated illustration for this card if one has
// been shipped under public/cards/<id>.webp (or its small-viewport twin at
// public/cards/thumbs/<id>.webp). The picture stays invisible until it
// decodes, over the night-felt back, so a missing file never flashes a
// broken icon. The age gate still swaps the photo for the emoji cast.
// alt="" keeps the art
// decorative so accessible names don't change.
//
// `variant` picks the source: 'thumb' (default) serves the 192x256
// thumbnail for the many places art renders small (collection grid, battle
// hand) — those spots have no use for a 768x1024 original and downloading
// one there is pure waste (~9x the bytes a thumb needs, see
// scripts/make-card-thumbs.mjs). 'full' serves the original for the few
// spots that render art large enough to need it (e.g. the collection
// detail modal).
//
// 'responsive' offers the sizes through srcset and lets the browser choose
// by pixel density, for art drawn bigger than hand size but far smaller than
// the original — the menu's enlarged hero cards, where a thumbnail on a
// retina phone was upscaled about 2x and looked soft next to the frame.
// A standard-density screen still downloads only the thumbnail; a 2-3x
// phone takes the 480px mid size (public/cards/mid/), not the 768px
// original it used to, which was 3x the bytes for no pixel it could show.
//
// Formats: the thumb and mid sizes also ship as AVIF, offered through
// <picture> so a browser that decodes it takes it and the rest keep the
// WebP in the <img>. The full plate is WebP only. A set that brings its own
// art (teddy.art / teddy.artThumb) is drawn from those files alone. The
// <picture> is display: contents, so the <img> lays out exactly as it did
// on its own, and it is always there (with or without a <source>), so
// switching a card from thumb to full keeps the same <img>, which goes on
// painting the old picture until the new one has decoded.
//
// Fallback is two-stage: a failed thumb retries the full-res image before
// leaving the night-felt back, so a missing/stale thumbs/ entry never
// regresses a card that does have full art. A failed responsive image drops
// to that same chain. The picture is opacity 0 until onLoad, so the broken
// icon never shows.
//
// `loading` is lazy by default, for the long grids; a card that is shown the
// moment it mounts (a pack reveal's face) passes 'eager'. Decoding is async
// either way, so a large image never holds up the frame that shows it.
//
// Width and height are the file's own pixels (thumbs 192×256, full art
// 768×1024, both 3:4). The card slot sizes the image with CSS; the attributes
// are what the browser uses if that CSS has not arrived, so the slot does not
// jump. An eager face also asks for high fetch priority — that is the pack
// reveal, which is on screen the moment it mounts.
export const ART_INTRINSIC = {
  thumb: { width: 192, height: 256 },
  full: { width: 768, height: 1024 },
};

// The <img> takes no pointer events: it is alt="" decoration and the card
// around it owns the tap. Hit-testable, a long-press landed on the image and
// opened the phone's Save Image / Copy callout instead of reaching the card
// (draggable={false} only stops a desktop drag).
export const ArtOrEmoji = ({ teddy, emojiClassName = 'text-3xl', imgClassName = '', variant = 'thumb', sizes = '144px', loading = 'lazy', miniBack = true }) => {
  // Track which card id failed at which stage (not a boolean): a reused
  // component instance re-rendered with a different teddy must retry that
  // card's art instead of inheriting the previous card's failure, and a
  // thumb failure for this card must not be confused with a full-image
  // failure for it.
  const [failed, setFailed] = useState({ id: null, stage: null });
  // The id whose picture has decoded. Until then the plate stays invisible,
  // so a 404 never paints the browser's broken-image icon over the frame.
  const [ready, setReady] = useState(null);

  const thumbFailed = failed.id === teddy.id && failed.stage === 'thumb';
  const fullFailed = failed.id === teddy.id && failed.stage === 'full';
  const responsiveFailed = failed.id === teddy.id && failed.stage === 'responsive';
  const photoReady = ready === teddy.id;

  // SFW is the default on the document. Card photos are adult art, so they
  // stay off until the age gate has set data-content="nsfw". An unset flag
  // (unit tests, a story) still shows the picture.
  const heldBack = typeof document !== 'undefined' && document.documentElement.dataset.content === 'sfw';
  const safeId = /^(?:[1-9]\d*|[A-Za-z]{2}-[A-Za-z0-9-]+)$/.test(String(teddy.id ?? ''));
  if (!teddy.id || !safeId || heldBack) {
    return <div className={emojiClassName}>{getTeddyEmoji(teddy)}</div>;
  }
  // Away being redrawn: the back is the picture, and nothing is asked for. On a
  // whole card (`miniBack` off) it is drawn at the back's own size: the small
  // mark, made for a row's thumbnail, was 4px tall on a short phone's table.
  if (pictureIsOut(teddy.id)) {
    return <CardBack className="absolute inset-0 h-full w-full" mini={miniBack} framed="out" />;
  }
  // A Last Orders plate that never arrived still draws. The photo, when the
  // file is there, wins. Both stay behind the age gate above. Every other
  // missing plate keeps the night-felt back instead of the emoji.
  if (fullFailed && hasLastOrdersArt(teddy.id)) {
    return <LastOrdersFigure id={teddy.id} className={imgClassName} />;
  }

  // Once the thumb has failed for this card, fall through to the full
  // image regardless of the requested variant — that's the whole point of
  // the fallback chain. When the full plate fails too, the night-felt back
  // stays and the <img> is gone. art / artThumb override the id path for a
  // set that does not live at /cards/<id>.webp.
  // The house files for this id, unless the card names other ones. The
  // expansion sets spell out the house paths (art: '/cards/ck-chuck.webp'),
  // which still counts as the house files and gets the AVIF and mid sizes.
  const house = cardArtSources(teddy.id);
  const own = house && isHouseFile(teddy.art, house.full.webp) && isHouseFile(teddy.artThumb, house.thumb.webp)
    ? house
    : null;
  const thumb = own?.thumb.webp || teddy.artThumb || `/cards/thumbs/${teddy.id}.webp`;
  const full = own?.full.webp || teddy.art || `/cards/${teddy.id}.webp`;
  const box = variant === 'full' ? ART_INTRINSIC.full : ART_INTRINSIC.thumb;
  const priority = loading === 'eager' ? 'high' : undefined;
  const frame = photoReady ? null : (
    <CardBack className="absolute inset-0 h-full w-full" mini framed />
  );
  const markReady = () => setReady(teddy.id);
  const hidden = photoReady ? '' : 'opacity-0';

  if (!fullFailed && variant === 'responsive' && !responsiveFailed && !thumbFailed) {
    const webpSet = own
      ? `${own.thumb.webp} ${ART_WIDTHS.thumb}w, ${own.mid.webp} ${ART_WIDTHS.mid}w, ${full} ${ART_WIDTHS.full}w`
      : `${thumb} ${ART_WIDTHS.thumb}w, ${full} ${ART_WIDTHS.full}w`;
    return (
      <>
        {frame}
        <picture className="contents">
          {own && (
            <source
              key="avif"
              type="image/avif"
              srcSet={`${own.thumb.avif} ${ART_WIDTHS.thumb}w, ${own.mid.avif} ${ART_WIDTHS.mid}w`}
              sizes={sizes}
            />
          )}
          <img
            key="art"
            src={thumb}
            srcSet={webpSet}
            sizes={sizes}
            alt=""
            width={box.width}
            height={box.height}
            loading={loading}
            fetchPriority={priority}
            decoding="async"
            draggable={false}
            className={`pointer-events-none ${hidden} ${imgClassName}`}
            onLoad={markReady}
            onError={() => setFailed({ id: teddy.id, stage: 'responsive' })}
          />
        </picture>
      </>
    );
  }
  const useFull = variant === 'full' || thumbFailed || responsiveFailed;
  const src = useFull ? full : thumb;
  const shown = useFull ? ART_INTRINSIC.full : ART_INTRINSIC.thumb;

  return (
    <>
      {frame}
      {!fullFailed && (
        <picture className="contents">
          {own && !useFull && <source key="avif" type="image/avif" srcSet={own.thumb.avif} />}
          <img
            key="art"
            src={src}
            alt=""
            width={shown.width}
            height={shown.height}
            loading={loading}
            fetchPriority={priority}
            decoding="async"
            draggable={false}
            className={`pointer-events-none ${hidden} ${imgClassName}`}
            onLoad={markReady}
            onError={() => setFailed({ id: teddy.id, stage: useFull ? 'full' : 'thumb' })}
          />
        </picture>
      )}
    </>
  );
};

// The back of every card in the game. The house look is night felt, a
// stitched seam and brass emblem rings; a bought back (src/lib/wardrobe.js)
// repaints it through [data-card-back] in index.css. `look` forces one, for
// the wardrobe's own samples. Everywhere else it follows the equipped back.
const BACK_MARK = {
  'house-back': '🧸',
  'velvet-rope': '🌹',
  'neon-stall': '💋',
  'brass-knuckles': '👊',
  'brass-frame': '🖼️',
};

export const CardBack = ({ className = 'w-24 h-36', mini = false, look, framed = false }) => {
  const equipped = useGameStore((s) => s.equippedCardBack);
  const id = cardBackId(look || equipped);
  return (
    <div
      data-card-back={id}
      data-art-frame={framed === true ? '' : framed || undefined}
      // Standing in for a picture it is as silent as the picture (alt=""), or
      // a screen reader would read its emoji ahead of the card's name.
      aria-hidden={framed ? 'true' : undefined}
      className={`${className} card-back rounded-lg border-2 stitched-plush relative overflow-hidden grid place-items-center shadow-lg shadow-black/40`}
    >
      <div className="card-back-glow absolute inset-0 opacity-10" />
      <div className={`card-back-ring rounded-full border-2 grid place-items-center ${mini ? 'w-5 h-5' : 'w-12 h-12'}`}>
        {/* Mini used to be 8px, which a short phone's table scaled under 4px.
            18px in the card stays at 8px or more down to a 0.45 zoom. */}
        <div className={`rounded-full border border-white/40 grid place-items-center leading-none ${mini ? 'w-5 h-5 text-[18px]' : 'w-9 h-9 text-xl'}`}>
          {/* A picture that is away is a face-up card, not a loading back.
              The empty oval reads as a missing portrait; the teddy is the
              back, and the two used to look the same on the table. */}
          {framed === 'out' ? '' : (BACK_MARK[id] || '🧸')}
        </div>
      </div>
    </div>
  );
};

// A font size for print on the battle table, which the board scales to fit
// the felt (`zoom`, down to 0.45 on a short phone): raised just enough to
// stay at 8px or more on screen, in half pixels, and left alone at full size.
export const legibleSize = (px, zoom = 1) => (zoom < 1 ? Math.max(px, Math.ceil((8 / zoom) * 2) / 2) : px);

// One-line rules for the card: the ability keyword for creatures, an effect
// summary for traps and specials. Ability wins over effect — no card in
// ALL_CARDS carries both; revisit if one does.
const rulesFor = (teddy) => {
  if (teddy.ability && teddy.ability !== 'none') {
    return {
      Icon: ABILITY_ICONS[teddy.ability] || Sparkles,
      label: teddy.epithet || abilityLabel(teddy.ability),
    };
  }
  const Icon = EFFECT_ICONS[teddy.effect];
  if (!Icon) return null;
  const label = {
    heal: `+${teddy.amount} HP`,
    draw: `Draw ${teddy.amount}`,
    damage: `${teddy.amount} DMG`,
    buff: `+${teddy.amount} ATK`,
    topUp: `Top ${teddy.amount}`,
    lastOrders: `Orders ${teddy.amount}`,
    cutOff: `−${teddy.amount} NRG`,
    onTab: `Tab ${teddy.amount}`,
  }[teddy.effect];
  return { Icon, label };
};

// The two stat badges. Enamel pins rather than flat circles: a coloured face
// with a highlight along its top edge and a dark ring that seats it on the
// art. The faces are dark enough for white numerals at every point the digits
// cross (red-600/sky-700 at the top, 4.8:1 and 5.9:1, deepening below), and
// the highlight stays in the top band above them. The first version lit the
// upper half, right through the digits, over faces that started at red-400 and
// sky-400 — 2.8:1 and 2.1:1 — on every creature in the game.
// `raisedBy` is what a Royal ally adds to the attack right now: the badge
// shows the raised figure (`value` is the printed one) in BUFFED_TONE, and
// its title says where the rest comes from. `fontSize` overrides the
// numerals' size, for a board card scaled below full size (see legibleSize).
const StatBadge = ({ value, title, tone, className, board = false, raisedBy = 0, raisedFrom = 'a Royal ally', fontSize, ...data }) => (
  <div
    {...data}
    data-buffed={raisedBy > 0 ? '' : undefined}
    title={raisedBy > 0 ? `${title} (includes +${raisedBy} from ${raisedFrom || 'a Royal ally'})` : title}
    className={`absolute bottom-[3px] z-10 rounded-full grid place-items-center
      text-white font-display font-extrabold leading-none tabular-nums
      ring-[1.5px] ring-night-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_2px_4px_rgba(0,0,0,0.6)]
      ${board ? 'w-[28px] h-[28px] text-[14px]' : 'w-[22px] h-[22px] text-[11px]'} ${className}`}
    style={{
      background: `radial-gradient(ellipse 70% 32% at 50% 0%, rgba(255,255,255,0.4), transparent 100%), ${raisedBy > 0 ? BUFFED_TONE : tone}`,
      textShadow: '0 1px 1px rgba(0,0,0,0.6)',
      ...(fontSize ? { fontSize } : {}),
    }}
  >
    {value + raisedBy}
  </div>
);

const ATTACK_TONE = 'linear-gradient(180deg, #dc2626, #7f1d1d)';
// Attack a Royal ally is raising right now: the same pin struck in emerald,
// as the discounted cost coin is. Emerald-700 at the top keeps the white
// numerals above 4.5:1 wherever they cross, as the red and blue faces do.
const BUFFED_TONE = 'linear-gradient(180deg, #047857, #064e3b)';
const HP_TONE = 'linear-gradient(180deg, #0369a1, #0c4a6e)';
const WOUNDED_TONE = 'linear-gradient(180deg, #b91c1c, #450a0a)';

// A cost an effect has lowered (Swarm, with another creature already down):
// the same coin struck in green, as Hearthstone marks a discounted cost.
const COIN_DISCOUNT = 'radial-gradient(circle at 50% 30%, #ecfdf5, #34d399 55%, #047857)';

// Taunt on the table, in the colours of the side it guards: the player's
// brass, Chuck's crimson (the board's own metals).
const TAUNT_TONE = {
  player: {
    edge: '#fbbf24',
    glow: 'rgba(251, 191, 36, 0.42)',
    plate: 'linear-gradient(180deg, #fde68a 0%, #fbbf24 45%, #b45309 100%)',
    icon: 'text-night-950',
  },
  opponent: {
    edge: '#ef4444',
    glow: 'rgba(239, 68, 68, 0.45)',
    plate: 'linear-gradient(180deg, #f87171 0%, #dc2626 50%, #7f1d1d 100%)',
    icon: 'text-white',
  },
};

// A board card's ability, as an icon between its stat badges, with its name
// in sr-only text. The battle board itself hides the face and says the card
// in words instead (describeCard, src/lib/abilities.js), since a button's
// children are presentational. Taunt's is a metal plate in its side's colours, part of the frame drawn
// around the card (see TeddyCard): the rule that decides where every attack
// goes has to read from across the table.
const AbilityChip = ({ rules, taunt }) => (
  <div
    className={`absolute bottom-[5px] left-1/2 -translate-x-1/2 z-10 grid place-items-center rounded-full
      shadow-[0_2px_4px_rgba(0,0,0,0.6)] ${taunt
      ? `h-[24px] w-[24px] ring-[1.5px] ring-night-950 ${taunt.icon}`
      : 'h-[20px] w-[20px] bg-night-950/90 ring-1 ring-brass-300/50 text-brass-300'}`}
    style={taunt ? { background: taunt.plate } : undefined}
    title={rules.label}
  >
    <rules.Icon aria-hidden="true" className={taunt ? 'h-[14px] w-[14px]' : 'h-[12px] w-[12px]'} strokeWidth={2.5} fill={taunt ? 'currentColor' : 'none'} />
    <span className="sr-only">{rules.label}</span>
  </div>
);

// Rarity at hand size: a small cut gem in the tier's own metal, between the
// stat badges — the genre's convention (Hearthstone's gem), and legible at any
// zoom, which the word was not. It used to be the word in 6px small caps,
// tracked 0.12em, which at 1x rounded apart into "COMM ON" and "E PIC"; at a
// legible 8px, untracked, "Uncommon" is 43px wide and the gap between the
// badges is 42. The name is sr-only, for where the card is content; the
// battle board says its cards in words instead (describeCard).
const RarityGem = ({ rarity }) => (
  <>
    <span
      aria-hidden="true"
      data-rarity-gem={rarity}
      data-rarity-metal={rarity}
      className="inline-block h-[8px] w-[8px] rotate-45 rounded-[1.5px] ring-1 ring-night-950/80 shadow-[0_1px_2px_rgba(0,0,0,0.7)]"
      style={{ background: RARITY_METAL[rarity] }}
    />
    <span className="sr-only">{rarity}</span>
  </>
);

/**
 * The card at hand size (96×144), built around its art.
 *
 * The art fills the whole face. The previous frame gave it a 52px window — a
 * third of the card — above a textbox that was empty on every creature without
 * an ability, which is most of them: the one genuinely premium asset in the
 * game, the photographic plush art, was the smallest thing on the card. Now
 * the art is the card, with dark scrims at the top and bottom carrying the
 * name, the rules line and the stats, and a metallic frame per rarity drawn
 * as a gradient border. Epic and legendary carry a slow foil sweep
 * (index.css .foil), which honours the Animations switch.
 *
 * `variant="board"` is the same card on the battle table, where the rows are
 * scaled to fit the felt — to 0.6 and below on a small phone — and the hand
 * layout's small print fell apart: a 6px rarity line at 3.5px, 11px stats at
 * 6.5px. On the table the cost has been paid and means nothing, and the
 * frame's metal already says the rarity, so both go; the stats grow to 28px
 * badges with 14px numerals; the ability is an icon between them; and Taunt
 * is a frame treatment rather than a label over the name. `side` picks
 * Taunt's colours and `tauntActive` whether it is in force (a stealthed card
 * is not targetable at all, so its Taunt guards nothing).
 *
 * No text under 8px is letter-spaced, at any size: tracked 6px small caps
 * render as "COMM ON" and "E PIC" at 1x, the spacing rounding to whole pixels.
 */
// `lift` turns off the card's own hover lift, for wrappers that lift the card
// themselves and draw rings around it (the battle board): two lifts stacked,
// and the inner one moved the card out of the ring drawn around it.
// `artVariant` is ArtOrEmoji's variant, for cards drawn larger than hand size,
// and `artLoading` its loading hint.
// `dimmed` greys the art only — for a card the player does not own yet. The
// collection used to filter the whole card, which took the name, cost and
// stats below AA along with the picture.
// `costDelta` is what an effect does to the printed cost right now (Swarm's
// -1): the coin shows the cost the player would actually pay, in green when
// it is lower than printed.
// `resting` is a creature on the table that cannot attack this turn (Warming
// Up, Exhausted): its art dims, less than `dimmed` does, and nothing else
// does. The board used to fade the whole card, which took the Taunt frame
// down with it, and a resting Taunt creature still decides where every one
// of Chuck's attacks goes.
// `attackDelta` is what an aura adds to the printed attack right now (a
// Royal ally's +1): the badge shows the attack the card actually hits for,
// in emerald when raised, as costDelta does for the cost. Damage always
// included it; the badge used to print the base figure, so the numbers on
// the table did not add up to the ones in the log.
// `zoom` (board only) is the scale the table draws the card at. The small
// print — the numerals, a trap's two lines — grows by as much as it takes
// to stay at 8px or more on screen, and `nameless` (board only) drops the
// name, which cannot: at 0.64 on a 320px phone it rendered at 6.4px, and
// counter-scaled it would run to two lines over half the card. The board
// says each card in words beside it (GameBoard's CardWords, name included),
// and its preview shows it whole.
// `move` is the bear's own move as the face says it, `{ name, kind, state }`
// (moveFace in moveWords.js). A caller hands it in, because this card is on the
// menu and the book of moves is not. At hand size it is a line with the move's
// name; on the table it is a mark in the corner, lit while it can be pressed.
const TeddyCard = ({
  teddy, onClick, isSelected = false, isDisabled = false, cosmeticBorder = null,
  lift = true, artVariant = 'thumb', artLoading = 'lazy', dimmed = false,
  variant = 'hand', costDelta = 0, attackDelta = 0, raisedNote = 'a Royal ally', side = 'player', tauntActive, resting = false,
  nameless = false, zoom = 1, wearRing = true, hideName = false, move = null,
}) => {
  const board = variant === 'board';
  const legible = (px) => (board ? legibleSize(px, zoom) : px);
  const statSize = board && zoom < 1 ? legible(14) : undefined;
  // `hideName` is the overlapped hand: the visible strip carries the name
  // (GameBoard), and the line across the top would be cut by the next card.
  // A card whose picture is away keeps its name at any zoom: with neither, the
  // table drew the same card back for all of them, and there is no picture
  // under the name to cover, so it grows as far as it must to be read.
  const away = pictureIsOut(teddy.id);
  const showName = (away || !(board && nameless)) && !hideName;
  // Use rarity style if available, otherwise fall back to type style
  const rarityStyle = teddy.rarity ? RARITY[teddy.rarity] : null;
  const typeStyle = TYPE_STYLES[teddy.type] || TYPE_STYLES.action;
  const style = rarityStyle || typeStyle;
  const cosmetic = cosmeticBorder ? COSMETIC_FRAMES[cosmeticBorder] : null;
  const frameRef = useRef(null);
  const [houseCard, setHouseCard] = useState(false);
  // Read this card's own ancestors after the commit, before paint. A
  // document-wide query during render can see the previous tree, and the
  // tutorial marker must not restyle cards outside it.
  useLayoutEffect(() => {
    const node = frameRef.current;
    setHouseCard(Boolean(node?.closest('[data-house]') && !node.closest('[data-keep-look]')));
  }, []);
  const metals = houseCard ? HOUSE_RARITY_METAL : RARITY_METAL;
  const typeMetal = {
    action: metals.legendary,
    trap: metals.epic,
    special: metals.rare,
  };
  const metal = cosmetic?.metal
    || (teddy.rarity ? metals[teddy.rarity] : typeMetal[teddy.type] || typeMetal.action);

  const isAction = teddy.type === 'action';
  const hp = teddy.currentHp ?? teddy.defense;
  const wounded = teddy.currentHp !== undefined && teddy.currentHp < teddy.defense;
  const rules = rulesFor(teddy);
  const foil = teddy.rarity === 'legendary' ? 'foil' : teddy.rarity === 'epic' ? 'foil foil-epic' : teddy.rarity === 'rare' ? 'foil foil-rare' : '';
  const finish = useGameStore((s) => s.equippedFinish);
  const avatar = useGameStore((s) => s.equippedAvatar);
  const holo = wearsHolo(finish);
  const gleam = gleamFor(teddy.rarity);
  const cost = teddy.cost !== undefined ? teddy.cost + costDelta : undefined;
  const discounted = costDelta < 0;
  const taunt = board && (tauntActive ?? teddy.ability === 'taunt')
    ? TAUNT_TONE[side] || TAUNT_TONE.player
    : null;
  // On the table a creature's ability is the chip between its stats; a trap
  // keeps its rules line, since what it springs for is the whole card.
  const abilityChip = board && isAction && rules;
  const typeLabel = teddy.type ? teddy.type.charAt(0).toUpperCase() + teddy.type.slice(1) : '';

  return (
    // whileHover only — no whileTap. Framer Motion makes any element with a
    // tap gesture keyboard-reachable by giving it tabindex="0", so every card
    // in the game was a hidden tab stop that did nothing when activated: a
    // keyboard player tabbing a hand of seven met fourteen stops, half of them
    // dead, and the decorative cards on the menu put focusable content inside
    // aria-hidden (axe: aria-hidden-focus). The press is visual only, so CSS
    // :active does it without touching focus; the real controls are the
    // pressable wrappers each screen puts around the card.
    <motion.div
      whileHover={lift && !isDisabled ? { y: -3, scale: 1.03 } : {}}
      transition={{ type: 'spring', stiffness: 400, damping: 26 }}
    >
      <div
        ref={frameRef}
        data-cosmetic={cosmeticBorder || undefined}
        data-rarity-frame={teddy.rarity || undefined}
        data-variant={board ? 'board' : undefined}
        data-taunt={taunt ? side : undefined}
        // A pointer and a press only where something takes the press: this
        // card's own onClick, or the control around it ([role=button] — a
        // pressable wrapper that is not actionable has no role). Always on,
        // they made every card on the board look clickable, Chuck's and a
        // warming-up creature's included, under the board's own cursors.
        className={`
          w-24 h-36 rounded-[10px] relative overflow-hidden transition-transform duration-100
          ${isDisabled
            ? 'opacity-50 cursor-not-allowed'
            : `${onClick ? 'cursor-pointer active:scale-[0.97]' : ''} [[role=button]:active_&]:scale-[0.97]`}
        `}
        style={{
          border: '2px solid transparent',
          // The face (padding-box) under the metal (border-box): the standard
          // way to give a rounded element a gradient border.
          background: `linear-gradient(#100e0c, #100e0c) padding-box, ${metal} border-box`,
          // The selection ring lives in this same value: a Tailwind ring-2 is
          // a box-shadow too, and an inline boxShadow silently replaced it.
          boxShadow: `${isSelected ? '0 0 0 2px #1a1410, 0 0 0 4px #fcd34d, ' : ''}inset 0 0 0 1px rgba(255,244,220,0.18), 0 8px 18px -6px rgba(0,0,0,0.75)${cosmetic ? `, ${cosmetic.glow}` : ''}`,
        }}
        onClick={!isDisabled ? onClick : undefined}
      >
        {/* Full-bleed art. The emoji fallback sits on the tier's own face
            gradient so a card without art still reads as its rarity. */}
        <div
          data-art=""
          data-resting={resting && !dimmed ? '' : undefined}
          className={`absolute inset-0 rounded-[8px] overflow-hidden grid place-items-center bg-gradient-to-b ${style.bg} ${dimmed
            ? 'saturate-[0.3] brightness-[0.55]'
            : resting ? 'saturate-[0.6] brightness-[0.6]' : ''}`}
        >
          <ArtOrEmoji
            teddy={teddy}
            variant={artVariant}
            loading={artLoading}
            miniBack={false}
            emojiClassName="text-[34px] drop-shadow-[0_2px_4px_rgba(0,0,0,0.5)] -mt-2"
            imgClassName="absolute inset-0 w-full h-full object-cover"
          />
        </div>

        {/* Foil sweep (epic+) — above the art, below the text. */}
        {foil && !dimmed && !resting && <div className={`absolute inset-0 rounded-[8px] pointer-events-none ${foil}`} />}
        {gleam && <div className="rarity-gleam" data-gleam={gleam} aria-hidden="true" />}
        {holo && <div className="card-holo" aria-hidden="true" />}
        {wearRing && <div className="card-profile-ring" data-avatar={ringId(avatar)} aria-hidden="true" />}

        {/* Taunt's frame: a band of its side's metal just inside the rarity
            frame, lit inward, so a guarded card reads as walled in. Inside
            the card rather than a ring around it, because the board draws its
            own rings there (the valid-target red, the selection brass) and a
            second ring in the same place would hide them. */}
        {taunt && (
          <div
            aria-hidden="true"
            className="absolute inset-0 z-[5] rounded-[8px] pointer-events-none"
            style={{ boxShadow: `inset 0 0 0 2px ${taunt.edge}, inset 0 0 14px 2px ${taunt.glow}` }}
          />
        )}

        {/* Scrims: a shallow one under the name, a deeper one under the rules
            and stats, so the text stays legible over any art. */}
        {showName && <div className="absolute inset-x-0 top-0 h-9 bg-gradient-to-b from-black/80 via-black/45 to-transparent pointer-events-none" />}
        <div className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/70 to-transparent pointer-events-none ${board ? 'h-[50px]' : 'h-[62px]'}`} />

        {/* Name: up to two lines, which the top scrim covers. On one line 38
            of the 64 names were cut to an ellipsis, and the only way to read
            the rest was a hover tooltip that touch screens never show. In the
            hand it starts after the cost coin; on the board there is no coin,
            so it starts at the edge and stops short of the corner the target
            crosshair sits on. */}
        {showName && (
          <div className={`absolute top-[3px] z-10 ${board && away ? `left-[4px] ${move ? 'right-[22px]' : 'right-[3px]'}` : board ? `left-[5px] ${move ? 'right-[22px]' : 'right-[16px]'}` : cost === undefined ? 'left-[5px] right-[22px]' : 'left-[22px] right-[5px]'}`}>
            <span
              className={`block font-display font-extrabold leading-[1.1] text-white break-words ${board && away ? 'line-clamp-4 hyphens-auto tracking-tight' : 'line-clamp-2'} ${board ? 'text-[10px]' : 'text-[9px]'}`}
              style={{ textShadow: '0 1px 2px rgba(0,0,0,0.9)', ...(board && away && zoom < 1 ? { fontSize: legible(10) } : {}) }}
              title={teddy.name}
            >
              {teddy.name}
            </span>
          </div>
        )}

        {/* Cost: a brass coin, green when an effect has lowered it. Not on
            the table, where it has been paid. Top LEFT, as Hearthstone and
            Snap print it: the hand overlaps left to right, so each card shows
            only its left edge, and a coin in the right corner was hidden under
            the next card on every card but the last. */}
        {!board && cost !== undefined && (
          <BrassCoin
            size="card"
            className="absolute top-[2px] left-[2px] z-10"
            data-cost=""
            data-discounted={discounted ? '' : undefined}
            {...(discounted ? { style: { background: COIN_DISCOUNT }, title: `Discounted from ${teddy.cost}` } : {})}
          >
            {cost}
          </BrassCoin>
        )}

        {board && move && (
          <MoveMark kind={move.kind} state={move.state} zoom={zoom} className="absolute right-[2px] top-[2px] z-10" />
        )}

        {/* Rules line (hand size, and a trap on the table, where it sits
            over the type label whatever size the two have grown to). A bear's
            own move has the line under it. */}
        {rules && !abilityChip && (
          <div
            className={`absolute inset-x-[4px] z-10 flex items-center justify-center gap-[3px] font-bold leading-none text-plush-100 ${board ? '' : `${move ? 'bottom-[37px]' : 'bottom-[34px]'} text-[9px]`}`}
            style={{
              textShadow: '0 1px 2px rgba(0,0,0,0.9)',
              ...(board ? { bottom: Math.max(20, 9 + legible(9)), fontSize: legible(10) } : {}),
            }}
            title={abilityLabel(teddy.ability) || undefined}
          >
            <rules.Icon aria-hidden="true" className={`shrink-0 text-brass-300 ${board ? 'w-[11px] h-[11px]' : 'w-[9px] h-[9px]'}`} strokeWidth={2.5} />
            <span className="truncate">{rules.label}</span>
          </div>
        )}
        {abilityChip && <AbilityChip rules={rules} taunt={taunt} />}
        {!board && move && (
          <div
            data-move-line={move.kind}
            className="absolute inset-x-[4px] bottom-[27px] z-10 flex items-center justify-center gap-[2px] text-[8px] font-bold leading-none text-brass-200"
            style={{ textShadow: '0 1px 2px rgba(0,0,0,0.9)' }}
            title={move.name}
          >
            <MoveIcon kind={move.kind} className="h-[8px] w-[8px] shrink-0" />
            <span className="truncate">{move.name}</span>
          </div>
        )}

        {/* Type and rarity, one line, at hand size. On a creature the stat
            badges flank it and the type is already implied — only creatures
            carry stats — so it is the rarity gem alone. Traps and specials
            print their type beside the gem, at 8px and untracked, in the
            display face on purpose: it is the bundled font, so the width is
            the same on every platform. On the table there is no rarity at all
            (the frame's metal says it); a trap keeps its type, the one thing
            that says it is not a creature. */}
        {board ? (
          !isAction && (
            <div
              className="absolute inset-x-[4px] bottom-[6px] z-10 text-center leading-none whitespace-nowrap font-display text-[9px] font-bold text-plush-300"
              style={zoom < 1 ? { fontSize: legible(9) } : undefined}
            >
              {typeLabel}
            </div>
          )
        ) : (
          <div className={`absolute bottom-[10px] z-10 flex items-center justify-center gap-[5px] leading-none whitespace-nowrap font-display text-[8px] font-bold ${isAction ? 'inset-x-[25px]' : 'inset-x-[4px]'}`}>
            {(!isAction || !teddy.rarity) && <span className="text-plush-300">{typeLabel}</span>}
            {teddy.rarity && <RarityGem rarity={teddy.rarity} />}
          </div>
        )}

        {/* Stats (creatures only): attack bottom-left, HP bottom-right. */}
        {isAction && (
          <>
            {/* title, tone and className stay together on one line:
                Tutorial.test.js reads where each badge sits, and in what
                colour, from here. */}
            <StatBadge board={board} value={teddy.attack} title="Attack" tone={ATTACK_TONE} className="left-[3px]" raisedBy={attackDelta} raisedFrom={raisedNote} fontSize={statSize} data-stat="attack" />
            <StatBadge board={board} value={hp} title="HP" tone={wounded ? WOUNDED_TONE : HP_TONE} className="right-[3px]" fontSize={statSize} data-stat="hp" />
          </>
        )}
      </div>
    </motion.div>
  );
};

export default TeddyCard;
