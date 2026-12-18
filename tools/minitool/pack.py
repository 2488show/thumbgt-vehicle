"""小红书小工具打包：在 `npx vite build --mode minitool` 之后运行（python3 tools/minitool/pack.py）。

- 把 public/assets 里游戏真正加载的贴图（tex/*.webp|png）和调色表（lut/*.png）拷进 dist-mini/assets
- 音频（public/assets/audio/*.mp3）转成 base64 写进 dist-mini/assets/audio/audio-data.js（容器不许 fetch）
- 打成 thumb-gt-minitool.zip：index.html 在压缩包根目录，只含规范允许的文件类型
"""
import base64, json, pathlib, shutil, sys, zipfile

root = pathlib.Path(__file__).resolve().parents[2]
dist = root / 'dist-mini'
pub = root / 'public' / 'assets'
if not (dist / 'index.html').exists():
    sys.exit('先运行：npx vite build --mode minitool')

for sub, exts in (('tex', {'.webp', '.png'}), ('lut', {'.png'})):
    out = dist / 'assets' / sub
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for f in sorted((pub / sub).iterdir()):
        if f.suffix.lower() in exts:
            shutil.copy2(f, out / f.name)

audio_dir = pub / 'audio'
files = json.loads((audio_dir / 'manifest.json').read_text())['files']
packed = {f: base64.b64encode((audio_dir / f).read_bytes()).decode('ascii') for f in files if (audio_dir / f).exists()}
out = dist / 'assets' / 'audio'
if out.exists():
    shutil.rmtree(out)
out.mkdir(parents=True)
# 「静音键也出声」用的一段 0.1 秒静音（和 Sound.ts 网页版现场生成的 data: 地址同样的字节）
n = 4410
wav = bytearray(b'RIFF' + (36 + n).to_bytes(4, 'little') + b'WAVEfmt ' + (16).to_bytes(4, 'little') + (1).to_bytes(2, 'little')
                + (1).to_bytes(2, 'little') + (44100).to_bytes(4, 'little') + (44100).to_bytes(4, 'little') + (1).to_bytes(2, 'little')
                + (8).to_bytes(2, 'little') + b'data' + n.to_bytes(4, 'little')) + bytes([128]) * n
(out / 'silence.wav').write_bytes(bytes(wav))
(out / 'audio-data.js').write_text(
    '/* 拇指 GT 音效与领航员语音（mp3，base64）。来源与许可见项目 docs/素材来源.md。 */\n'
    'window.__THUMBGT_AUDIO__=' + json.dumps(packed, ensure_ascii=True, separators=(',', ':')) + ';\n'
)

ALLOWED = {'.html', '.css', '.js', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.woff', '.woff2', '.json', '.mp3', '.m4a', '.aac', '.wav', '.mp4'}
zpath = root / 'thumb-gt-minitool.zip'
if zpath.exists():
    zpath.unlink()
n = 0
with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for f in sorted(dist.rglob('*')):
        if not f.is_file():
            continue
        rel = f.relative_to(dist).as_posix()
        if f.suffix.lower() not in ALLOWED or f.name.startswith('.') or rel.endswith('.map'):
            sys.exit(f'不允许的文件：{rel}')
        z.write(f, rel)
        n += 1
print(f'{zpath.name}: {n} 个文件，{zpath.stat().st_size / 1024 / 1024:.2f} MiB，音频 {len(packed)} 个')
