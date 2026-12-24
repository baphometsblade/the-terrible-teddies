// Chuck's bar service. Pure, so the board, the headless sim and the tests
// share one resolution of his drinks. A card the engine does not know
// returns null and the older heal / draw / buff path is left alone. That path
// is the player's own, on the board; Chuck, who holds no hand, settles the
// same three cards in playPlainSpecial below.
//
// Last call is the same 5 HP the board already uses (LAST_CALL_HP).

export const LAST_ORDERS_HP = 5;
export const POUR_EXTRA = 2;
export const TAB_TIP = 1;
export const ORDERS_BONUS = 2;

const amountOf = (card) => Math.max(0, Math.floor(Number(card?.amount) || 0));

export const pourExtra = (field) => (
  (field || []).some((card) => card?.type === 'action' && card.ability === 'pour') ? POUR_EXTRA : 0
);

export const ordersBonus = (card, health, lastCall = LAST_ORDERS_HP) => (
  card?.ability === 'orders' && Number.isFinite(Number(health)) && Number(health) <= lastCall
    ? ORDERS_BONUS
    : 0
);

/** A survivor of Cutoff sits the next attack out. Anyone else is unchanged. */
export const applyCutoff = (attacker, survivor) => {
  if (!survivor || attacker?.ability !== 'cutoff') return survivor;
  return { ...survivor, hungover: true };
};

export const tabTip = (field) => (
  (field || []).some((card) => card?.type === 'action' && card.ability === 'tab') ? TAB_TIP : 0
);

const landHeal = (health, amount, maxHealth) => {
  const before = Math.max(0, Number(health) || 0);
  const cap = Math.max(0, Number(maxHealth) || 0);
  const next = Math.min(cap, before + Math.max(0, amount));
  return { health: next, healed: next - before };
};

const topCreatures = (field, amount) => {
  let topped = 0;
  const next = (field || []).map((card) => {
    if (card?.type !== 'action') return card;
    const hp = card.currentHp ?? card.defense ?? 0;
    const room = Math.max(0, (card.defense ?? 0) - hp);
    const gain = Math.min(amount, room);
    if (!gain) return card;
    topped += gain;
    return { ...card, currentHp: hp + gain };
  });
  return { field: next, topped };
};

/**
 * What one Chuck special does. `handRoom` is the space left after the card
 * being played leaves the hand. Returns null for any other card.
 */
export const playBarSpecial = (card, state = {}) => {
  if (!card || card.type !== 'special') return null;
  const amount = amountOf(card);
  const health = Math.max(0, Number(state.health) || 0);
  const maxHealth = Math.max(1, Number(state.maxHealth) || 30);
  const field = state.field || [];
  const pour = pourExtra(field);

  switch (card.effect) {
    case 'topUp': {
      const face = landHeal(health, amount + pour, maxHealth);
      const poured = topCreatures(field, amount);
      return {
        effect: 'topUp',
        ...face,
        field: poured.field,
        topped: poured.topped,
        log: face.healed || poured.topped
          ? `${card.name} tops the table. +${face.healed} for you, ${poured.topped} across the glasses.`
          : `${card.name} did nothing. Everyone was already full.`,
      };
    }
    case 'lastOrders': {
      const desperate = health <= LAST_ORDERS_HP;
      const asked = (desperate ? amount : Math.ceil(amount / 2)) + pour;
      const face = landHeal(health, asked, maxHealth);
      const buffed = desperate
        ? field.map((c) => (c?.type === 'action' ? { ...c, attack: (c.attack || 0) + 1 } : c))
        : field;
      const did = face.healed > 0 || desperate;
      return {
        effect: 'lastOrders',
        desperate,
        ...face,
        field: buffed,
        buff: desperate ? 1 : 0,
        log: did
          ? (desperate
            ? `${card.name}. Last call, so the round is real. +${face.healed} HP, and the table hits harder.`
            : `${card.name}. Not last call yet. +${face.healed} HP, and he waters it.`)
          : `${card.name} did nothing. You were already full, and the lights were not up.`,
      };
    }
    case 'cutOff':
      return {
        effect: 'cutOff',
        energyCut: amount,
        log: `${card.name}. Their next round is short ${amount}. He took the bottle.`,
      };
    case 'onTab': {
      const room = Math.max(0, Math.floor(Number(state.handRoom) || 0));
      const rawSize = state.deckSize ?? (state.deck || []).length;
      const deckSize = Math.max(0, Math.floor(Number(rawSize) || 0));
      const drawn = Math.min(amount, deckSize, room);
      return {
        effect: 'onTab',
        drawn,
        due: amount,
        log: `${card.name}. Drew ${drawn}. The bill is ${amount}, due next round.`,
      };
    }
    default:
      return null;
  }
};

/** Apply `playBarSpecial` to a side that has a hand and a deck. */
export const commitBarSpecial = (side, card) => {
  const bar = playBarSpecial(card, side);
  if (!bar) return null;
  const deck = side.deck || [];
  const drawnCards = deck.slice(0, bar.drawn || 0);
  return {
    ...bar,
    health: bar.health ?? side.health,
    field: bar.field || side.field,
    hand: [...(side.hand || []), ...drawnCards],
    deck: deck.slice(drawnCards.length),
    drawn: drawnCards.length,
    energyCut: bar.energyCut || 0,
    due: bar.due || 0,
    topped: bar.topped || 0,
    buff: bar.buff || 0,
    healed: bar.healed || 0,
  };
};

