// What is under the table: how a fight goes, what is in the box, and the way
// in again for whoever read this far. Words from copy.js; the pictures are the
// same drawn bears the table above is played with.
import NeonSign from '@/components/NeonSign';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { LANDING } from '@/lib/publicCopy';
import { BearPortrait, DrawnBack, DrawnCard } from './bears';
import { BOX, BOX_TITLE, CAST, CLOSING, STEPS, STEPS_TITLE } from './copy';
import { markLandingEnter } from '@/lib/funnelMarks';

const H2 = 'font-display text-[1.75rem] font-extrabold leading-tight text-white sm:text-4xl';

const PICTURES = {
  play: (
    <>
      <DrawnBack className="absolute bottom-[-24%] left-[13%] w-[29%] -rotate-[16deg]" />
      <DrawnBack className="absolute bottom-[-24%] right-[13%] w-[29%] rotate-[16deg]" />
      <DrawnCard bear={CAST.lana} showCost className="absolute left-[31%] top-[9%] w-[38%]" />
    </>
  ),
  swing: (
    <>
      <DrawnCard bear={CAST.hank} className="absolute right-[13%] top-[9%] w-[35%] rotate-[13deg]" />
      <DrawnCard bear={CAST.walt} className="absolute bottom-[7%] left-[14%] w-[36%] -rotate-[7deg]" />
      <span aria-hidden="true" className="absolute right-[24%] top-[12%] font-display text-4xl font-extrabold leading-none text-red-200 [text-shadow:0_0_8px_#000,0_2px_3px_#000]">
        −{CAST.walt.attack}
      </span>
    </>
  ),
  finish: (
    <>
      <BearPortrait who="chuck" down className="absolute left-1/2 top-[10%] aspect-square h-[62%] -translate-x-1/2 rotate-[-9deg]" />
      <span aria-hidden="true" className="absolute inset-x-[19%] bottom-[9%] flex items-center gap-2 font-display text-lg font-extrabold leading-none text-red-200">
        <span className="h-2.5 flex-1 rounded-full bg-night-950 ring-1 ring-white/20" />0
      </span>
    </>
  ),
};

const HouseTour = ({ onEnter }) => (
  <>
    <section aria-labelledby="landing-steps" className="mt-12 sm:mt-16">
      <h2 id="landing-steps" className={H2}>{STEPS_TITLE}</h2>
      <ol className="mt-6 grid gap-4 md:grid-cols-3 md:gap-5">
        {STEPS.map((step, i) => (
          <li key={step.id} className="panel-glass flex items-stretch overflow-hidden rounded-2xl md:flex-col">
            <div aria-hidden="true" className="felt-table relative w-[38%] shrink-0 overflow-hidden md:aspect-[5/4] md:w-full">
              <div className="absolute inset-x-0 top-1/2 aspect-[5/4] -translate-y-1/2 max-md:left-1/2 max-md:w-[134%] max-md:-translate-x-1/2">
                {PICTURES[step.id]}
              </div>
            </div>
            <div className="min-w-0 flex-1 p-4 md:p-5">
              <h3 className="font-display text-lg font-bold leading-tight text-white md:text-xl">
                <span aria-hidden="true" className="mr-2 text-brass-300">{i + 1}.</span>{step.title}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-plush-200">{step.text}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>

    <section aria-labelledby="landing-box" className="mt-16 lg:mt-24">
      <h2 id="landing-box" className={H2}>{BOX_TITLE}</h2>
      <dl className="panel-glass mt-6 grid overflow-hidden rounded-2xl sm:grid-cols-2 lg:grid-cols-3">
        {BOX.map((item) => (
          <div key={item.id} className="-ml-px -mt-px border-l border-t border-white/10 p-5">
            <dt className="flex items-baseline gap-2.5">
              <span className="font-display text-4xl font-extrabold leading-none tabular-nums text-brass-300">{item.figure}</span>
              <span className="font-display text-lg font-bold leading-tight text-white">{item.label}</span>
            </dt>
            <dd className="mt-2 text-sm leading-relaxed text-plush-200">{item.text}</dd>
          </div>
        ))}
      </dl>
    </section>

    <section aria-labelledby="landing-close" className="mt-20 flex flex-col items-center text-center lg:mt-28">
      <NeonSign text={CLOSING.sign} tone="pink" className="text-3xl sm:text-4xl" />
      <h2 id="landing-close" className={`${H2} mt-8 max-w-[18ch] sm:max-w-none`}>{LANDING.lede}</h2>
      <p className="mt-3 max-w-md text-balance text-base leading-relaxed text-plush-200">{LANDING.body}</p>
      <button
        type="button"
        onClick={() => { markLandingEnter(); onEnter(); }}
        className={`btn-brass mt-6 inline-flex h-14 w-full max-w-sm items-center justify-center rounded-xl px-6 font-display text-lg font-bold ${FOCUS_OUTLINE}`}
      >
        {CLOSING.enter}
      </button>
    </section>
  </>
);

export default HouseTour;
