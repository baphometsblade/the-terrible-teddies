#!/usr/bin/env python3
"""Procedural clips for the Terrible Teddies audio layer.

Every file under public/sounds/ is synthesized here: short, dry, mono, and
ours to ship. Nothing is sampled from a library. A re-run writes the same
bytes (deterministic noise, no wall-clock seed).

Requires ffmpeg with libopus and libmp3lame. Each clip is written twice:
Ogg/Opus for browsers that decode it, MP3 for Safari.

  python3 scripts/make-game-sounds.py
"""
from __future__ import annotations

import math
import shutil
import struct
import subprocess
import sys
from pathlib import Path

SR = 44100
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'public' / 'sounds'


def lowpass(samples, cutoff):
    a = 1 - math.exp(-2 * math.pi * cutoff / SR)
    y = 0.0
    out = []
    for x in samples:
        y += a * (x - y)
        out.append(y)
    return out


def highpass(samples, cutoff):
    rc = 1 / (2 * math.pi * cutoff)
    dt = 1 / SR
    a = rc / (rc + dt)
    y = 0.0
    prev = 0.0
    out = []
    for x in samples:
        y = a * (y + x - prev)
        prev = x
        out.append(y)
    return out


def noise(n, seed):
    x = seed & 0xFFFFFFFF or 1
    out = []
    for _ in range(n):
        x ^= (x << 13) & 0xFFFFFFFF
        x ^= (x >> 17) & 0xFFFFFFFF
        x ^= (x << 5) & 0xFFFFFFFF
        out.append(((x & 0xFFFF) / 32768.0) - 1)
    return out


def env_exp(n, decay):
    return [math.exp(-i / (SR * decay)) for i in range(n)]


def tone(freq, n, decay, harmonics):
    out = [0.0] * n
    for k, amp in harmonics:
        phase = 0.0
        step = 2 * math.pi * freq * k / SR
        for i in range(n):
            out[i] += math.sin(phase) * amp * math.exp(-i / (SR * decay * (1 + 0.15 * (k - 1))))
            phase += step
    return out


def chirp(f0, f1, n, decay):
    out = []
    phase = 0.0
    for i in range(n):
        t = i / (n - 1) if n > 1 else 0
        freq = f0 * ((f1 / f0) ** t)
        phase += 2 * math.pi * freq / SR
        out.append(math.sin(phase) * math.exp(-i / (SR * decay)))
    return out


def place(bed, clip, at):
    start = int(at * SR)
    for i, s in enumerate(clip):
        j = start + i
        if 0 <= j < len(bed):
            bed[j] += s
    return bed


def silence(seconds):
    return [0.0] * int(SR * seconds)


def fade(samples, fade_in=0.004, fade_out=0.02):
    n_in = int(SR * fade_in)
    n_out = int(SR * fade_out)
    out = samples[:]
    for i in range(min(n_in, len(out))):
        out[i] *= i / max(1, n_in)
    for i in range(min(n_out, len(out))):
        out[-1 - i] *= i / max(1, n_out)
    return out


def saturate(samples, drive):
    return [math.tanh(s * drive) for s in samples]


def normalize(samples, peak_db):
    peak = max(abs(s) for s in samples) or 1
    gain = (10 ** (peak_db / 20)) / peak
    return [max(-1.0, min(1.0, s * gain)) for s in samples]


def click(seed, cutoff=1800, dur=0.012, decay=0.004):
    n = int(SR * dur)
    burst = highpass(noise(n, seed), cutoff)
    return [s * e for s, e in zip(burst, env_exp(n, decay))]


def thump(freq, dur, decay, amp=1.0):
    n = int(SR * dur)
    body = tone(freq, n, decay, [(1, 1), (2, 0.22)])
    grit = lowpass(noise(int(SR * 0.028), 0xC0FFEE + int(freq)), 900)
    grit = [s * e * 0.5 for s, e in zip(grit, env_exp(len(grit), 0.012))]
    bed = silence(dur)
    place(bed, [s * amp for s in body], 0)
    place(bed, [s * amp for s in grit], 0)
    return bed


