// Said once, the moment a turn becomes a habit. House voice. No exclamation.

export const COMBO_PLAY = 'Two cards down already. Save something for the bedroom.';
export const COMBO_SWING = 'Two swings. The table likes to watch.';

export const comboLine = (kind) => (kind === 'swing' ? COMBO_SWING : COMBO_PLAY);
