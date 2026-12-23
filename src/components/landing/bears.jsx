// The bears on the front page, drawn in the page. The card pictures are the
// adult set and never load before the door, so these are poster versions of
// four regulars with their clothes on. Grown bears, all of them: heavy lids,
// stubble, bags under the eyes, and not one of them has slept.
//
// Everything here is decoration. The scene and the steps say what is going on
// in words, so every drawing is aria-hidden.
import { RARITY_METAL } from '@/lib/rarity';

const LOOKS = {
  chuck: { fur: ['#d9a86c', '#a87540', '#5e3b1d'], muzzle: '#ecca99', iris: '#7a4a16', lid: 0.34 },
  hank: { fur: ['#9aa39a', '#67706b', '#343b38'], muzzle: '#c3c9bd', iris: '#3f6b4a', lid: 0.2 },
  walt: { fur: ['#c08a55', '#8b5a30', '#472a14'], muzzle: '#dcb98a', iris: '#5b3a12', lid: 0.42 },
  lana: { fur: ['#a5697a', '#6f3c50', '#371a28'], muzzle: '#dfb0ac', iris: '#6b3fa0', lid: 0.36 },
};

// One set of gradients for every drawing on the page. Rendered once, by
// whatever draws the first bear (a zero-size svg, never display:none, which
// would take the paint servers away with it).
export const BearInk = () => (
  <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
    <defs>
      {Object.entries(LOOKS).map(([who, { fur }]) => (
        <radialGradient key={who} id={`lf-fur-${who}`} cx="0.36" cy="0.22" r="0.95">
          <stop offset="0" stopColor={fur[0]} />
          <stop offset="0.55" stopColor={fur[1]} />
          <stop offset="1" stopColor={fur[2]} />
        </radialGradient>
      ))}
      <linearGradient id="lf-plate" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#0b0907" stopOpacity="0" />
        <stop offset="0.35" stopColor="#0b0907" stopOpacity="0.86" />
        <stop offset="1" stopColor="#0b0907" stopOpacity="0.96" />
      </linearGradient>
      <linearGradient id="lf-attack" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#dc2626" /><stop offset="1" stopColor="#7f1d1d" />
      </linearGradient>
      <linearGradient id="lf-health" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#0369a1" /><stop offset="1" stopColor="#0c4a6e" />
      </linearGradient>
      <radialGradient id="lf-coin" cx="0.5" cy="0.3" r="0.75">
        <stop offset="0" stopColor="#fffbeb" /><stop offset="0.55" stopColor="#fbbf24" /><stop offset="1" stopColor="#b45309" />
      </radialGradient>
      <radialGradient id="lf-room-green" cx="0.3" cy="0.1" r="1.1">
        <stop offset="0" stopColor="#3f7d5a" /><stop offset="0.6" stopColor="#173d2c" /><stop offset="1" stopColor="#0a1c14" />
      </radialGradient>
      <radialGradient id="lf-room-amber" cx="0.3" cy="0.1" r="1.1">
        <stop offset="0" stopColor="#a8661f" /><stop offset="0.6" stopColor="#4d2a10" /><stop offset="1" stopColor="#1c0f07" />
      </radialGradient>
      <radialGradient id="lf-room-violet" cx="0.3" cy="0.1" r="1.1">
        <stop offset="0" stopColor="#b04a9d" /><stop offset="0.6" stopColor="#47195a" /><stop offset="1" stopColor="#1a0a24" />
      </radialGradient>
      <radialGradient id="lf-room-red" cx="0.3" cy="0.1" r="1.1">
        <stop offset="0" stopColor="#a2442c" /><stop offset="0.6" stopColor="#4a1713" /><stop offset="1" stopColor="#1b0807" />
      </radialGradient>
    </defs>
  </svg>
);

