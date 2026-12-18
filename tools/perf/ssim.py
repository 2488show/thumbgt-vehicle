"""SSIM 对比两组截图：python3 tools/perf/ssim.py <目录A> <目录B> [差异图输出目录] [--grain]
--grain：先做 σ=1.5 像素的高斯模糊再比（去掉胶片颗粒：颗粒的随机相位按帧号走，两次截图帧号不同）。"""
import sys, os, glob
import numpy as np
from PIL import Image
from skimage.metrics import structural_similarity as ssim
args = [x for x in sys.argv[1:] if not x.startswith('--')]
grain = '--grain' in sys.argv
a, b = args[0], args[1]
out = args[2] if len(args) > 2 else None
if out: os.makedirs(out, exist_ok=True)
for f in sorted(glob.glob(os.path.join(a, '*.png'))):
    n = os.path.basename(f); g = os.path.join(b, n)
    if not os.path.exists(g): print(f'{n:28s} 缺'); continue
    x = np.asarray(Image.open(f).convert('RGB')).astype(np.float64); y = np.asarray(Image.open(g).convert('RGB')).astype(np.float64)
    if grain:
        from scipy.ndimage import gaussian_filter
        x = gaussian_filter(x, (1.5, 1.5, 0)); y = gaussian_filter(y, (1.5, 1.5, 0))
    s, m = ssim(x, y, channel_axis=2, data_range=255, full=True)
    d = np.abs(x - y).max(axis=2)
    print(f'{n:28s} SSIM {s:.4f}  最大像素差 {int(d.max()):3d}  差>8 的像素 {100 * (d > 8).mean():5.2f}%  平均差 {d.mean():.2f}')
    if out: Image.fromarray(np.clip(d * 4, 0, 255).astype(np.uint8)).save(os.path.join(out, n))
