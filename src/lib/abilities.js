// What each card ability does, in one line of rules text. The single source:
// the battle board's ability callout reads it, and so can any screen that
// explains a card. It used to live inside GameBoard, where nothing else could
// reach it, so the collection had no way to say what Royal or Swarm meant.
//
// Each line states what the engine actually does (src/utils/battleUtils.js),
// not what the keyword suggests: Shield halves a hit rounded down, Fury
// counts hits survived, not hits taken, and stops at +3.
// What the card face calls the keyword. The engine key stays taunt, shield,
// and the rest; the label is the bar's name for it. Rules text is unchanged.
export const ABILITY_LABELS = {
  taunt: 'Catcall',
  piercing: 'Uncut',
  shield: 'Rubber',
  stealth: 'Peep',
  protect: 'Wingman',
  fury: 'Whiskey',
  swarm: 'Pile-on',
  royal: 'Patron',
  rush: 'Quickie',
  hungover: 'Hungover',
  smitten: 'Smitten',
  blackout: 'Blackout',
  pour: 'Pour',
  orders: 'Last Orders',
  cutoff: 'Cutoff',
  tab: 'Tab',
  eggnog: 'Eggnog',
  strip: 'Encore',
  regift: 'Regift',
  mistletoe: 'Mistletoe',
  naughty: 'Naughty or Nice',
  sack: 'The Sack',
};

export const abilityLabel = (ability) => (
  ability && Object.prototype.hasOwnProperty.call(ABILITY_LABELS, ability) ? ABILITY_LABELS[ability] : ''
);

export const ABILITY_RULES = {
  taunt: 'Enemies must attack this card first',
  piercing: 'Cuts through Shield: deals full damage to shielded cards',
  shield: 'Takes half damage (rounded down) unless the attacker has Piercing',
  stealth: "Can't be targeted for one turn after it's played",
  protect: "While it's on the field, its allies can't be targeted",
  fury: 'Gains +1 attack each time it survives a hit, up to +3',
  swarm: 'Costs 1 less energy (min 1) if you already control another creature',
  royal: 'Other creatures you control get +1 attack while this is on the field',
  rush: 'Can swing the turn it arrives, but only at other creatures. The face waits',
  hungover: 'After it attacks, it cannot attack on its next turn',
  smitten: 'Gets +1 attack while you control another creature',
  blackout: 'Picks its own legal target. You do not',
  pour: 'Heals restore 2 extra HP while this bear is on your side',
  orders: 'Gets +2 attack while you are at 5 HP or less',
  cutoff: 'A creature that survives this hit cannot attack on its next turn',
  tab: 'At the end of your turn, you regain 1 HP',
  eggnog: 'On arrival, flips a coin. Naughty sits a random enemy out. Nice gives this card +1 attack',
  strip: 'Ignores Shield, and a Shield that survives the hit comes off',
  regift: 'On arrival, swaps attack with a random enemy creature',
  mistletoe: 'On arrival, kisses the enemy opposite and the two trade seats',
  naughty: 'On arrival, flips a coin: Nice is +2 attack, Naughty deals 2 to the enemy face',
  sack: 'On arrival, flips a coin: Nice heals you 3, Naughty deals 3 to the enemy face',
};

/** The chip on a bear that just sat down. Quickie can already swing. */
export const arrivalChip = (card) => (card?.ability === 'rush' ? 'Quickie' : 'Warming Up');

// The rules text for an ability, or '' for a card with none ('none', or a
// missing field). An own-property lookup, so a name that happens to match an
// Object.prototype member ('constructor') can never come back as a function.
export const abilityRules = (ability) =>
  (ability && Object.prototype.hasOwnProperty.call(ABILITY_RULES, ability) ? ABILITY_RULES[ability] : '');

// What a trap or a special does, in words, from the same fields the engine
// reads (GameBoard's applySpecialEffect, and a trap's `amount || 3` when it
// springs).
const effectLine = (card) => {
  const n = card.amount;
  if (card.type === 'trap') {
    const interest = Math.floor(Number(card.interest) || 0);
    const bite = interest ? `, and the attacker loses ${interest} attack` : '';
    return `Springs when an enemy attacks with no creature to hit: ${n || 3} damage to the attacker's side${bite}`;
  }
  switch (card.effect) {
    case 'heal': return `Heals you for up to ${n} HP`;
    case 'draw': return `Draw ${n} ${n === 1 ? 'card' : 'cards'}`;
    case 'buff': return `Every creature you have on the table gets +${n} attack`;
    case 'topUp': return `Restores ${n} HP to you and to each wounded creature of yours`;
    case 'lastOrders': return `At 5 HP or less, heals ${n} and gives your creatures +1 attack. Otherwise heals ${Math.ceil(n / 2)}`;
    case 'cutOff': return `The opponent's next turn has ${n} less energy`;
    case 'onTab': return `Draw ${n} cards. You lose ${n} HP at the start of your next turn`;
    default: return '';
  }
};

/**
 * A card in words, for a screen reader: what the card face shows in badges
 * and icons. Where a card is a control (a hand card, an attacker, a target)
 * its accessible name is only the action ("Play Bar-Fight Barry"), and a
 * button's children are presentational, so without this the cost, the stats,
 * the ability and the card's state never reached assistive tech at all.
 *
 *   describeCard(barry, { cost: 1 })
 *   // 'Costs 1 energy. 2 attack, 1 of 1 HP.'
 *
 * `cost` is the cost the player would pay now (Swarm's discount included);
 * leave it out for a card on the table, where it has been paid. `attack` is
 * the attack the card hits for now (a Royal ally's +1 included). `move` is the
 * bear's own move in words (describeMove in moveWords.js), which the caller
 * brings: TeddyCard reads this file on the menu, and the book of moves is not
 * the menu's to carry.
 */
export const describeCard = (card, { cost, attack, aura, move } = {}) => {
  const parts = [];
  if (cost !== undefined && cost !== null) parts.push(`Costs ${cost} energy.`);
  if (card.type === 'action') {
    const atk = attack ?? card.attack;
    const bonus = atk - card.attack;
    const from = aura || 'a Royal ally';
    const hp = card.currentHp ?? card.defense;
    parts.push(`${atk} attack${bonus > 0 ? ` (+${bonus} from ${from})` : ''}, ${hp} of ${card.defense} HP.`);
  } else {
    const line = effectLine(card);
    if (line) parts.push(`${line}.`);
  }
  const rules = abilityRules(card.ability);
  const label = abilityLabel(card.ability);
  if (rules && label) parts.push(`${label}: ${rules}.`);
  if (move) parts.push(move);
  if (card.kissed) parts.push('Kissed.');
  else if (card.hungover) parts.push('Hungover.');
  else if (card.hasAttacked) parts.push('Exhausted.');
  else if (card.summoningSick && card.ability === 'rush') parts.push('Other bears only, this turn.');
  else if (card.summoningSick) parts.push('Warming Up.');
  if (card.stealthActive) parts.push('Stealthed.');
  return parts.join(' ');
};
