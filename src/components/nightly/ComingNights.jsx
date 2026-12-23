import { lookFor } from '@/lib/nightlyPoster';

/**
 * The bills already printed: the next few nights' rules, and the crew where
 * the calendar settles it (comingNights leaves it out where it does not).
 */
const ComingNights = ({ nights }) => (
  <section>
    <h3 className="label-caps text-plush-300">Coming up</h3>
    <ul className="mt-1.5 grid gap-1.5">
      {nights.map(({ key, short, date, tomorrow, modifier, crew }) => {
        const look = lookFor(modifier);
        return (
          <li
            key={key}
            data-coming={key}
            className="flex items-stretch gap-3 overflow-hidden rounded-lg ring-1 ring-inset ring-white/10"
            style={{ background: look.ground }}
          >
            <p
              className="flex w-20 shrink-0 flex-col justify-center border-r border-dashed border-white/25 px-2 py-1.5 text-center font-display text-[13px] font-extrabold leading-tight"
              style={{ color: look.ink }}
            >
              <span>{tomorrow ? 'Tomorrow' : short}</span>
              <span className="text-xs font-bold text-plush-100">{date}</span>
            </p>
            <p className="min-w-0 flex-1 py-1.5 pr-2 text-xs leading-snug text-plush-100">
              <span className="block font-display text-sm font-extrabold leading-tight text-white">
                {modifier.name}
              </span>
              {crew && <><span data-coming-crew="" className="font-semibold">{crew}</span>. </>}
              {modifier.rules}
            </p>
          </li>
        );
      })}
    </ul>
  </section>
);

export default ComingNights;
