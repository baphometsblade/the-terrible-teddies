# Audio

Every clip the game plays is synthesized in this repository and served from
`public/sounds/`. Nothing is hotlinked, and nothing is taken from a sample
library.

## Source

`scripts/make-game-sounds.py` (`npm run sounds:game`) writes each clip twice:

- `.ogg` (Opus, 40 kb/s, 48 kHz mono) for browsers that decode it
- `.mp3` (64 kb/s, 44.1 kHz mono) as the Safari fallback

The older battle script, `scripts/make-battle-sounds.py`, is kept for the
four clips it first made. The current files are the ones `make-game-sounds.py`
writes, including remakes of `card-play`, `heal`, `victory`, `trap`, `draw`,
`hit-light` (also copied to `attack`) and `hit-heavy` (also copied to `damage`).

A re-run is deterministic: the noise is an xorshift with a fixed seed.

## What is in the folder

| Kind | Clips |
| --- | --- |
| UI | tap, tab, sheet-open, sheet-close, error |
| Cards | draw, hover, select, card-play, rarity-common through rarity-legendary |
| Battle | hit-light, hit-heavy, block, trap, special, ko, turn-start, heal, victory, defeat |
| Economy | coin, gem, level-up, quest |
| Pub Brawl | match-found, opponent-move |
| Music | pub-loop (about 8 s, off until the player turns Music on) |

A browser downloads one format per clip, and only a clip it actually plays.
The music loop is the largest file (about 45 kB as Opus). The whole folder,
both formats, is about 300 kB.

## Playback

`src/lib/audioEngine.js` is a Web Audio mixer: unlocked on the first gesture,
buffers decoded on first play, pitch and gain varied a little, music ducked
under a sound effect, and the context suspended while the tab is hidden.
`src/lib/audioRuntime.js` loads after first paint. The entry chunk never
imports it.

Settings keep master, effects and music volumes, mute, and a haptics switch
on this device only.