/**
 * The plain specials (heal, buff, draw) and On the Tab, for a side that plays
 * straight off its deck and holds no hand: Chuck. The player's own heal, buff
 * and draw stay on the board's older path, which floats the numbers off the
 * face and toasts a wasted play. Chuck had no path at all, so a plain special
 * in his crew (the nightly Door Staff, the Disgraced, the Closing Shift, any
 * ghost deck) was laid on his table as a creature with no health: his heal
 * never healed, his buff never buffed, and the card sat in one of his three
 * seats, a legal target, with its rules text on it.
 *
 * A heal and a buff land as the PvP engine lands them (a Pour on the side tops
 * the heal; a buff is for creatures, never a trap). A draw has nowhere to
 * land, so it is spent. So is On the Tab: the bill is the price of the cards,
 * and none were dealt, so none is run up. (The player's own tab comes due
 * whether or not the draw found a card, because a hand can be full or a deck
 * dry. Nothing is ever dealt to a side with no hand.)
 *
 * Same result shape as commitBarSpecial, so the board settles either one with
 * the same lines. Returns null for any other card, the bar's own included.
 */
export const playPlainSpecial = (side, card) => {
  if (!card || card.type !== 'special') return null;
  const amount = amountOf(card);
  const field = side.field || [];
  const settled = (over) => ({
    health: side.health,
    field,
    hand: side.hand || [],
    deck: side.deck || [],
    drawn: 0,
    healed: 0,
    topped: 0,
    buff: 0,
    energyCut: 0,
    due: 0,
    ...over,
  });

  switch (card.effect) {
    case 'heal': {
      const health = Math.max(0, Number(side.health) || 0);
      const maxHealth = Math.max(1, Number(side.maxHealth) || 30);
      const healed = Math.min(Math.max(0, maxHealth - health), amount + pourExtra(field));
      return settled({
        effect: 'heal',
        health: health + healed,
        healed,
        log: healed
          ? `${card.name} puts ${healed} back.`
          : `${card.name} did nothing. Already full.`,
      });
    }
    case 'buff': {
      let pumped = 0;
      const next = field.map((on) => {
        if (on?.type !== 'action') return on;
        pumped += 1;
        return { ...on, attack: (on.attack || 0) + amount };
      });
      return settled({
        effect: 'buff',
        field: next,
        buff: pumped ? amount : 0,
        log: pumped
          ? `${card.name} pumps the table by ${amount}.`
          : `${card.name} did nothing. Nobody on the table to pump.`,
      });
    }
    case 'draw':
      return settled({
        effect: 'draw',
        log: `${card.name} draws nothing. He plays off the top of the deck.`,
      });
    case 'onTab':
      return settled({
        effect: 'onTab',
        log: `${card.name}. He plays off the top of the deck, so no cards and no bill.`,
      });
    default:
      return null;
  }
};

export const energyAfterCut = (energy, cut) => Math.max(0, (Number(energy) || 0) - Math.max(0, Number(cut) || 0));

export const payTab = (health, due) => {
  const bill = Math.max(0, Math.floor(Number(due) || 0));
  const before = Math.max(0, Number(health) || 0);
  const paid = Math.min(before, bill);
  return { health: before - paid, paid };
};

/**
 * The line a player reads. Pub Brawl hashes `bar.log` as the engine wrote it,
 * so the stored sentence stays the one older replays already recorded.
 * "for you" is only true of the seat that poured; Chuck's pour used the same
 * sentence. The spoken line names the HP and leaves the seat unsaid.
 */
export const spokenBarLog = (line) => String(line || '')
  .replace(/\+(\d+) for you,/g, '+$1 HP,')
  .replace('You were already full, and the lights were not up.', 'Already full, and the lights were not up.');

/**
 * Floating numbers for glasses a bar special topped or pumped.
 * The face heal is floated by the board itself; this is only the table.
 */
export const barFieldFx = (before, after) => {
  const prev = new Map((before || []).map((card) => [card?.instanceId, card]));
  const fx = [];
  for (const card of after || []) {
    const was = prev.get(card?.instanceId);
    if (!was || card?.type !== 'action') continue;
    const hpGain = (card.currentHp ?? card.defense ?? 0) - (was.currentHp ?? was.defense ?? 0);
    if (hpGain > 0) fx.push({ card: card.instanceId, tone: 'heal', text: `+${hpGain}` });
    const atkGain = (card.attack || 0) - (was.attack || 0);
    if (atkGain > 0) fx.push({ card: card.instanceId, tone: 'buff', text: `+${atkGain}` });
  }
  return fx;
};

/** The swinging bear loses attack when the trap collects interest. */
export const applyInterest = (attacker, trap) => {
  const n = Math.floor(Number(trap?.interest) || 0);
  if (!n || attacker?.type !== 'action') return attacker;
  return { ...attacker, attack: Math.max(0, (attacker.attack || 0) - n) };
};
