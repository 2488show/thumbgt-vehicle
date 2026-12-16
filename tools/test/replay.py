"""读真机录制文件（src/game/Recorder.ts 导出的 .rec.json 或 .rec.json.gz），输出每个弯的数据和拇指习惯。

用法：python3 tools/test/replay.py <录制文件> [--csv 输出.csv]

输出：
  1. 元数据摘要（车、赛道、设备、帧率、结果）
  2. 每圈每个弯：入弯速度、最低速、最大甩尾角（占拉满角的比例和度数）、拇指最大拉动、是否出界/撞墙
  3. 拇指拉动幅度的分布（按住时 |横拉量| 的直方图）、按住时间占比、甩尾角落在甜区的时间占比
  --csv 把逐帧表格写成 CSV，方便用表格软件看。
弯的划分：中心线曲率半径小于 150 米的连续路段（间隔不到 25 米的合并，短于 15 米的丢掉）；入弯速度取进弯前 10 米处。
"""
import gzip
import json
import math
import sys


def load(path):
    raw = open(path, 'rb').read()
    if raw[:2] == b'\x1f\x8b':
        raw = gzip.decompress(raw)
    doc = json.loads(raw.decode('utf-8'))
    if doc.get('format') != 'thumbgt-rec':
        raise SystemExit('不是拇指 GT 的录制文件')
    cols = {}
    for name, scale, d in zip(doc['cols'], doc['scale'], doc['data']):
        acc, out = 0, []
        for x in d:
            acc += x
            out.append(acc / scale)
        cols[name] = out
    return doc, cols


