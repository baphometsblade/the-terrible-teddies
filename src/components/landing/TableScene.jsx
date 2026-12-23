// The fight on the felt. One loop, FIGHT_MS long, told in CSS keyframes that
// move transform and opacity only (landing.css); nothing here runs on a timer.
// With motion off, by the device or by the Animations switch, every part rests
// where its own style puts it, which is the table a moment before the first
// swing: a picture that holds up by itself.
import { useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { BearInk, BearPortrait, DrawnBack, DrawnCard } from './bears';
import { CAST, FIGHT, FIGHT_WORDS } from './copy';
import css from './landing.css?inline';

const Bubble = ({ beat, children }) => (
  <span className={`lf-bubble lf-bubble-${beat}`}>{children}</span>
);

const Health = ({ value, hurt, fill, className = '' }) => (
  <span className={`relative block h-[0.7em] overflow-hidden rounded-full bg-night-950 ring-1 ring-white/15 ${className}`}>
    <span className={`absolute inset-0 origin-left rounded-full ${hurt ? 'lf-chuck-bar' : ''}`} style={{ background: fill }} data-value={value} />
  </span>
);

const TableScene = () => {
  const [paused, setPaused] = useState(false);
  return (
    <>
      <style>{css}</style>
      <div
        role="img"
        aria-label={FIGHT_WORDS}
        data-landing-scene
        data-paused={paused ? '' : undefined}
        className="lf-scene absolute inset-0 select-none overflow-hidden rounded-[15px]"
      >
        <BearInk />

        {/* His rail. */}
        <span className="hud-opponent absolute inset-x-0 top-0 h-[14.5%]" />
        <span className="lf-chuck-fan absolute right-[3%] top-[-3%] h-[22%] w-[29%]" aria-hidden="true">
          <DrawnBack className="absolute left-[4%] top-0 w-[40%] rotate-[8deg]" />
          <DrawnBack className="absolute left-[29%] top-[4%] w-[40%]" />
          <DrawnBack className="absolute left-[54%] top-0 w-[40%] -rotate-[8deg]" />
        </span>
        <span className="absolute left-[24%] top-[2.6%] w-[41%] font-display font-extrabold leading-tight text-plush-100">
          <span className="flex items-baseline justify-between gap-2">
            <span>Chuck</span>
            <span className="relative tabular-nums text-red-200">
              <span className="lf-chuck-full">{FIGHT.chuckHealth}</span>
              <span className="lf-chuck-hurt absolute inset-0">{FIGHT.chuckHealth - CAST.lana.attack}</span>
            </span>
          </span>
          <Health hurt value={FIGHT.chuckHealth} fill="linear-gradient(180deg, #f87171, #b91c1c)" className="mt-[0.15em]" />
        </span>
        <span className="lf-chuck absolute left-[3%] top-[1.6%] z-20 w-[18.5%]">
          <BearPortrait who="chuck" className="aspect-square w-full" />
        </span>
        <span className="lf-float lf-float-chuck left-[15%] top-[10%] text-red-300">−{CAST.lana.attack}</span>
        <span className="lf-float lf-float-drink left-[15%] top-[10%] text-emerald-300">+{FIGHT.drink}</span>
        <svg viewBox="0 0 40 46" className="lf-mug absolute left-[17%] top-[12%] z-20 w-[10%]" aria-hidden="true" focusable="false">
          <path d="M27 17 h6 a5 5 0 0 1 5 5 v8 a5 5 0 0 1 -5 5 h-6" fill="none" stroke="#e9dcc0" strokeWidth="4" />
          <path d="M5 13 H29 L27.4 43 H6.6Z" fill="#d98a1c" stroke="#e9dcc0" strokeWidth="2" />
          <path d="M11 18 l0.8 20 M17 18 v20 M23 18 l-0.8 20" stroke="#fbbf24" strokeWidth="1.6" />
          <path d="M3 14 C1 6 9 4 12 7 C14 1 23 2 23 7 C29 4 34 9 31 14Z" fill="#fbf6ea" />
        </svg>

        <Bubble beat="opener">{FIGHT.opener}</Bubble>
        <Bubble beat="hit">{FIGHT.hit}</Bubble>
        <Bubble beat="twin">{FIGHT.twin}</Bubble>

        {/* His side of the cloth. */}
        <span className="absolute left-[38.5%] top-[19.5%] w-[23%]">
          <span className="lf-hank block"><DrawnCard bear={CAST.hank} className="relative" /></span>
          <span className="lf-dealt absolute inset-0"><DrawnBack className="relative w-full" /></span>
          <span className="lf-float lf-float-hank left-1/2 top-[18%] text-red-200">−{CAST.walt.attack}</span>
        </span>
        <span className="absolute left-[74.5%] top-[20%] w-[16.5%]" aria-hidden="true">
          <DrawnBack className="absolute left-[8%] top-[7%] w-full" />
          <DrawnBack className="absolute left-[4%] top-[3.5%] w-full" />
          <DrawnBack className="relative w-full" />
        </span>

        {/* Yours. */}
        <span className="absolute left-[74.5%] top-[62.5%] w-[16.5%]" aria-hidden="true">
          <DrawnBack className="absolute left-[8%] top-[7%] w-full" />
          <DrawnBack className="absolute left-[4%] top-[3.5%] w-full" />
          <DrawnBack className="relative w-full" />
        </span>
        {/* Lana first: Walt swings across her, and she goes up and over him. */}
        <span className="lf-lana absolute left-[38.5%] top-[55.5%] z-10 w-[23%]"><DrawnCard bear={CAST.lana} className="relative" /></span>
        <span className="lf-walt absolute left-[10%] top-[55.5%] z-10 w-[23%]"><DrawnCard bear={CAST.walt} className="relative" /></span>

        <span className="hud-player absolute inset-x-0 bottom-0 h-[11.5%]" />
        <span className="absolute bottom-[2.4%] left-[4%] flex w-[52%] items-center gap-[0.6em] font-display font-extrabold leading-none text-plush-100">
          <span>You</span>
          <Health value={FIGHT.playerHealth} fill="linear-gradient(180deg, #6ee7b7, #047857)" className="flex-1" />
          <span className="tabular-nums text-emerald-200">{FIGHT.playerHealth}</span>
        </span>
        <span className="lf-turn absolute bottom-[1.9%] right-[3.5%] w-[33%] whitespace-nowrap text-center font-display text-[0.94em] font-bold leading-none">
          <span className="lf-turn-yours block rounded-full bg-brass-300 py-[0.46em] text-night-950">{FIGHT.yours}</span>
          <span className="lf-turn-his absolute inset-0 block rounded-full bg-[#4c1420] py-[0.46em] text-red-100">{FIGHT.his}</span>
        </span>
      </div>
      {/* Anything that moves by itself for longer than five seconds has to be
          stoppable where it is. Gone when nothing moves. */}
      <button
        type="button"
        onClick={() => setPaused((was) => !was)}
        aria-label={paused ? FIGHT.play : FIGHT.pause}
        className={`lf-pause btn-glass absolute left-[84%] top-[52.5%] z-30 grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full ${FOCUS_OUTLINE}`}
      >
        {paused ? <Play className="h-4 w-4" aria-hidden="true" /> : <Pause className="h-4 w-4" aria-hidden="true" />}
      </button>
    </>
  );
};

export default TableScene;
