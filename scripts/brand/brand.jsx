// What the brand image scripts photograph (see brand.html). `?kind=` picks
// the image: the link preview (og), or an app icon at one of its framings.
// Everything here is the game's own: index.css's materials, the Baloo 2
// wordmark, shipped card art with the name plate left off (a preview is
// seen before the age door), and the brass medallion the loader shares.
import { createRoot } from 'react-dom/client';
import '@fontsource/baloo-2/latin-600.css';
import '@fontsource/baloo-2/latin-800.css';
import '@/index.css';
import { RARITY_METAL } from '@/lib/rarity';

document.documentElement.dataset.motion = 'off';

const params = new URLSearchParams(window.location.search);
const kind = params.get('kind') || 'og';
const size = Number(params.get('size') || 1024);

// Art only, never the card face: a shared link and an install screenshot
// are seen before the age door, and the face prints the name and the joke.
// Bouncer Bruno (the door), Mama Mauls and the gold bear are clothed pictures.
const PREVIEW_ART = [66, 56, 20];
const FAN = [
  { rotate: -10, x: -132, y: 16, z: 1 },
  { rotate: 0, x: 0, y: -8, z: 3 },
  { rotate: 10, x: 132, y: 16, z: 2 },
];

// The brand mark: a brass ring (the legendary metal) round a night disc with
// the bear on it, lamplight behind. `d` is its diameter; `ring` the ring's
// share of it, thicker at favicon sizes where a hairline would vanish.
const Mark = ({ d, ring = 0.045, bear = 0.56, glow = true }) => (
  <div className="relative grid place-items-center" style={{ width: d, height: d }}>
    {glow && (
      <div
        className="absolute rounded-full"
        style={{ inset: -d * 0.32, background: 'radial-gradient(closest-side, rgba(251,191,36,0.24), transparent)' }}
      />
    )}
    <div
      className="relative h-full w-full rounded-full"
      style={{ padding: d * ring, background: RARITY_METAL.legendary, boxShadow: `0 ${d * 0.06}px ${d * 0.14}px -${d * 0.05}px rgba(0,0,0,0.9)` }}
    >
      <div
        className="grid h-full w-full place-items-center rounded-full bg-night-900"
        style={{ fontSize: d * bear, lineHeight: 1, fontFamily: '"Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif' }}
      >
        🧸
      </div>
    </div>
  </div>
);

// Each icon's framing. Maskable: the launcher crops to its own shape, and
// only the centre circle of 80% is sure to survive, so the mark sits well
// inside it on a full-bleed backdrop. Any: a rounded tile, shown as drawn.
// Apple: full bleed and opaque (iOS rounds it, and fills transparency with
// black). Favicon: the mark alone, as large as the square allows.
const ICONS = {
  maskable: { tile: 'square', mark: 0.7 },
  any: { tile: 'rounded', mark: 0.78 },
  apple: { tile: 'square', mark: 0.74 },
  favicon: { tile: 'none', mark: 0.98, ring: 0.08, bear: 0.6, glow: false },
};

const Icon = ({ spec }) => (
  <div
    id="stage"
    className={`relative grid place-items-center overflow-hidden ${spec.tile === 'none' ? '' : 'bar-backdrop'}`}
    style={{ width: size, height: size, borderRadius: spec.tile === 'rounded' ? size * 0.22 : 0 }}
  >
    <Mark d={size * spec.mark} ring={spec.ring} bear={spec.bear} glow={spec.glow !== false} />
  </div>
);

// A portrait crop of shipped card art. object-position keeps the face, and
// there is no name plate: the joke on the card is not for a link preview.
const ArtStill = ({ id, frame, w, h }) => (
  <img
    src={`/cards/${id}.webp`}
    alt=""
    width={w}
    height={h}
    decoding="sync"
    style={{
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: w,
      height: h,
      objectFit: 'cover',
      objectPosition: 'center 22%',
      borderRadius: 18,
      border: '3px solid rgba(253, 230, 138, 0.9)',
      boxShadow: '0 22px 36px rgba(0, 0, 0, 0.55)',
      transform: `translate(-50%, -50%) translate(${frame.x}px, ${frame.y}px) rotate(${frame.rotate}deg)`,
      zIndex: frame.z,
    }}
  />
);

const Wordmark = ({ title, line, caps }) => (
  <div className="flex flex-col items-start">
    <Mark d={88} />
    <h1
      className="mt-6 font-display font-extrabold leading-none tracking-tight text-brass-gradient"
      style={{ fontSize: title, whiteSpace: 'nowrap' }}
    >
      Terrible Teddies
    </h1>
    <p className="mt-4 font-display font-semibold leading-snug text-plush-200" style={{ fontSize: line }}>
      Stuffed animals. Unstuffed grudges.
    </p>
    <p className="label-caps mt-5 text-plush-300" style={{ fontSize: caps }}>18+ · Bad bears · Worse decisions</p>
  </div>
);

// Horizontal link preview and the wide install screenshot. Same poster, two
// frames, so Discord, X and the install dialog show one picture.
const Horizontal = ({ width, height }) => (
  <div id="stage" className="bar-backdrop relative overflow-hidden" style={{ width, height }}>
    <div className="absolute inset-0 grain pointer-events-none" />
    <div className="relative flex h-full items-center justify-between px-14">
      <div className="relative shrink-0" style={{ width: 460, height: height - 48 }}>
        {PREVIEW_ART.map((id, i) => (
          <ArtStill key={id} id={id} frame={FAN[i]} w={228} h={320} />
        ))}
      </div>
      <Wordmark title={width >= 1280 ? 72 : 64} line={28} caps={15} />
    </div>
  </div>
);

// The phone install screenshot: the mark, the wordmark, one still, the rating.
const Narrow = () => (
  <div id="stage" className="bar-backdrop relative overflow-hidden" style={{ width: 720, height: 1280 }}>
    <div className="absolute inset-0 grain pointer-events-none" />
    <div className="relative flex h-full flex-col items-center px-8 pt-20">
      <Mark d={112} />
      <h1 className="mt-8 text-center font-display text-[60px] font-extrabold leading-none tracking-tight text-brass-gradient">
        Terrible Teddies
      </h1>
      <p className="mt-4 text-center font-display text-[26px] font-semibold leading-snug text-plush-200">
        Stuffed animals. Unstuffed grudges.
      </p>
      <div className="relative mt-12" style={{ width: 420, height: 560 }}>
        <ArtStill id={56} frame={{ rotate: 0, x: 0, y: 0, z: 1 }} w={360} h={500} />
      </div>
      <p className="label-caps mt-10 text-plush-300" style={{ fontSize: 16 }}>18+ · Bad bears · Worse decisions</p>
    </div>
  </div>
);

const stage = kind === 'og'
  ? <Horizontal width={1200} height={630} />
  : kind === 'shot-wide'
    ? <Horizontal width={1280} height={720} />
    : kind === 'shot-narrow'
      ? <Narrow />
      : <Icon spec={ICONS[kind] ?? ICONS.any} />;

createRoot(document.getElementById('root')).render(stage);