# --- UI -------------------------------------------------------------------

def tap():
    bed = silence(0.07)
    place(bed, click(0x71A9, 2200, 0.01, 0.003), 0)
    place(bed, [s * 0.35 for s in tone(920, int(SR * 0.05), 0.018, [(1, 1)])], 0)
    return fade(bed, 0.001, 0.02)


def tab():
    bed = silence(0.09)
    place(bed, click(0x2B11, 1600, 0.012, 0.004), 0)
    place(bed, [s * 0.4 for s in tone(640, int(SR * 0.07), 0.025, [(1, 1), (2, 0.2)])], 0.008)
    return fade(bed, 0.001, 0.025)


def sheet_open():
    bed = silence(0.16)
    whoosh = highpass(lowpass(noise(int(SR * 0.14), 0x51EE), 2400), 400)
    whoosh = [s * (i / len(whoosh)) * math.exp(-i / (SR * 0.08)) * 0.7 for i, s in enumerate(whoosh)]
    place(bed, whoosh, 0)
    place(bed, [s * 0.25 for s in tone(420, int(SR * 0.1), 0.05, [(1, 1)])], 0.02)
    return fade(bed, 0.004, 0.04)


def sheet_close():
    bed = silence(0.14)
    whoosh = highpass(lowpass(noise(int(SR * 0.12), 0x51EF), 1800), 300)
    whoosh = [s * (1 - i / len(whoosh)) * math.exp(-i / (SR * 0.07)) * 0.65 for i, s in enumerate(whoosh)]
    place(bed, whoosh, 0)
    place(bed, click(0x90, 1400, 0.01, 0.004), 0.08)
    return fade(bed, 0.003, 0.03)


def error():
    bed = silence(0.22)
    place(bed, saturate(tone(196, int(SR * 0.1), 0.07, [(1, 1), (2, 0.4)]), 1.3), 0)
    place(bed, saturate(tone(155.56, int(SR * 0.12), 0.08, [(1, 1), (2, 0.35)]), 1.3), 0.08)
    return fade(bed, 0.002, 0.04)


# --- Cards ----------------------------------------------------------------

def draw():
    bed = silence(0.16)
    flick = highpass(noise(int(SR * 0.08), 0xD2A0), 900)
    flick = [s * e * 0.8 for s, e in zip(flick, env_exp(len(flick), 0.03))]
    place(bed, flick, 0)
    place(bed, [s * 0.3 for s in tone(280, int(SR * 0.08), 0.03, [(1, 1)])], 0.01)
    return fade(bed, 0.001, 0.03)


def hover():
    bed = silence(0.06)
    place(bed, [s * 0.28 for s in tone(1180, int(SR * 0.045), 0.016, [(1, 1)])], 0)
    return fade(bed, 0.002, 0.02)


def select():
    bed = silence(0.1)
    place(bed, click(0x5E1E, 2000, 0.01, 0.003), 0)
    place(bed, [s * 0.45 for s in tone(740, int(SR * 0.07), 0.028, [(1, 1), (2, 0.25)])], 0.006)
    return fade(bed, 0.001, 0.025)


def card_play():
    bed = silence(0.28)
    for at, freq, amp in ((0.0, 118, 0.9), (0.09, 156, 0.55)):
        place(bed, thump(freq, 0.12, 0.045, amp), at)
    return fade(bed, 0.001, 0.03)


def rarity(kind):
    notes = {
        'common': ((0.0, 392.00),),
        'uncommon': ((0.0, 440.00), (0.07, 554.37)),
        'rare': ((0.0, 493.88), (0.08, 587.33), (0.16, 739.99)),
        'epic': ((0.0, 523.25), (0.08, 659.25), (0.16, 783.99), (0.24, 987.77)),
        'legendary': ((0.0, 392.00), (0.09, 493.88), (0.18, 587.33), (0.28, 783.99), (0.40, 987.77)),
    }[kind]
    length = 0.22 + 0.08 * len(notes)
    bed = silence(length)
    for at, freq in notes:
        n = int(SR * 0.28)
        body = tone(freq, n, 0.12, [(1, 1), (2, 0.4), (3, 0.12)])
        place(bed, saturate(body, 1.2), at)
    return fade(bed, 0.003, 0.05)


