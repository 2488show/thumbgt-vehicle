"""实验报告「解说版」剪辑：只用双框实验画面（不用全屏标题卡、结论卡），按口播稿分段，
输出无声视频、字幕（SRT）和口播稿（Markdown）。

用法：python3 tools/lab/narrated_cut.py <帧目录> <输出目录>
帧目录是 tools/lab/record.mjs 录出的 frames/%05d.jpg（30 fps）；分段起止帧取自 window.__lab.segments。
口播按每秒约 4.2 个汉字估算时长，配音完成后如有偏差，按实际音频微调各段时长即可。
"""
import pathlib
import subprocess
import sys

FRAMES = pathlib.Path(sys.argv[1])
OUT = pathlib.Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
TMP = OUT / 'pieces'
TMP.mkdir(exist_ok=True)
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
FPS = 30

# 每个实验“运行”段的起止帧（来自 window.__lab.segments）
RUN = {
    'E1': (210, 151), 'E2': (736, 136), 'E3': (1247, 256), 'E4': (1878, 181),
    'E5': (2434, 166), 'E6': (2975, 271), 'E7': (3621, 361),
}

# 段落：(名称, 画面片段列表, 口播, 叠字)。画面片段：('run', 实验, 起始秒, 结束秒, 倍速) 或 ('hold', 实验, 秒数)
PIECES = [
    ('开场', [('run', 'E6', 0.0, 5.0, 0.5)],
     '同一段输入，两种车辆物理。左边是网页游戏最常用的射线车，右边是拇指GT车辆引擎。',
     None),
    ('方法', [('run', 'E7', 0.0, 12.0, 1.0)],
     '接下来七组实验，每组只改一个参数。同一台车，同一块场地，同一份逐帧输入。左边是对照组，右边是实验组。',
     None),
    ('E1 辅助强度', [('run', 'E1', 0, 5.03, 1.0), ('run', 'E1', 0, 5.03, 0.5), ('hold', 'E1', 5.0)],
     '实验一，辅助强度。左边辅助为零，侧向力全靠轮胎；右边辅助拉满，由拇指手感接管。辅助产生的力同样落在四个轮胎上，同样受抓地力限制。平均侧偏角从十七点八度降到十三点二度。',
     '平均侧偏角  17.8° → 13.2°'),
    ('E2 防抱死', [('run', 'E2', 0, 4.53, 1.0), ('run', 'E2', 0, 4.53, 0.5), ('hold', 'E2', 3.0)],
     '实验二，防抱死。时速一百公里急刹。左边关闭ABS，车轮抱死将近两秒；右边打开，车轮没有抱死，刹车的同时还能打方向，多避让出四米。',
     '车轮抱死  1.87 s → 0 s    避让位移  −0.3 m → 4.2 m'),
    ('E3 牵引力控制', [('run', 'E3', 0, 8.53, 1.0), ('hold', 'E3', 4.5)],
     '实验三，牵引力控制。雪地全油门起步。打开TC以后，驱动轮不再白白空转，零到六十公里从七点一秒缩短到六点二秒。',
     '0–60 km/h  7.10 s → 6.19 s'),
    ('E4 路面', [('run', 'E4', 0, 6.03, 1.0), ('run', 'E4', 0, 6.03, 0.5), ('hold', 'E4', 3.0)],
     '实验四，路面。同样的速度，同样的方向。沥青上能拉出一点零四个g，压实雪地只有零点五四个g，转弯半径大了一倍。摩擦圆随路面缩小，四个轮胎各自按自己的载荷和摩擦出力。',
     '侧向加速度  1.04 g → 0.54 g    转弯半径  20 m → 42 m'),
    ('E5 差速器', [('run', 'E5', 0, 5.53, 1.0), ('run', 'E5', 0, 5.53, 0.5), ('hold', 'E5', 4.0)],
     '实验五，差速器。左轮在冰上，右轮在沥青上。开放式差速器把扭矩平分，冰上的轮子一空转，整车就没了劲；锁止式两轮同转，沥青这一侧还能出力。加速到二十公里，从三秒缩短到一点八秒。',
     '到 20 km/h  3.00 s → 1.78 s'),
    ('E6 对照射线车', [('run', 'E6', 0, 9.03, 1.0), ('run', 'E6', 1.0, 5.0, 0.5), ('hold', 'E6', 5.5)],
     '实验六，对照业界常用做法。两台车的质量、惯量、轮距、扭矩曲线和刹车力完全相同，摩擦系数校准到同样的过弯极限。同一段输入回放：射线车基本不漂，最大三度；本引擎稳住二十二度的漂移角，保持了四秒。',
     '漂移角 >15° 保持  0 s → 4.02 s    最大侧偏角  3.2° → 22.0°'),
    ('E7 确定性', [('run', 'E7', 0, 12.03, 1.0), ('hold', 'E7', 3.0)],
     '实验七，确定性。同一份输入独立跑两遍，七千二百步，每一步的状态哈希全部一致，位置差为零。回放、对拍和录像，都可以信赖。',
     '7200 步   哈希不一致 0 步   位置差 0 m'),
    ('结尾', [('run', 'E6', 1.0, 9.0, 0.5), ('hold', 'E6', 4.0)],
     '我们还拿丰田GR86做了真车对照，参数照抄规格表。加速和过弯误差在百分之五左右，刹车偏短百分之十五，这是已知限制。拇指GT车辆引擎，MIT协议开源，欢迎拿去做你的赛车游戏。',
     'GR86 真车对照   0–60 mph +3.9%   70–0 mph −15.4%   稳态圆周 −5.2%'),
]
CREDIT = '拇指 GT 车辆引擎 · MIT 开源 · 作者 Mamutijiang Saimaiti · 与 Claude（Anthropic）协作开发'


