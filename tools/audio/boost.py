"""[界声] Checks the boost-strip release, the air time and the perfect-landing chime on the off-line render.

Usage: node tools/audio/render.mjs jifeng && python3 tools/audio/boost.py [carId ...]   (default: jifeng)

- Release (script part 7, 1/2/3 cells) against the old exit push (script part 4, 'exit'): peak of the mix and of the
  fx group, low band (40-120 Hz) and air band (1.5-5 kHz) energy in the first 0.6 s, against the 0.5 s before.
- Air time ('jump-perfect' to 'touchdown'): engine level and the wind/road balance in the air against the 0.5 s
  before the kicker (the engine flares, the low road rumble drops).
- The chime after the touchdown: peak of the fx group in 0.05-0.45 s, and its highest strong partial.
- Peaks of the whole mix and every group (must stay < 0.95).
"""
import json
import os
import sys
import wave

import numpy as np
from scipy.signal import butter, sosfilt

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
D = os.path.join(ROOT, '.tmp', 'audio')
SR = 44100
LOW = butter(4, [40, 120], 'bandpass', fs=SR, output='sos')
AIR = butter(4, [1500, 5000], 'bandpass', fs=SR, output='sos')


def load(car, stem):
    with wave.open(os.path.join(D, f'{car}-{stem}.wav')) as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32767


def db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9) if len(x) else -180


def seg(x, a, b):
    return x[max(0, int(a * SR)):max(0, int(b * SR))]


for car in sys.argv[1:] or ['jifeng']:
    meta = json.load(open(os.path.join(D, f'{car}.json')))
    marks = {m['label']: m['t'] for m in meta['marks']}
    mix, fx, eng, wind_tyre = load(car, 'mix'), load(car, 'fx'), load(car, 'engine'), load(car, 'tyre')
    lo, air = sosfilt(LOW, mix), sosfilt(AIR, mix)
    print(f'== {car}')
    print('push           mix peak  fx peak  low +dB  air +dB  fx dB')
    for name in ['exit', 'release 1', 'release 2', 'release 3']:
        t = marks[name]
        print(f'{name:<14} {np.abs(seg(mix, t, t + 1)).max():8.3f} {np.abs(seg(fx, t, t + 1)).max():8.3f} {db(seg(lo, t, t + 0.6)) - db(seg(lo, t - 0.5, t)):+8.1f} {db(seg(air, t, t + 0.6)) - db(seg(air, t - 0.5, t)):+8.1f} {db(seg(fx, t, t + 0.6)):6.1f}')
    j, td = marks['jump-perfect'], marks['touchdown']
    a0, a1 = td - 0.55, td - 0.05
    print(f'air {td - j - 0.15:.2f} s: engine {db(seg(eng, a0, a1)) - db(seg(eng, j - 0.5, j)):+.1f} dB, mix low band {db(seg(lo, a0, a1)) - db(seg(lo, j - 0.5, j)):+.1f} dB')
    ch = seg(fx, td + 0.05, td + 0.5)
    spec = np.abs(np.fft.rfft(ch * np.hanning(len(ch))))
    f = np.fft.rfftfreq(len(ch), 1 / SR)
    strong = f[spec > spec.max() * 0.25]
    print(f'chime: fx peak {np.abs(ch).max():.3f}, strong partials {strong.min():.0f}-{strong.max():.0f} Hz')
    print('peaks', {k: round(v['peak'], 3) for k, v in meta.items() if isinstance(v, dict) and 'peak' in v})