const Eye = ({ x, y, look, side, shut }) => {
  if (shut) {
    return (
      <g fill="none" stroke="#1d120b" strokeLinecap="round" strokeWidth="2.2">
        <path d={`M${x - 5} ${y - 3} L${x + 5} ${y + 4} M${x + 5} ${y - 3} L${x - 5} ${y + 4}`} />
      </g>
    );
  }
  const drop = y - 5 + 10 * look.lid;
  return (
    <g>
      <ellipse cx={x} cy={y} rx="7.4" ry="5.8" fill="#1d120b" />
      <ellipse cx={x} cy={y + 0.3} rx="6.3" ry="4.6" fill="#f3e6d0" />
      <circle cx={x + side * 0.9} cy={y + 0.8} r="3.5" fill={look.iris} />
      <circle cx={x + side * 0.9} cy={y + 0.8} r="1.8" fill="#120b06" />
      <circle cx={x + side * 0.9 - 1.2} cy={y - 0.2} r="0.9" fill="#fff" />
      <path
        d={`M${x - 8} ${drop + 1} C${x - 7} ${y - 9} ${x + 7} ${y - 9} ${x + 8} ${drop + 1} C${x + 4} ${drop - 0.6} ${x - 4} ${drop - 0.6} ${x - 8} ${drop + 1}Z`}
        fill={look.fur[1]}
      />
      <path d={`M${x - 8} ${drop + 1} C${x - 4} ${drop - 0.6} ${x + 4} ${drop - 0.6} ${x + 8} ${drop + 1}`} fill="none" stroke="#1d120b" strokeWidth="1.5" strokeLinecap="round" />
      <path d={`M${x - 5.5} ${y + 7.6} C${x - 2} ${y + 9.6} ${x + 3} ${y + 9.4} ${x + 6} ${y + 7}`} fill="none" stroke={look.fur[2]} strokeWidth="1.1" strokeLinecap="round" opacity="0.75" />
    </g>
  );
};

const Stubble = () => (
  <g fill="#1d120b" opacity="0.42">
    {[[35, 66], [38, 70], [42, 73], [46.5, 75], [51, 75.4], [55.5, 74.6], [60, 72], [63.6, 68.6], [65.4, 64.6], [40, 66.5], [45, 71], [50, 72], [55, 70.8], [60, 67.6], [34, 61.6]].map(([x, y]) => (
      <circle key={`${x}-${y}`} cx={x} cy={y} r="0.75" />
    ))}
  </g>
);

const CLOTHES = {
  chuck: (
    <g>
      <path d="M-2 106 C2 86 18 78 34 75 L66 75 C82 78 98 86 102 106Z" fill="#1f6b62" />
      <path d="M36 75 L50 104 L64 75 C58 80 42 80 36 75Z" fill="#a87540" />
      <path d="M45 84 l2 6 M50 86 v7 M55 84 l-2 6" stroke="#5e3b1d" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M34 75 L28 82 L43 97 L48 88Z M66 75 L72 82 L57 97 L52 88Z" fill="#2c8a7e" />
      <path d="M72 78 L90 82 L88 106 L66 106Z" fill="#e8dcc3" />
      <path d="M76 82 L73 106 M83 84 L81 106" stroke="#b5533a" strokeWidth="1.6" />
      <path d="M50 81 C42 75 35 77 36 82 C37 88 44 87 50 82 C56 87 63 88 64 82 C65 77 58 75 50 81Z M49 82 L44 95 L49 92 Z M51 82 L57 95 L52 92Z" fill="#17110d" />
    </g>
  ),
  hank: (
    <g>
      <path d="M-2 106 C2 86 18 79 36 76 L64 76 C82 79 98 86 102 106Z" fill="#67706b" />
      <path d="M22 80 L36 76 C40 90 60 90 64 76 L78 80 L82 106 L18 106Z" fill="#d9d2bf" />
      <path d="M58 92 c5 -2 10 2 8 7 c-2 4 -9 4 -10 -1 c-1 -3 0 -5 2 -6Z" fill="#b08a3c" opacity="0.6" />
      <path d="M44 80 l2 5 M50 81 v6 M56 80 l-2 5" stroke="#343b38" strokeWidth="1.1" strokeLinecap="round" />
    </g>
  ),
  walt: (
    <g>
      <path d="M-2 106 C2 86 18 79 36 76 L64 76 C82 79 98 86 102 106Z" fill="#e4dac6" />
      <path d="M18 82 L26 106 M82 82 L74 106" stroke="#3b2a1d" strokeWidth="6" />
      <path d="M36 75 L30 84 L44 96 L50 84 L56 96 L70 84 L64 75 L50 83Z" fill="#f7f0e0" stroke="#b9ab8f" strokeWidth="0.8" />
      <path d="M46 86 L55 87 L58 106 L44 106Z" fill="#8f2b22" />
      <path d="M45.4 92 l11 4 M44.6 99 l12.6 4.6" stroke="#e0b04a" strokeWidth="1.6" />
    </g>
  ),
  lana: (
    <g>
      <path d="M-2 106 C2 88 18 80 36 77 L64 77 C82 80 98 88 102 106Z" fill="#2a1030" />
      {[[4, 100, 11], [15, 92, 11.5], [27, 86, 11], [38, 84, 9.5], [50, 86, 9], [62, 84, 9.5], [73, 86, 11], [85, 92, 11.5], [96, 100, 11]].map(([x, y, r], i) => (
        <circle key={x} cx={x} cy={y} r={r} fill={i % 2 ? '#e2337f' : '#c01f69'} />
      ))}
      {[[9, 95], [21, 88], [33, 83], [45, 83], [56, 83], [68, 83], [79, 88], [91, 95]].map(([x, y]) => (
        <path key={x} d={`M${x - 3} ${y + 3} q3 -7 6 0`} fill="none" stroke="#ff8dbf" strokeWidth="1.2" strokeLinecap="round" />
      ))}
    </g>
  ),
};

