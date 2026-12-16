"""Checks the chassis layer on a recorded real lap (tools/audio/record.ts, then render.mjs --rec <car>).

Usage: python3 tools/audio/rec.py [carId]   (default: jifeng)

Prints the chassis events per 5-second window of the lap with the level of the chassis group against the engine and
the tyres, every landing with its strength and peak, the event counts per kind and the overall peaks.
"""
import json
import os
import sys
import wave

import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
D = os.path.join(ROOT, '.tmp', 'audio')
SR = 44100


def load(car, stem):
    with wave.open(os.path.join(D, f'rec-{car}-{stem}.wav')) as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32767


def db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9) if len(x) else -180


def pk(x):
    return 20 * np.log10(np.abs(x).max() + 1e-9) if len(x) else -180


car = sys.argv[1] if len(sys.argv) > 1 else 'jifeng'
rec = json.load(open(os.path.join(D, f'rec-{car}.json')))
meta = json.load(open(os.path.join(D, f'rec-{car}-render.json')))
st = {k: load(car, k) for k in ['mix', 'engine', 'tyre', 'chassis']}
CH = {'land', 'stop', 'stop-land', 'droop', 'knock', 'creak', 'plate'}
ev = [e for e in meta['chassis']['events'] if e['kind'] in CH]
where = rec['where']
print(f'== 真实一圈录制（{car}，秋林砂石，{len(rec["frames"]) / 60:.1f} s）')
print('时段        赛道位置   事件                              底盘层  发动机  轮胎')
n = len(st['mix']) / SR
for a in np.arange(0, n - 0.5, 5.0):
    b = a + 5
    kinds = {}
    for e in ev:
        if a <= e['t'] < b:
            kinds[e['kind']] = kinds.get(e['kind'], 0) + 1
    ks = ' '.join(f'{k}×{v}' for k, v in sorted(kinds.items())) or '—'
    i0, i1 = int(a * 60), min(len(where) - 1, int(b * 60))
    print(f'{a:5.0f}–{b:3.0f}s  {where[i0]["s"]:5d}–{where[i1]["s"]:5d}m  {ks:32s} {db(st["chassis"][int(a * SR):int(b * SR)]):6.1f} {db(st["engine"][int(a * SR):int(b * SR)]):6.1f} {db(st["tyre"][int(a * SR):int(b * SR)]):6.1f}')
for e in ev:
    if e['kind'] == 'land':
        t = e['t']
        print(f'落地 {t:6.2f}s 强度 {e.get("v", 0):.2f}  底盘峰值 {pk(st["chassis"][int(t * SR):int((t + 0.15) * SR)]):.1f} dB  混音峰值 {pk(st["mix"][int(t * SR):int((t + 0.15) * SR)]):.1f} dB')
cnt = {}
for e in ev:
    cnt[e['kind']] = cnt.get(e['kind'], 0) + 1
print('事件合计', cnt, f'（每秒 {len(ev) / n:.1f} 个底盘一次性声音）')
for k in ['mix', 'chassis', 'engine', 'tyre']:
    print(f'{k:8s} 整体峰值 {np.abs(st[k]).max():.3f}  RMS {db(st[k]):.1f} dB')
