import { MoveIcon } from '../MoveMark';
import { BrassCoin } from '@/components/ui/coin';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';

/**
 * The control that does the picked bear's own move. It stands in the row of
 * battle actions only while that bear is picked. `primary` is a bear that can do
 * nothing else this turn, so the move is what it was picked for. One that cannot
 * be pressed right now stays here, dimmed, and says why when it is pressed.
 */
const MoveButton = ({ bear, move, ready, primary, onPress, title, className = '' }) => (
  <button
    type="button"
    data-move-button=""
    data-ready={ready ? '' : undefined}
    data-coach-id="move"
    aria-keyshortcuts="M"
    title={title}
    aria-label={`${move.name}: ${bear.name}'s move, ${move.cost} energy${ready ? '' : ', not now'}`}
    className={`${className} ${ready && primary ? 'btn-brass' : 'btn-glass'} min-w-0 max-w-[11rem] !px-2.5 text-left md:max-w-none`}
    onKeyDown={ignoreKeyRepeat}
    onClick={onPress}
  >
    <MoveIcon kind="activated" className={`h-4 w-4 shrink-0 ${ready && !primary ? 'text-brass-300' : ''}`} />
    <span className={`line-clamp-2 whitespace-normal text-xs leading-[14px] ${ready ? '' : 'text-plush-300'}`}>{move.name}</span>
    <BrassCoin aria-hidden="true" className={`!h-5 !w-5 !text-[11px] ${ready ? '' : 'saturate-[0.4]'}`}>{move.cost}</BrassCoin>
  </button>
);

export default MoveButton;