# --- Battle ---------------------------------------------------------------

def hit_light():
    bed = silence(0.18)
    place(bed, thump(140, 0.14, 0.04, 0.95), 0)
    place(bed, click(0xA77, 1200, 0.014, 0.005), 0)
    return fade(bed, 0.001, 0.03)


def hit_heavy():
    bed = silence(0.28)
    place(bed, thump(78, 0.22, 0.07, 1.0), 0)
    place(bed, [s * 0.45 for s in lowpass(noise(int(SR * 0.08), 0xBEEF), 500)], 0)
    place(bed, click(0xB01, 800, 0.016, 0.006), 0)
    return fade(saturate(bed, 1.15), 0.001, 0.04)


def block():
    bed = silence(0.16)
    place(bed, click(0xB10C, 900, 0.018, 0.006), 0)
    place(bed, [s * 0.55 for s in tone(210, int(SR * 0.12), 0.04, [(1, 1), (3, 0.2)])], 0.004)
    return fade(bed, 0.001, 0.03)


def trap():
    bed = silence(0.42)
    place(bed, click(0x7A9, 1500, 0.012, 0.004), 0)
    spring = chirp(1680, 150, int(SR * 0.38), 0.11)
    partial = [s * 0.28 for s in chirp(1680 * 2.41, 150 * 2.41, int(SR * 0.22), 0.07)]
    place(bed, spring, 0.008)
    place(bed, partial, 0.008)
    return fade(bed, 0.001, 0.025)


def special():
    bed = silence(0.32)
    place(bed, chirp(280, 720, int(SR * 0.18), 0.1), 0)
    place(bed, [s * 0.4 for s in tone(540, int(SR * 0.2), 0.1, [(1, 1), (2, 0.3)])], 0.08)
    return fade(bed, 0.004, 0.05)


def ko():
    bed = silence(0.38)
    place(bed, thump(62, 0.28, 0.09, 1.0), 0)
    place(bed, chirp(420, 90, int(SR * 0.3), 0.14), 0.02)
    return fade(saturate(bed, 1.2), 0.001, 0.05)


def turn_start():
    bed = silence(0.2)
    place(bed, [s * 0.5 for s in tone(330, int(SR * 0.12), 0.06, [(1, 1), (2, 0.2)])], 0)
    place(bed, [s * 0.35 for s in tone(440, int(SR * 0.12), 0.06, [(1, 1)])], 0.06)
    return fade(bed, 0.004, 0.04)


def heal():
    bed = silence(0.62)
    pour = highpass(lowpass(noise(len(bed), 0xA11CE), 900), 420)
    pour = [s * (1 - math.exp(-i / (SR * 0.05))) * math.exp(-i / (SR * 0.22)) * 0.05 for i, s in enumerate(pour)]
    place(bed, pour, 0)
    for at, freq, amp in ((0.0, 349.23, 0.9), (0.18, 523.25, 1.0)):
        n = int(SR * 0.5)
        body = tone(freq, n, 0.34, [(1, 1), (2, 0.4), (3, 0.12)])
        body = [s * amp * (1 - math.exp(-i / (SR * 0.045))) for i, s in enumerate(body)]
        place(bed, body, at)
    return fade(bed, 0.01, 0.06)


def victory():
    bed = silence(0.95)
    notes = ((0.0, 392.00), (0.12, 493.88), (0.24, 587.33))
    for at, freq in notes:
        n = int(SR * 0.55)
        body = tone(freq, n, 0.22, [(1, 1), (2, 0.55), (3, 0.28), (4, 0.08)])
        chiff_n = int(SR * 0.02)
        chiff = highpass(noise(chiff_n, int(freq * 10) or 1), 1200)
        chiff = [s * e * 0.35 for s, e in zip(chiff, env_exp(chiff_n, 0.008))]
        place(bed, saturate(body, 1.4), at)
        place(bed, chiff, at)
    hold = tone(587.33, int(SR * 0.7), 0.34, [(1, 0.45), (2, 0.2)])
    place(bed, hold, 0.24)
    return fade(saturate(bed, 1.15), 0.003, 0.06)