// Behind the head: Lana's hair has to be under the ears.
const BEHIND = {
  lana: (
    <g>
      <path d="M50 0 C82 -2 98 20 94 40 C101 52 91 58 96 68 C100 78 90 84 82 80 L66 58 L34 58 L18 80 C10 84 0 78 4 68 C9 58 -1 52 6 40 C2 20 18 -2 50 0Z" fill="#d9a441" />
      <path d="M8 44 C3 54 11 58 7 70 M15 50 C11 60 17 64 13 76 M92 44 C97 54 89 58 93 70 M85 50 C89 60 83 64 87 76" fill="none" stroke="#a87522" strokeWidth="1.5" strokeLinecap="round" />
    </g>
  ),
};

const FACES = {
  chuck: (
    <g>
      <path d="M58 16.4 C57 21 58.6 25 57.4 29" fill="none" stroke="#4a2d14" strokeWidth="0.9" />
      <path d="M55.6 18.6 l4.4 1.2 M55.6 22.4 l4.6 0.6 M56 26.4 l4.2 -0.2" stroke="#f3e2c4" strokeWidth="1" strokeLinecap="round" />
      <path d="M27 35 C31 31 39 31 44 35" fill="none" stroke="#4a2d14" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M57 31 C62 25.6 70 26 74 31" fill="none" stroke="#4a2d14" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M38 64 C44 70.5 56 70 64 60" fill="none" stroke="#1d120b" strokeWidth="2" strokeLinecap="round" />
      <path d="M54 67.2 L59 64.6 L58.6 69.4 L55 70.4Z" fill="#fbbf24" stroke="#7c2d12" strokeWidth="0.6" />
    </g>
  ),
  hank: (
    <g>
      <path d="M27 20 C28 6 72 4 75 19 C76 27 64 27 50 27 C36 27 26 28 27 20Z" fill="#7fb7d6" />
      <path d="M33 18 C36 11 48 9 56 10" fill="none" stroke="#e2f3fc" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M44 7 h13 v-5 h-13Z" fill="#e8e2d2" stroke="#8a8372" strokeWidth="0.8" />
      <g transform="rotate(5 50 44)">
        <path d="M22 37 H47 C48 48 44 53 35 53 C26 53 22 48 22 37Z M53 37 H78 C78 48 74 53 65 53 C56 53 52 48 53 37Z" fill="#14100d" />
        <path d="M18 38 H82" stroke="#14100d" strokeWidth="3" strokeLinecap="round" />
        <path d="M27 41 L34 41 L29 49Z M58 41 L65 41 L60 49Z" fill="#fff" opacity="0.26" />
      </g>
      <path d="M39 66 C42 62.6 45 68.6 49 65.4 C53 62 56 68.4 62 63.6" fill="none" stroke="#1d120b" strokeWidth="2" strokeLinecap="round" />
    </g>
  ),
  walt: (
    <g>
      <path d="M20 29 C20 11 38 6 55 7 C73 8 82 17 82 29 C68 23 36 23 20 29Z" fill="#5a5247" />
      <path d="M17 31 C30 21 70 20 86 30 C78 33 66 29 50 29 C36 29 26 32 17 31Z" fill="#3c362f" />
      <path d="M34 12 L30 24 M48 8 L46 22 M62 8.6 L63 22 M73 13 L77 25" stroke="#7c7264" strokeWidth="1.2" opacity="0.8" />
      <path d="M27 34 L45 39.4 M73 34 L55 39.4" stroke="#472a14" strokeWidth="3.8" strokeLinecap="round" />
      <path d="M50 58.6 C45 56 37 58.4 31 66 C37 67.4 45 67.6 50 63 C55 67.6 63 67.4 69 66 C63 58.4 55 56 50 58.6Z" fill="#d8d2c6" stroke="#8f887a" strokeWidth="0.8" />
      <path d="M44 71.6 C47 69.4 53 69.4 56 71.6" fill="none" stroke="#1d120b" strokeWidth="2" strokeLinecap="round" />
    </g>
  ),
  lana: (
    <g>
      <path d="M62 6 C40 -2 14 8 12 38 C11 48 15 54 13 62 C22 54 20 44 27 36 C34 28 48 27 60 14 C66 25 78 28 81 38 C84 47 81 54 87 62 C86 54 90 48 88 38 C86 16 76 6 62 6Z" fill="#efc65f" />
      <path d="M58 11 C40 8 22 18 18 40 M59 13 C46 18 28 22 21 42 M63 11 C75 14 83 24 84 42" fill="none" stroke="#fbe7a4" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M60 14 C48 24 34 26 27 36" fill="none" stroke="#b27c25" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M27 38 C32 33.4 39 33.6 44 37 M56 37 C61 33.6 68 33.4 73 38" fill="none" stroke="#371a28" strokeWidth="2" strokeLinecap="round" />
      <path d="M28.6 43 l-5 -3.4 M29.4 41 l-3.6 -4.6 M71.4 43 l5 -3.4 M70.6 41 l3.6 -4.6" stroke="#120b06" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M40 65.4 C44 61.6 48 63.4 50 64.6 C52 63.4 56 61.6 60.6 64 C57 71.4 45 71.6 40 65.4Z" fill="#d11c3f" />
      <path d="M40 65.4 C46 66.6 54 66.6 60.6 64" fill="none" stroke="#6d0a1f" strokeWidth="1.1" />
      <circle cx="66" cy="59.6" r="1.3" fill="#1d120b" />
      <circle cx="17" cy="66" r="5.4" fill="none" stroke="#fff3c4" strokeWidth="2" />
      <circle cx="83" cy="66" r="5.4" fill="none" stroke="#fff3c4" strokeWidth="2" />
    </g>
  ),
};

