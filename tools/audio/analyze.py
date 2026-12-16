"""Checks on the off-line render (run tools/audio/render.mjs first).

Usage: python3 tools/audio/analyze.py [carId ...]      (default: jifeng)

For each gear change: the level of the shift sounds against the engine in the 60 ms after the gear goes home (the
target is at least +6 dB), both full-band and above 300 Hz (roughly what a phone speaker plays); the dip of the
engine while the clutch is out; on a loaded upshift the ignition-cut crack against the engine. Then the tyre layers
by slide phase (level, brightness, noisiness), the exit push, and the overall level. Writes a spectrogram with the
events marked to .tmp/audio/<car>-spectrogram.png.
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
HP = butter(2, 300, 'highpass', fs=SR, output='sos')


def load(car, stem):
    with wave.open(os.path.join(D, f'{car}-{stem}.wav')) as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32767


def db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)


def seg(x, a, b):
    return x[max(0, int(a * SR)):max(0, int(b * SR))]


def centroid(x):
    S = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return (f * S).sum() / (S.sum() + 1e-12)


def flatness(x):
    S = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2 + 1e-12
    S = S[(np.fft.rfftfreq(len(x), 1 / SR) > 300) & (np.fft.rfftfreq(len(x), 1 / SR) < 8000)]
    return np.exp(np.mean(np.log(S))) / np.mean(S)


def run(car):
    meta = json.load(open(os.path.join(D, f'{car}.json')))
    st = {k: load(car, k) for k in ['mix', 'engine', 'shift', 'tyre', 'fx']}
    hp = {k: sosfilt(HP, v) for k, v in st.items()}
    marks = meta['marks']
    ev = meta['shift']['events']
    shifts = [m for m in marks if m['label'].startswith(('up', 'down'))]
    homes = [e['t'] for e in ev if e['kind'] == 'home']
    outs = [e['t'] for e in ev if e['kind'] == 'out']
    cuts = [e['t'] for e in ev if e['kind'] == 'cut']
    print(f'== {car}: {len(shifts)} 次换挡，{len(marks)} 个阶段')
    print('换挡            入挡窗(60ms) 换挡声  发动机  差值 | 300Hz以上 换挡声 发动机 差值 | 离合时发动机下沉 | 断油啪 对发动机')
    worst = 99
    for m, t_out, t_home in zip(shifts, outs, homes):
        s, e = seg(st['shift'], t_home, t_home + 0.06), seg(st['engine'], t_home, t_home + 0.06)
        sh, eh = seg(hp['shift'], t_home, t_home + 0.06), seg(hp['engine'], t_home, t_home + 0.06)
        margin, margin_hp = db(s) - db(e), db(sh) - db(eh)
        worst = min(worst, margin, margin_hp)
        dip = db(seg(st['engine'], t_out + 0.03, t_home)) - db(seg(st['engine'], t_out - 0.2, t_out - 0.02))
        crack = ''
        c = [x for x in cuts if abs(x - t_out) < 0.01]
        if c:
            crack = f'{db(seg(st["shift"], c[0], c[0] + 0.03)) - db(seg(st["engine"], c[0] - 0.05, c[0])):+5.1f} dB'
        print(f'{m["label"]:9s} @{m["t"]:5.2f}s          {db(s):6.1f}  {db(e):6.1f} {margin:+5.1f} |          {db(sh):6.1f} {db(eh):6.1f} {margin_hp:+5.1f} | {dip:+5.1f} dB          | {crack}')
    print(f'最差的入挡差值 {worst:+.1f} dB（目标 ≥ +6）：{"达标" if worst >= 6 else "未达标"}')
    # Downshift blip: in neutral the revs jump (pitch) and the engine is loud for a moment before the gear goes home.
    def pitch(x):
        S = np.abs(np.fft.rfft(x * np.hanning(len(x)), 16384))
        f = np.fft.rfftfreq(16384, 1 / SR)
        band = (f > 40) & (f < 400)
        return f[band][np.argmax(S[band])]
    for m, t_out, t_home in zip(shifts, outs, homes):
        if m['label'].startswith('down'):
            before = seg(st['engine'], t_out - 0.1, t_out - 0.01)
            blip = seg(st['engine'], t_out + 0.45 * (t_home - t_out), t_home)
            print(f'降挡补油 {m["label"]}: 空挡补油时发动机比换挡前 {db(blip) - db(before):+.1f} dB，主频 {pitch(before):.0f} → {pitch(blip):.0f} Hz')
    # Tyres by phase.
    T = {m['label']: m['t'] for m in marks}
    phases = [('抓地转弯(刹车段)', T['brake'] + 0.3, T['slide-in']), ('甜区', T['sweet'] + 0.2, T['over']), ('过头', T['over'] + 0.3, T['sweet-again']),
              ('碎石', T['gravel'] + 0.3, T['end'])]
    print('轮胎层        响度    亮度(质心)  噪声度(0音调-1白噪)')
    for name, a, b in phases:
        x = seg(st['tyre'], a, b)
        print(f'{name:12s} {db(x):6.1f} dB  {centroid(x):6.0f} Hz   {flatness(x):.2f}')
    after = db(seg(st['fx'], T['exit'], T['exit'] + 1.0))
    eng = db(seg(st['engine'], T['exit'], T['exit'] + 1.0))
    print(f'出弯助推：出弯后 1 秒效果层 {after:.1f} dB，同时段发动机 {eng:.1f} dB（差 {after - eng:+.1f} dB；出弯前效果层 {db(seg(st["fx"], T["exit"] - 1.0, T["exit"])):.1f} dB）')
    mix = st['mix']
    print(f'整体：混音 {db(mix):.1f} dB RMS，峰值 {20 * np.log10(np.abs(mix).max() + 1e-9):.1f} dB；发动机层 {db(st["engine"]):.1f} dB，轮胎层 {db(st["tyre"]):.1f} dB')

    try:
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(16, 5))
        ax.specgram(mix, NFFT=1024, Fs=SR, noverlap=768, cmap='magma', vmin=-120)
        ax.set_ylim(0, 8000)
        for m in marks:
            ax.axvline(m['t'], color='c', lw=0.6)
            ax.text(m['t'], 7600, m['label'], color='c', fontsize=7, rotation=90, va='top')
        for t in homes:
            ax.axvline(t, color='w', lw=0.5, ls=':')
        fig.tight_layout()
        fig.savefig(os.path.join(D, f'{car}-spectrogram.png'), dpi=80)
    except Exception as e:  # noqa: BLE001
        print('（没画频谱图）', e)
    return worst


if __name__ == '__main__':
    cars = sys.argv[1:] or ['jifeng']
    w = min(run(c) for c in cars)
    sys.exit(0 if w >= 6 else 1)