def defeat():
    bed = silence(0.85)
    place(bed, tone(196, int(SR * 0.4), 0.28, [(1, 1), (2, 0.3)]), 0)
    place(bed, tone(146.83, int(SR * 0.5), 0.32, [(1, 1), (2, 0.25)]), 0.22)
    place(bed, [s * 0.7 for s in tone(110, int(SR * 0.55), 0.36, [(1, 1)])], 0.42)
    return fade(bed, 0.01, 0.08)


# --- Economy --------------------------------------------------------------

def coin():
    bed = silence(0.18)
    place(bed, [s * 0.7 for s in tone(1320, int(SR * 0.08), 0.04, [(1, 1), (2, 0.4)])], 0)
    place(bed, [s * 0.5 for s in tone(1760, int(SR * 0.1), 0.05, [(1, 1)])], 0.04)
    return fade(bed, 0.001, 0.03)


def gem():
    bed = silence(0.24)
    place(bed, chirp(880, 1480, int(SR * 0.12), 0.07), 0)
    place(bed, [s * 0.45 for s in tone(1760, int(SR * 0.14), 0.08, [(1, 1), (3, 0.15)])], 0.06)
    return fade(bed, 0.002, 0.04)


def level_up():
    bed = silence(0.55)
    for at, freq in ((0.0, 392.00), (0.1, 523.25), (0.2, 659.25), (0.32, 783.99)):
        place(bed, saturate(tone(freq, int(SR * 0.28), 0.14, [(1, 1), (2, 0.35)]), 1.2), at)
    return fade(bed, 0.004, 0.06)


def quest():
    bed = silence(0.36)
    place(bed, tone(523.25, int(SR * 0.16), 0.1, [(1, 1), (2, 0.3)]), 0)
    place(bed, tone(659.25, int(SR * 0.2), 0.12, [(1, 1), (2, 0.25)]), 0.1)
    return fade(bed, 0.003, 0.05)


# --- Pub Brawl ------------------------------------------------------------

def match_found():
    bed = silence(0.4)
    place(bed, tone(293.66, int(SR * 0.16), 0.1, [(1, 1), (2, 0.3)]), 0)
    place(bed, tone(369.99, int(SR * 0.16), 0.1, [(1, 1)]), 0.1)
    place(bed, tone(440.00, int(SR * 0.2), 0.12, [(1, 1), (2, 0.25)]), 0.2)
    return fade(bed, 0.004, 0.05)


def opponent_move():
    bed = silence(0.14)
    place(bed, click(0x0BB1, 1100, 0.012, 0.004), 0)
    place(bed, [s * 0.4 for s in tone(240, int(SR * 0.1), 0.04, [(1, 1)])], 0.01)
    return fade(bed, 0.001, 0.03)


def pub_loop():
    """A quiet 8-second pub bed: low room tone, a slow bass, sparse fifths."""
    seconds = 8.0
    n = int(SR * seconds)
    bed = [0.0] * n
    hiss = lowpass(noise(n, 0xB00B), 380)
    hiss = [s * 0.045 for s in hiss]
    place(bed, hiss, 0)
    bpm = 72
    beat = 60.0 / bpm
    bass = [45, 45, 43, 43, 41, 41, 43, 40]
    fifths = [52, 0, 50, 0, 48, 0, 47, 0]
    for i, midi in enumerate(bass):
        freq = 440 * (2 ** ((midi - 69) / 12))
        note = tone(freq, int(SR * beat * 0.95), beat * 0.45, [(1, 1), (2, 0.18)])
        note = [s * 0.22 for s in note]
        place(bed, note, i * beat)
    for i, midi in enumerate(fifths):
        if not midi:
            continue
        freq = 440 * (2 ** ((midi - 69) / 12))
        note = tone(freq, int(SR * beat * 0.7), beat * 0.28, [(1, 0.7), (2, 0.12)])
        note = [s * 0.1 for s in note]
        place(bed, note, i * beat + beat * 0.15)
    # Crossfade the ends so the loop does not click.
    fade_n = int(SR * 0.08)
    for i in range(fade_n):
        w = i / fade_n
        bed[i] = bed[i] * w + bed[n - fade_n + i] * (1 - w)
    return bed[: n - fade_n]