/** The bear itself, in a 100 by 106 box. `down` is what losing looks like. */
const BearShape = ({ who, down = false }) => {
  const look = LOOKS[who];
  const fur = `url(#lf-fur-${who})`;
  return (
    <g>
      {BEHIND[who]}
      {CLOTHES[who]}
      <circle cx="23" cy="25" r="13" fill={fur} />
      <circle cx="77" cy="25" r="13" fill={fur} />
      <circle cx="23" cy="26" r="7.2" fill={look.fur[2]} />
      <circle cx="77" cy="26" r="7.2" fill={look.fur[2]} />
      <path d="M50 15 C73 15 86 30 86 49 C86 68 70 80 50 80 C30 80 14 68 14 49 C14 30 27 15 50 15Z" fill={fur} />
      <path d="M14.4 47 L10 55 L15.6 54.4 L11.6 62 L18 60.6 L15 68.6 L22 66 L21 73.6 L29 70Z M85.6 47 L90 55 L84.4 54.4 L88.4 62 L82 60.6 L85 68.6 L78 66 L79 73.6 L71 70Z" fill={look.fur[1]} />
      <ellipse cx="50" cy="61" rx="19" ry="14" fill={look.muzzle} />
      {who !== 'lana' && <Stubble />}
      <path d="M41.4 51.4 C41.4 47 58.6 47 58.6 51.4 C58.6 56 53.4 58.6 50 58.6 C46.6 58.6 41.4 56 41.4 51.4Z" fill="#1d120b" />
      <ellipse cx="47" cy="50.4" rx="3.4" ry="1.3" fill="#fff" opacity="0.4" />
      <path d="M50 58 V62.4" stroke="#1d120b" strokeWidth="1.4" />
      {who !== 'hank' && <Eye x={35.6} y={43.6} look={look} side={1} shut={down} />}
      {who !== 'hank' && <Eye x={64.4} y={43.6} look={look} side={1} shut={down} />}
      {FACES[who]}
      {down && (
        <g>
          <path d="M62 14 L84 24 L81 31 L59 21Z" fill="#f1e3c9" stroke="#b39b75" strokeWidth="0.8" />
          <path d="M69 18.4 l4 1.9 l-1.6 3.6 l-4 -1.9Z" fill="#d9c39c" />
        </g>
      )}
    </g>
  );
};