def esc(t: str) -> str:
    return t.replace('\\', '\\\\').replace(':', '\\:').replace("'", "\u2019").replace('%', '\\%')


def bar(text: str, y: int = 588, size: int = 44) -> str:
    return (f"drawbox=x=0:y={y - 18}:w=iw:h={size + 40}:color=0x1d2127@0.82:t=fill,"
            f"drawtext=fontfile={FONT}:text='{esc(text)}':fontcolor=white:fontsize={size}:expansion=none:x=(w-tw)/2:y={y}")


SLOW_TAG = (f"drawbox=x=iw-660:y=4:w=656:h=58:color=0xf5f4ef:t=fill,"
            f"drawtext=fontfile={FONT}:text='慢放 ×0.5':fontcolor=0xe8730c:fontsize=34:x=w-300:y=14")


def run(cmd):
    subprocess.run(cmd, check=True)


def encode_clip(path, clip, overlay, extra=None):
    vf = []
    if clip[0] == 'run':
        _, exp, a, b, speed = clip
        start, length = RUN[exp]
        s = start + round(a * FPS)
        n = min(round((b - a) * FPS), length - round(a * FPS))
        inp = ['-framerate', str(FPS), '-start_number', str(s), '-i', str(FRAMES / '%05d.jpg')]
        vf.append(f'trim=end_frame={n},setpts=PTS-STARTPTS')
        if speed != 1.0:
            vf.append(f'setpts={1 / speed}*PTS,fps={FPS}')
            vf.append(SLOW_TAG)
        dur = n / FPS / speed
    else:
        _, exp, sec = clip
        start, length = RUN[exp]
        inp = ['-loop', '1', '-framerate', str(FPS), '-i', str(FRAMES / f'{start + length - 1:05d}.jpg'), '-t', str(sec)]
        if overlay:
            vf.append(bar(overlay))
        if extra:
            vf.append(bar(extra, y=660, size=34))
        dur = sec
    args = ['ffmpeg', '-v', 'error', '-y', *inp]
    if vf:
        args += ['-vf', ','.join(vf)]
    args += ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', str(FPS), str(path)]
    run(args)
    return dur


def tc(t: float) -> str:
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{s:02d},{ms:03d}'


def split_lines(text: str):
    out, cur = [], ''
    for ch in text:
        cur += ch
        if ch in '，。；：' and len(cur) >= 6:
            out.append(cur.rstrip('，；：'))
            cur = ''
    if cur.strip():
        out.append(cur)
    return [s.rstrip('。') if s.endswith('。') else s for s in out]


files, srt, md = [], [], []
t = 0.0
k = 0
for name, clips, words, overlay in PIECES:
    p0 = t
    for i, c in enumerate(clips):
        f = TMP / f'{len(files):02d}.mp4'
        extra = CREDIT if name == '结尾' and c[0] == 'hold' else None
        t += encode_clip(f, c, overlay, extra)
        files.append(f)
    p1 = t
    lines = split_lines(words)
    total = sum(len(s) for s in lines)
    a, span = p0 + 0.3, (p1 - p0) - 0.6
    for s in lines:
        d = span * len(s) / total
        k += 1
        srt.append(f'{k}\n{tc(a)} --> {tc(a + d)}\n{s}\n')
        a += d
    need = len(words) / 4.2
    md.append(f'| {tc(p0)[:-4]}–{tc(p1)[:-4]} | {name} | {p1 - p0:.1f} s | {len(words)} 字（约 {need:.1f} s） | {words} |')

lst = OUT / 'list.txt'
lst.write_text(''.join(f"file '{f.resolve()}'\n" for f in files))
video = OUT / '拇指GT车辆引擎-实验报告-解说版.mp4'
run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', str(lst), '-c', 'copy', '-movflags', '+faststart', str(video)])
(OUT / '拇指GT车辆引擎-实验报告-解说版.srt').write_text('\n'.join(srt), encoding='utf-8')
(OUT / '拇指GT车辆引擎-口播稿.md').write_text(
    '# 拇指 GT 车辆引擎 · 实验报告 · 口播稿\n\n'
    f'视频总长 {t:.1f} 秒，无声；字幕时间轴按每秒约 4.2 字估算。'
    '配音语气：冷静、专业、像实验纪录片旁白，数字念清楚。'
    '各段画面时长固定，配音超出时可略加快语速，或告诉我把该段画面加长。\n\n'
    '| 时间 | 段落 | 画面时长 | 字数 | 口播 |\n| --- | --- | --- | --- | --- |\n' + '\n'.join(md) + '\n\n'
    '## 纯文本（逐段）\n\n' + '\n\n'.join(f'【{n}】{w}' for n, _, w, _ in PIECES) + '\n',
    encoding='utf-8')
print(f'{video}  {t:.1f} s')
