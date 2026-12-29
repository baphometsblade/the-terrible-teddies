import { HOUSE_RULES, writeHouseRule } from '@/lib/houseRules';
import { FOCUS_OUTLINE } from '@/lib/focus';

// One rule a night. Each row is a 44px control so a thumb can hit it on a
// phone, and the chosen one is pressed for assistive tech. Drawn as the
// difficulty keys above it are (.seg-well, lib/focus.js): brass is a screen's
// one thing to press next, and a rule already picked is not that.
const HouseRulesPicker = ({ rule, onChange }) => (
  <div className="seg-well grid gap-1" role="group" aria-label="House rules">
    {HOUSE_RULES.map((option) => {
      const on = rule.id === option.id;
      return (
        <button
          key={option.id}
          type="button"
          aria-pressed={on}
          onClick={() => onChange(writeHouseRule(option.id))}
          className={`flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left ${FOCUS_OUTLINE} ${on ? 'seg-on' : 'seg-off'}`}
        >
          <span className={`shrink-0 font-display text-sm font-extrabold ${on ? 'text-brass-200' : 'text-plush-200'}`}>{option.label}</span>
          <span className={`min-w-0 text-right text-xs leading-tight ${on ? 'text-plush-200' : 'text-plush-300'}`}>{option.blurb}</span>
        </button>
      );
    })}
  </div>
);

export default HouseRulesPicker;
