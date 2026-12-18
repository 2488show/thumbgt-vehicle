#!/usr/bin/env python3
"""[性能 9] 比较两份 bench.mjs perf 的结果：python3 -I tools/perf/cmp.py base.json new.json"""
import json, sys
a = json.load(open(sys.argv[1])); b = json.load(open(sys.argv[2]))
for t in b['tracks']:
    for v in ['chase', 'cockpit']:
        x = a['tracks'].get(t, {}).get(v); y = b['tracks'][t].get(v)
        if not x or not y: continue
        print(f'== {t} {v}')
        for k in ['calls', 'tris', 'progSwitch', 'jsMs', 'gpuFrameMs', 'heapPerFrame', 'domPerFrame', 'programs']:
            print(f'  {k:<13}{x[k]:>12.1f}{y[k]:>12.1f}  x{(x[k] / y[k]) if y[k] else 0:.2f}')
        print('  perf', {k: round(v, 2) for k, v in x['perf'].items()}, '→', {k: round(v, 2) for k, v in y['perf'].items()})
        cats = sorted(set(x['gpu']) | set(y['gpu']), key=lambda c: -x['gpu'].get(c, 0))
        print('  gpu ms ', ' '.join(f"{c}:{x['gpu'].get(c, 0):.0f}→{y['gpu'].get(c, 0):.0f}" for c in cats))
        cats = sorted(set(x['cats']) | set(y['cats']), key=lambda c: -x['cats'].get(c, {}).get('calls', 0))
        print('  calls  ', ' '.join(f"{c}:{x['cats'].get(c, {}).get('calls', 0):.0f}→{y['cats'].get(c, {}).get('calls', 0):.0f}" for c in cats if not c.startswith('post')))
        print('  tris k ', ' '.join(f"{c}:{x['cats'].get(c, {}).get('tris', 0) / 1e3:.0f}→{y['cats'].get(c, {}).get('tris', 0) / 1e3:.0f}" for c in cats if not c.startswith('post')))
        print('  vram MB', {k: round(v / 1e6) for k, v in x['vram'].items()}, '→', {k: round(v / 1e6) for k, v in y['vram'].items()})
