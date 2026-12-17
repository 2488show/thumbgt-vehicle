#!/usr/bin/env python3
"""[性能 9] 「画面不变」检查：两组截图逐像素比（PSNR、SSIM），输出每张的数值和差异热图。

用法：
  python3 -I tools/art/imgdiff.py <改前目录> <改后目录> [--out <差异图目录>] [--min-ssim 0.98]

- 两个目录里同名的 .png 一一比较（bench.mjs shots 截的图）。
- PSNR：全图 RGB，单位 dB（∞ = 完全一样）。
- SSIM：亮度通道（BT.601），11×11 高斯窗 σ = 1.5（Wang 2004 的标准做法），取全图平均。
- 差异图：|改后 − 改前| × 8（看得清细小差别），和两张原图并排存成 <名字>-diff.jpg。
- 任一张 SSIM 低于门槛时退出码 1。
"""
import argparse
import os
import sys

import cv2
import numpy as np


def ssim(a, b):
    a = a.astype(np.float64)
    b = b.astype(np.float64)
    c1 = (0.01 * 255) ** 2
    c2 = (0.03 * 255) ** 2
    blur = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)
    mu_a, mu_b = blur(a), blur(b)
    saa = blur(a * a) - mu_a * mu_a
    sbb = blur(b * b) - mu_b * mu_b
    sab = blur(a * b) - mu_a * mu_b
    m = ((2 * mu_a * mu_b + c1) * (2 * sab + c2)) / ((mu_a ** 2 + mu_b ** 2 + c1) * (saa + sbb + c2))
    return float(m[5:-5, 5:-5].mean())


def psnr(a, b):
    mse = np.mean((a.astype(np.float64) - b.astype(np.float64)) ** 2)
    return float('inf') if mse == 0 else 10 * np.log10(255 ** 2 / mse)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('base')
    ap.add_argument('new')
    ap.add_argument('--out')
    ap.add_argument('--min-ssim', type=float, default=0.98)
    a = ap.parse_args()
    names = sorted(f for f in os.listdir(a.base) if f.endswith('.png') and os.path.exists(os.path.join(a.new, f)))
    if not names:
        sys.exit('没有同名截图')
    if a.out:
        os.makedirs(a.out, exist_ok=True)
    bad = 0
    print(f"{'名字':<24}{'PSNR dB':>9}{'SSIM':>8}{'差>8 的像素':>12}{'最大差':>7}")
    for n in names:
        x = cv2.imread(os.path.join(a.base, n))
        y = cv2.imread(os.path.join(a.new, n))
        if x.shape != y.shape:
            print(f'{n:<24} 尺寸不同 {x.shape} {y.shape}')
            bad += 1
            continue
        gx = cv2.cvtColor(x, cv2.COLOR_BGR2GRAY)
        gy = cv2.cvtColor(y, cv2.COLOR_BGR2GRAY)
        s = ssim(gx, gy)
        p = psnr(x, y)
        d = np.abs(x.astype(np.int16) - y.astype(np.int16)).max(axis=2)
        big = float((d > 8).mean() * 100)
        flag = '' if s >= a.min_ssim else '  ← 低于门槛'
        bad += s < a.min_ssim
        print(f'{n[:-4]:<24}{p:>9.2f}{s:>8.4f}{big:>11.3f}%{int(d.max()):>7}{flag}')
        if a.out:
            heat = np.clip(d * 8, 0, 255).astype(np.uint8)
            heat = cv2.applyColorMap(heat, cv2.COLORMAP_INFERNO)
            cv2.imwrite(os.path.join(a.out, n[:-4] + '-diff.jpg'), np.hstack([x, y, heat]), [cv2.IMWRITE_JPEG_QUALITY, 85])
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
