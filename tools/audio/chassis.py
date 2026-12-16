"""Checks the chassis layer (landings, bump stop, top-out, dampers) on the off-line render.

Usage: node tools/audio/render.mjs jifeng && python3 tools/audio/chassis.py [carId ...]   (default: jifeng)

For each chassis phase of the script (cruise, crest, jump, washboard, whoops): what the quarter-car suspension did
(air time per axle, deepest travel), which chassis events fired, and the level of the chassis group against the
engine and the tyres; for each landing the peak, the low-band (40-120 Hz) and mid-band (300-900 Hz) energy in the
150 ms after it against the steady stretch before it. Then the overall peak of the mix and of the chassis group.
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
MID = butter(4, [300, 900], 'bandpass', fs=SR, output='sos')
HP = butter(2, 300, 'highpass', fs=SR, output='sos')


def load(car, stem):
    with wave.open(os.path.join(D, f'{car}-{stem}.wav')) as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32767


def db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9) if len(x) else -180


def pk(x):
    return 20 * np.log10(np.abs(x).max() + 1e-9) if len(x) else -180


def seg(x, a, b):
    return x[max(0, int(a * SR)):max(0, int(b * SR))]


def run(car):
    meta = json.load(open(os.path.join(D, f'{car}.json')))
    st = {k: load(car, k) for k in ['mix', 'engine', 'tyre', 'chassis']}
    low = {k: sosfilt(LOW, v) for k, v in st.items()}
    mid = {k: sosfilt(MID, v) for k, v in st.items()}
    hp = {k: sosfilt(HP, v) for k, v in st.items()}
    fps = meta['fps']
    T = {m['label']: m['t'] for m in meta['marks']}
    ev = meta['chassis']['events']
    travel = np.array(meta['travel'])
    contact = np.array(meta['contact'])
    order = ['cruise', 'crest', 'jump', 'washboard', 'whoops', 'chassis-end']
    print(f'== {car}: 底盘层')
    print('阶段        前轴腾空  后轴腾空  最深压缩  最大伸展 | 事件                                  | 底盘层  发动机  轮胎  | 底盘300Hz以上')
    for a, b in zip(order, order[1:]):
        t0, t1 = T[a], T[b]
        f0, f1 = int(t0 * fps), int(t1 * fps)
        c = contact[f0:f1]
        air_f = (~c[:, 0] & ~c[:, 1]).sum() / fps
        air_r = (~c[:, 2] & ~c[:, 3]).sum() / fps
        tr = travel[f0:f1]
        kinds = {}
        for e in ev:
            if t0 <= e['t'] < t1:
                kinds[e['kind']] = kinds.get(e['kind'], 0) + 1
        ks = ' '.join(f'{k}×{n}' for k, n in sorted(kinds.items())) or '—'
        x = seg(st['chassis'], t0, t1)
        print(f'{a:10s} {air_f:6.2f}s  {air_r:6.2f}s  {tr.max() * 1000:6.0f}mm  {-tr.min() * 1000:6.0f}mm  | {ks:37s} | {db(x):6.1f} {db(seg(st["engine"], t0, t1)):6.1f} {db(seg(st["tyre"], t0, t1)):6.1f} | {db(seg(hp["chassis"], t0, t1)):6.1f}')
    base = (T['cruise'] + 0.3, T['crest'])
    print(f'平稳碎石段（{base[0]:.2f}–{base[1]:.2f}s）底盘层 {db(seg(st["chassis"], *base)):.1f} dB RMS，混音 {db(seg(st["mix"], *base)):.1f} dB RMS，'
          f'混音 40–120Hz {db(seg(low["mix"], *base)):.1f} dB，300–900Hz {db(seg(mid["mix"], *base)):.1f} dB')
    print('落地          时间   强度  底盘峰值  底盘40–120Hz  混音峰值  混音40–120Hz比平稳段  混音300–900Hz比平稳段  300–900Hz底盘对发动机(60ms)')
    lands = [e['t'] for e in ev if e['kind'] == 'land']
    for e in [e for e in ev if e['kind'] == 'land']:
        t = e['t']
        w = (t, t + 0.15)
        w2 = (t, t + 0.06)
        name = next((a for a, b in zip(order, order[1:]) if T[a] <= t < T[b]), '?')
        print(f'{name:10s} {t:7.3f}s  {e.get("v", 0):.2f}  {pk(seg(st["chassis"], *w)):6.1f} dB  {db(seg(low["chassis"], *w)):7.1f} dB  {pk(seg(st["mix"], *w)):6.1f} dB'
              f'   {db(seg(low["mix"], *w)) - db(seg(low["mix"], *base)):+6.1f} dB            {db(seg(mid["mix"], *w2)) - db(seg(mid["mix"], *base)):+6.1f} dB'
              f'            {db(seg(mid["chassis"], *w2)) - db(seg(mid["engine"], *w2)):+6.1f} dB')
    if len(lands) >= 2:
        j = [t for t in lands if T['jump'] <= t < T['washboard']]
        if len(j) >= 2:
            print(f'大跳台前后轴落地间隔 {1000 * (j[1] - j[0]):.0f} ms')
    for k in ['stop', 'stop-land', 'droop', 'knock', 'creak']:
        ts = [e['t'] for e in ev if e['kind'] == k]
        if ts:
            pks = [pk(seg(st['chassis'], t, t + 0.08)) for t in ts]
            print(f'{k:9s} ×{len(ts):3d}  单次峰值 {min(pks):6.1f} … {max(pks):6.1f} dB')
    for k in ['mix', 'chassis', 'engine', 'tyre']:
        print(f'{k:8s} 整体峰值 {np.abs(st[k]).max():.3f}（{pk(st[k]):.1f} dB）')
    ok = np.abs(st['mix']).max() < 0.95
    print('峰值 < 0.95：', '达标' if ok else '未达标')
    try:
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt
        t0, t1 = T['cruise'], T['chassis-end'] + 0.6
        fig, ax = plt.subplots(3, 1, figsize=(16, 9), sharex=True)
        x = seg(st['mix'], t0, t1)
        ax[0].specgram(x, NFFT=1024, Fs=SR, noverlap=768, cmap='magma', vmin=-120, xextent=(t0, t1))
        ax[0].set_ylim(0, 3000)
        ax[0].set_title('混音频谱 (0–3 kHz)')
        tt = np.arange(len(x)) / SR + t0
        ax[1].plot(tt, seg(st['chassis'], t0, t1), lw=0.3, label='chassis')
        ax[1].plot(tt, seg(st['engine'], t0, t1), lw=0.3, alpha=0.6, label='engine')
        ax[1].legend(loc='upper right')
        ft = np.arange(len(travel)) / fps
        sel = (ft >= t0) & (ft <= t1)
        for i, nm in enumerate(['FL', 'FR', 'RL', 'RR']):
            ax[2].plot(ft[sel], travel[sel, i] * 1000, lw=0.8, label=nm)
        ax[2].set_ylabel('travel mm')
        ax[2].legend(loc='upper right')
        for a in ax:
            for m in meta['marks']:
                if t0 <= m['t'] <= t1:
                    a.axvline(m['t'], color='c', lw=0.6)
            for e in ev:
                if e['kind'] == 'land':
                    a.axvline(e['t'], color='r', lw=0.5, ls=':')
        fig.tight_layout()
        fig.savefig(os.path.join(D, f'{car}-chassis.png'), dpi=70)
    except Exception as e:  # noqa: BLE001
        print('（没画图）', e)
    return ok


if __name__ == '__main__':
    cars = sys.argv[1:] or ['jifeng']
    sys.exit(0 if all(run(c) for c in cars) else 1)