def corners(track, radius=150.0, merge=25.0, shortest=15.0):
    step, curv, length = track['step'], [c / 1e4 for c in track['curv']], track['length']
    # A little smoothing so a kink in the sampling does not split a corner.
    n = len(curv)
    sm = [sum(curv[(i + k) % n] for k in (-2, -1, 0, 1, 2)) / 5 for i in range(n)]
    hot = [abs(k) > 1 / radius for k in sm]
    segs, i = [], 0
    while i < n:
        if hot[i]:
            j = i
            while j + 1 < n and hot[j + 1]:
                j += 1
            segs.append([i * step, (j + 1) * step])
            i = j + 1
        else:
            i += 1
    merged = []
    for a, b in segs:
        if merged and a - merged[-1][1] < merge:
            merged[-1][1] = b
        else:
            merged.append([a, b])
    # A corner across the start line.
    if len(merged) > 1 and merged[0][0] < merge and length - merged[-1][1] < merge:
        merged[0][0] = merged[-1][0] - length
        merged.pop()
    out = []
    for a, b in merged:
        if b - a < shortest:
            continue
        ks = [sm[int((s % length) // step) % n] for s in frange(a, b, step)]
        kmax = max(ks, key=abs)
        out.append({'a': a, 'b': b, 'r': 1 / abs(kmax), 'dir': '左' if kmax > 0 else '右'})
    return out


def frange(a, b, st):
    x = a
    while x < b:
        yield x
        x += st


def inside(s, a, b, length):
    if a < 0:
        return s >= a + length or s < b
    return a <= s < b


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    path = args[0]
    doc, c = load(path)
    m, tr = doc['meta'], doc['track']
    n = len(c['t'])
    full = m.get('fullAngle', 0.72)
    lo, hi = m.get('sweetLo', 0.45), m.get('sweetHi', 0.9)
    dev = m.get('device', {})
    fps = sorted(x for x in c['fps'] if x > 0)
    print(f"# {m.get('carName')}（{m.get('car')}） @ {m.get('trackName')}（{m.get('track')}），{m.get('laps')} 圈，对手 {m.get('rivals')}，构建 {m.get('build')}")
    print(f"  录于 {m.get('recordedAt')}，{n} 行，{c['t'][-1]:.1f} 秒真实时间 / {c['sim'][-1] - c['sim'][0]:.1f} 秒模拟时间，整体速度 {m.get('timeScale')}，结束原因 {m.get('reason')}")
    print(f"  设备 {dev.get('platform')} dpr {dev.get('dpr')} 屏幕 {dev.get('screen')} 视口 {dev.get('viewport')}；UA {str(dev.get('ua'))[:90]}")
    if fps:
        print(f"  帧率：中位 {fps[len(fps) // 2]:.0f}，最差 5% {fps[len(fps) // 20]:.0f}")
    res = m.get('result') or {}
    if res:
        laps = ' '.join(f'{x:.2f}' for x in res.get('lapTimes', []))
        print(f"  结果：第 {res.get('position')}/{res.get('of')}，最快圈 {res.get('bestLap', 0):.2f} 秒，各圈 {laps}")
    print(f"  拉满角 {math.degrees(full):.0f}°，甜区 {lo:.0%}..{hi:.0%}")

    cs = corners(tr)
    length = tr['length']
    print(f"\n## 每个弯（{len(cs)} 个；角度是占拉满角的比例 / 度）")
    print('圈 弯  位置(米)      半径  方向  入弯 km/h  最低 km/h  最大角        拇指最大  甜区占比  出界  撞墙')
    laps = [x for x in sorted(set(int(x) for x in c['lap'])) if 1 <= x <= int(m.get('laps') or 99)]
    for lap in laps:
        rows = [i for i in range(n) if int(c['lap'][i]) == lap and c['v'][i] > 1]
        if len(rows) < 10:
            continue
        for k, cn in enumerate(cs):
            idx = [i for i in rows if inside(c['s'][i], cn['a'], cn['b'], length)]
            if len(idx) < 3:
                continue
            # Entry: the sample nearest to 10 m before the corner.
            ent_s = (cn['a'] - 10) % length
            before = [i for i in rows if inside(c['s'][i], ent_s - 15, ent_s + 1, length) or inside(c['s'][i], ent_s - 15 + length, ent_s + 1 + length, length)]
            ent = c['v'][before[-1]] if before else c['v'][idx[0]]
            vmin = min(c['v'][i] for i in idx)
            amax = max(abs(c['ang'][i]) for i in idx)
            thumb = max(abs(c['drag'][i]) if c['held'][i] else abs(c['steer'][i]) for i in idx)
            sweet = sum(1 for i in idx if lo <= abs(c['ang'][i]) <= hi) / len(idx)
            off = max(c['off'][i] for i in idx)
            hit = max(c['hit'][i] for i in idx) >= 1.1
            print(f"{lap:2d} {k + 1:2d}  {cn['a'] % length:5.0f}-{cn['b'] % length:5.0f}  {cn['r']:5.0f}  {cn['dir']}    {ent * 3.6:6.0f}     {vmin * 3.6:6.0f}    {amax:4.0%} / {math.degrees(amax * full):3.0f}°   {thumb:4.0%}     {sweet:4.0%}   {'出界' if off >= 3 else ('压线' if off >= 2 else '  - ')}  {'撞' if hit else '-'}")

    held = [i for i in range(n) if c['held'][i]]
    moving = [i for i in range(n) if c['v'][i] > 6]
    print('\n## 拇指')
    print(f"  按住时间占比 {len(held) / max(1, n):.0%}（共 {n} 行）")
    if held:
        bins = [0] * 10
        for i in held:
            bins[min(9, int(abs(c['drag'][i]) * 10))] += 1
        print('  按住时 |横拉量| 分布：')
        for b in range(10):
            share = bins[b] / len(held)
            print(f"    {b / 10:.1f}-{(b + 1) / 10:.1f}  {share:5.1%}  {'#' * round(share * 60)}")
        left = sum(1 for i in held if c['drag'][i] > 0.05) / len(held)
        right = sum(1 for i in held if c['drag'][i] < -0.05) / len(held)
        print(f"  向左 {left:.0%}，向右 {right:.0%}，接近中间 {1 - left - right:.0%}")
    elif moving:
        print('  （没有按住屏幕的记录，是脚本代开：下面是行驶中 |转向输入| 的分布）')
        bins = [0] * 10
        for i in moving:
            bins[min(9, int(abs(c['steer'][i]) * 10))] += 1
        for b in range(10):
            share = bins[b] / len(moving)
            print(f"    {b / 10:.1f}-{(b + 1) / 10:.1f}  {share:5.1%}  {'#' * round(share * 60)}")
    if moving:
        sw = sum(1 for i in moving if lo <= abs(c['ang'][i]) <= hi) / len(moving)
        over = sum(1 for i in moving if abs(c['ang'][i]) > hi) / len(moving)
        lag = [abs(c['want'][i]) - abs(c['ang'][i]) for i in moving if abs(c['want'][i]) > 0.3]
        print(f"  行驶中甩尾角在甜区 {sw:.0%}，超过甜区 {over:.0%}；目标角 > 30% 时实际角平均比目标小 {sum(lag) / max(1, len(lag)):.0%}")
        print(f"  自动刹车时间 {sum(1 for i in moving if c['ab'][i]) / len(moving):.0%}，助推时间 {sum(1 for i in moving if c['push'][i] > 0.05) / len(moving):.0%}")

    if '--csv' in args:
        out = args[args.index('--csv') + 1]
        with open(out, 'w') as f:
            f.write(','.join(doc['cols']) + '\n')
            for i in range(n):
                f.write(','.join(f'{c[k][i]:g}' for k in doc['cols']) + '\n')
        print(f'\n逐帧表格已写到 {out}')


if __name__ == '__main__':
    main()
