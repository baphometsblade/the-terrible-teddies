import { useEffect } from 'react';
import { MotionConfig } from 'framer-motion';
import { useGameStore } from '@/stores/gameStore';

// Text size, colourblind rarity and the table cloth. On <html>, so a
// stylesheet can see them without every card subscribing to the store.
// The door applies the same attributes from the persist record before this
// chunk loads (src/lib/bootPrefs.js).
export function LookPrefs() {
  const textSize = useGameStore((s) => s.textSize);
  const colorblindSafe = useGameStore((s) => s.colorblindSafe);
  const board = useGameStore((s) => s.equippedBoard);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.text = textSize === 'large' || textSize === 'larger' ? textSize : 'default';
    root.dataset.cb = colorblindSafe ? 'safe' : 'full';
    if (board && board !== 'house-board') root.dataset.board = board;
    else delete root.dataset.board;
  }, [textSize, colorblindSafe, board]);
  return null;
}

// Honors BOTH the OS "reduce motion" preference and the in-game Animations
// switch, for every Framer Motion animation at once. The door carries its
// own MotionConfig so this chunk is not on the age-gate path.
export function MotionPreference({ children }) {
  const animationsEnabled = useGameStore((s) => s.animationsEnabled);
  // MotionConfig reaches Framer Motion only. The foil and sheen effects are
  // CSS, so mirror the switch onto <html> where a stylesheet can see it.
  useEffect(() => {
    document.documentElement.dataset.motion = animationsEnabled ? 'on' : 'off';
  }, [animationsEnabled]);
  return (
    <MotionConfig reducedMotion={animationsEnabled ? 'user' : 'always'}>
      {children}
    </MotionConfig>
  );
}