/** A bear's head and shoulders in a round brass frame: Chuck on his rail. */
export const BearPortrait = ({ who, down = false, className = '' }) => (
  <span aria-hidden="true" className={`block rounded-full p-[4%] shadow-[0_4px_14px_rgba(0,0,0,0.6)] ${className}`} style={{ background: RARITY_METAL.legendary }}>
    <svg viewBox="0 0 100 100" className="block h-full w-full rounded-full" focusable="false">
      <rect width="100" height="100" fill="url(#lf-room-red)" />
      <g transform="translate(5 8) scale(0.9)"><BearShape who={who} down={down} /></g>
    </svg>
  </span>
);

const ROOMS = { hank: 'green', walt: 'amber', lana: 'violet', chuck: 'red' };

/**
 * A card with a drawn bear on it: the real frame metal, the real numbers
 * (copy.js, held to the card list by its test) and nobody's photograph.
 * `className` has to position it (relative or absolute): the face hangs on it.
 */
export const DrawnCard = ({ bear, showCost = false, className = '' }) => (
  <span aria-hidden="true" className={`block aspect-[3/4] rounded-[9%/7%] shadow-[0_10px_20px_-6px_rgba(0,0,0,0.75)] ${className}`} style={{ background: RARITY_METAL[bear.rarity] }}>
    <svg viewBox="0 0 120 160" className="absolute inset-x-[3.4%] inset-y-[2.6%] h-[94.8%] w-[93.2%] rounded-[7%/5.4%] font-display" focusable="false">
      <rect width="120" height="160" fill={`url(#lf-room-${ROOMS[bear.who]})`} />
      <g transform="translate(-2 14) scale(1.24)"><BearShape who={bear.who} /></g>
      <rect y="96" width="120" height="64" fill="url(#lf-plate)" />
      <text x="60" y="126" textAnchor="middle" fontSize={bear.name.length > 15 ? 11.8 : 13} fontWeight="700" fill="#f7f1e8">{bear.name}</text>
      <rect x="6" y="133" width="34" height="22" rx="8" fill="url(#lf-attack)" stroke="#fecaca" strokeOpacity="0.4" />
      <text x="23" y="150" textAnchor="middle" fontSize="18" fontWeight="800" fill="#fff">{bear.attack}</text>
      <rect x="80" y="133" width="34" height="22" rx="8" fill="url(#lf-health)" stroke="#bae6fd" strokeOpacity="0.4" />
      <text x="97" y="150" textAnchor="middle" fontSize="18" fontWeight="800" fill="#fff">{bear.health}</text>
      {showCost && (
        <g>
          <circle cx="19" cy="19" r="14" fill="url(#lf-coin)" stroke="#100e0c" strokeOpacity="0.8" />
          <text x="19" y="25.6" textAnchor="middle" fontSize="19" fontWeight="800" fill="#100e0c">{bear.cost}</text>
        </g>
      )}
    </svg>
  </span>
);

/** A card face down: the game's own back, without the module that draws it.
 *  Positioned by its `className`, like the card. */
export const DrawnBack = ({ className = '' }) => (
  <span aria-hidden="true" className={`card-back block aspect-[3/4] overflow-hidden rounded-[9%/7%] border shadow-[0_8px_16px_-6px_rgba(0,0,0,0.75)] ${className}`}>
    <span className="card-back-glow absolute inset-0 opacity-25" />
    <span className="absolute inset-[7%] rounded-[8%/6%] border border-dashed border-brass-300/40" />
    <svg viewBox="0 0 120 160" className="absolute inset-0 h-full w-full" focusable="false">
      <g fill="#fbbf24">
        <circle cx="42" cy="58" r="11" /><circle cx="78" cy="58" r="11" />
        <circle cx="60" cy="80" r="27" />
      </g>
      <ellipse cx="60" cy="88" rx="12" ry="9" fill="#261c16" />
      <path d="M46 73 h9 M65 73 h9" stroke="#261c16" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M38 118 h44" stroke="#fbbf24" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M46 125 h28" stroke="#fbbf24" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  </span>
);