CLIPS = {
    'tap': (tap, -10.0, False),
    'tab': (tab, -10.0, False),
    'sheet-open': (sheet_open, -11.0, False),
    'sheet-close': (sheet_close, -11.0, False),
    'error': (error, -8.5, False),
    'draw': (draw, -9.0, False),
    'hover': (hover, -14.0, False),
    'select': (select, -10.0, False),
    'card-play': (card_play, -7.5, False),
    'rarity-common': (lambda: rarity('common'), -9.0, False),
    'rarity-uncommon': (lambda: rarity('uncommon'), -8.5, False),
    'rarity-rare': (lambda: rarity('rare'), -8.0, False),
    'rarity-epic': (lambda: rarity('epic'), -7.5, False),
    'rarity-legendary': (lambda: rarity('legendary'), -7.0, False),
    'hit-light': (hit_light, -7.0, False),
    'hit-heavy': (hit_heavy, -6.0, False),
    'block': (block, -8.0, False),
    'trap': (trap, -6.0, False),
    'special': (special, -8.0, False),
    'ko': (ko, -5.5, False),
    'turn-start': (turn_start, -10.0, False),
    'heal': (heal, -8.0, False),
    'victory': (victory, -5.5, False),
    'defeat': (defeat, -6.5, False),
    'coin': (coin, -9.0, False),
    'gem': (gem, -9.0, False),
    'level-up': (level_up, -6.5, False),
    'quest': (quest, -8.0, False),
    'match-found': (match_found, -8.0, False),
    'opponent-move': (opponent_move, -10.0, False),
    'pub-loop': (pub_loop, -14.0, True),
}

# Old battle names kept as copies so a cached playSound('attack') still finds a file
# if something still asks for the previous path. The catalog points at the new names.
ALIASES = {
    'attack': 'hit-light',
    'damage': 'hit-heavy',
}


def encode(path: Path, samples, loop=False):
    pad = 0 if loop else int(SR * 0.02)
    samples = samples + [0.0] * pad
    raw = b''.join(struct.pack('<h', max(-32768, min(32767, int(s * 32767)))) for s in samples)
    common = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 's16le', '-ar', str(SR), '-ac', '1', '-i', 'pipe:0']
    subprocess.run(
        common + ['-codec:a', 'libopus', '-b:a', '40k' if not loop else '48k', '-ar', '48000', '-ac', '1', str(path.with_suffix('.ogg'))],
        input=raw,
        check=True,
    )
    subprocess.run(
        common + ['-codec:a', 'libmp3lame', '-b:a', '64k' if not loop else '80k', '-ar', '44100', '-ac', '1', str(path.with_suffix('.mp3'))],
        input=raw,
        check=True,
    )


def main():
    if shutil.which('ffmpeg') is None:
        sys.exit('ffmpeg is required (libopus, libmp3lame)')
    OUT.mkdir(parents=True, exist_ok=True)
    for name, (build, peak, loop) in CLIPS.items():
        samples = build() if loop else normalize(build(), peak)
        if loop:
            samples = normalize(samples, peak)
        encode(OUT / name, samples, loop=loop)
        ogg = (OUT / name).with_suffix('.ogg').stat().st_size
        mp3 = (OUT / name).with_suffix('.mp3').stat().st_size
        print(f'{name}: {len(samples) / SR:.3f}s  ogg {ogg} B  mp3 {mp3} B')
    for old, new in ALIASES.items():
        for ext in ('.ogg', '.mp3'):
            src = (OUT / new).with_suffix(ext)
            dst = (OUT / old).with_suffix(ext)
            dst.write_bytes(src.read_bytes())
            print(f'alias {old}{ext} -> {new}{ext}')


if __name__ == '__main__':
    main()
