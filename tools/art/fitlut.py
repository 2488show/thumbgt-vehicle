#!/usr/bin/env python3
"""调色查找表拟合：用「我们的截图 ↔ 参考帧」的颜色分布拟合一张 3D 颜色查找表（[镜头] 第 7 轮）。

用法：
  python3 -I tools/art/fitlut.py --name autumn --ours a.jpg b.jpg ... --refs docs/参考/v003.0.jpg ... \
      [--out public/assets/lut/autumn.png] [--size 32] [--preview .tmp/lut-autumn.jpg] [--curve 0.7] [--mkl 1.0]
  python3 -I tools/art/fitlut.py --identity --out public/assets/lut/autumn.png      # 写一张不改色的查找表

方法（颜色分布迁移，全在 CIE Lab 里做，结果是光滑的，不会出色块）：
  1. MKL 线性变换（Monge–Kantorovich）：把我们像素的 Lab 均值 / 协方差整体搬到参考的均值 / 协方差
     （T = Σs^-½ (Σs^½ Σt Σs^½)^½ Σs^-½，最小位移的线性映射，保持颜色之间的相对关系）；
  2. 逐通道曲线：MKL 之后再对 L、a、b 各做一次分位数匹配（64 个分位点、平滑、斜率限制在 0.4–2.5），
     按 --curve 混合（只修线性变换修不到的地方：暗部 / 高光的形状）；
  3. 把 size³ 个网格点（显示空间 sRGB）按上面两步变换，写成 PNG 横条：x = r + b × size，y = g（第 0 行在上），
     运行时 Post.ts 合成里两次线性取样 + 沿 b 插值。

输入要求：
  - 我们的截图要在**关掉查找表、颗粒、暗角**之后拍（`__lens.on.lut = __lens.on.grain = __lens.on.vig = false`），
    这样拟合的是「调色之后 → 参考」，运行时查找表放在调色之后、暗角之前，不会重复调色。
  - 参考帧多选几张同一生态区的（不只是尺子用的那几张），防止拟合到某一张构图上。
  裁剪：参考帧裁掉四周 6% 和右边 10%（播放器按钮、水印），我们的截图裁掉顶部 / 底部 HUD（和 compare.py 一致）。
"""
import argparse
import os
import sys

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter


def load(path, is_ref):
    img = cv2.imread(path, cv2.IMREAD_COLOR)
    if img is None:
        sys.exit(f"读不到图片：{path}")
    h, w = img.shape[:2]
    if is_ref:
        m = 0.06
        img = img[int(h * m):int(h * (1 - m)), int(w * m):int(w * (1 - 0.1))]
    else:
        top, bot = (0.14, 0.22) if h > w else (0.08, 0.08)
        img = img[int(h * top):int(h * (1 - bot)), :]
    h, w = img.shape[:2]
    s = 240 / min(h, w)
    img = cv2.resize(img, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA)
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    return rgb.reshape(-1, 3)


def to_lab(rgb):
    return cv2.cvtColor(rgb.reshape(-1, 1, 3).astype(np.float32), cv2.COLOR_RGB2LAB).reshape(-1, 3)


def to_rgb(lab):
    return cv2.cvtColor(lab.reshape(-1, 1, 3).astype(np.float32), cv2.COLOR_LAB2RGB).reshape(-1, 3)


def sqrtm_psd(m):
    w, v = np.linalg.eigh(m)
    w = np.clip(w, 1e-6, None)
    return (v * np.sqrt(w)) @ v.T


def mkl(src, dst):
    """最小位移线性映射：返回 (T, mu_s, mu_t)，x' = T (x - mu_s) + mu_t。"""
    mu_s, mu_t = src.mean(0), dst.mean(0)
    cs = np.cov(src.T) + np.eye(3) * 1e-3
    ct = np.cov(dst.T) + np.eye(3) * 1e-3
    a = sqrtm_psd(cs)
    a_inv = np.linalg.inv(a)
    c = sqrtm_psd(a @ ct @ a)
    t = a_inv @ c @ a_inv
    return t, mu_s, mu_t


def lock_hue(t):
    """把 a、b 两个色度通道之间的那一块换成等比缩放（行列式开方），保留亮度和色度之间的耦合（暗部偏冷、亮部偏暖）：
    整体只做「色偏 + 彩度缩放 + 分区色调」，不会把红色转成橙色（MKL 的斜向拉伸会转色相）。"""
    t = t.copy()
    blk = t[1:, 1:]
    k = np.sqrt(max(np.linalg.det(blk), 1e-6))
    t[1:, 1:] = np.eye(2) * k
    return t


def quantile_curve(src, dst, n=64, lo=0.4, hi=2.5):
    """一维分位数匹配曲线（平滑、单调、斜率受限），返回 (xs, ys) 供 np.interp。"""
    qs = np.linspace(0.005, 0.995, n)
    xs = np.quantile(src, qs)
    ys = np.quantile(dst, qs)
    # 去掉重复的 x（平坦区）
    keep = np.concatenate([[True], np.diff(xs) > 1e-4])
    xs, ys = xs[keep], ys[keep]
    # 平滑（3 点移动平均两遍）
    for _ in range(2):
        ys = np.convolve(np.pad(ys, 1, mode="edge"), np.ones(3) / 3, mode="valid")
    # 斜率限制 + 单调
    out = [ys[0]]
    for i in range(1, len(xs)):
        dx = xs[i] - xs[i - 1]
        dy = np.clip(ys[i] - out[-1], lo * dx, hi * dx)
        out.append(out[-1] + dy)
    ys = np.array(out)
    # 整体平移让曲线的中位数对齐（斜率限制会累积偏移）
    mid = len(xs) // 2
    ys += np.quantile(dst, qs[keep][mid]) - ys[mid]
    return xs, ys


def apply_curve(x, curve):
    xs, ys = curve
    y = np.interp(x, xs, ys)
    # 两端按端点斜率外推，避免截断成平台
    lo_s = (ys[1] - ys[0]) / max(xs[1] - xs[0], 1e-4)
    hi_s = (ys[-1] - ys[-2]) / max(xs[-1] - xs[-2], 1e-4)
    y = np.where(x < xs[0], ys[0] + (x - xs[0]) * lo_s, y)
    y = np.where(x > xs[-1], ys[-1] + (x - xs[-1]) * hi_s, y)
    return y


class Fit:
    def __init__(self, ours_rgb, refs_rgb, mkl_k=1.0, curve_k=0.7, hue_lock=True):
        s = to_lab(ours_rgb)
        t = to_lab(refs_rgb)
        self.t, self.mu_s, self.mu_t = mkl(s, t)
        if hue_lock:
            self.t = lock_hue(self.t)
        self.mkl_k = mkl_k
        s1 = self.lin(s)
        # 曲线只修亮度；色度通道（a、b）的曲线也会转色相，只在 --curve-ab 时用。
        self.curves = [quantile_curve(s1[:, i], t[:, i]) for i in range(3)]
        self.curve_ab = 0.0
        self.curve_k = curve_k

    def lin(self, lab):
        y = (lab - self.mu_s) @ self.t.T + self.mu_t
        return lab + (y - lab) * self.mkl_k

    def __call__(self, rgb):
        lab = self.lin(to_lab(rgb))
        out = lab.copy()
        for i in range(3):
            k = self.curve_k if i == 0 else self.curve_k * self.curve_ab
            out[:, i] = lab[:, i] + (apply_curve(lab[:, i], self.curves[i]) - lab[:, i]) * k
        out[:, 0] = np.clip(out[:, 0], 0, 100)
        return np.clip(to_rgb(out), 0, 1)


def grid(size):
    v = (np.arange(size) / (size - 1)).astype(np.float32)
    # 横条：行 g，列 b*size + r
    g, b, r = np.meshgrid(v, v, v, indexing="ij")
    return np.stack([r, g, b], -1).reshape(-1, 3)  # 顺序：g 主序，然后 b，然后 r


def write_lut(path, rgb, size):
    img = rgb.reshape(size, size, size, 3)  # [g][b][r]
    img = img.reshape(size, size * size, 3)  # 行 g，列 b*size + r
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    out = np.clip(np.round(img * 255), 0, 255).astype(np.uint8)
    cv2.imwrite(path, cv2.cvtColor(out, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_PNG_COMPRESSION, 9])


def lut_apply(lut, size, rgb):
    """按运行时的方式（三线性）查表，预览和检查用的是真正写出去的那张表。"""
    c = lut.reshape(size, size, size, 3)  # [g][b][r]
    x = np.clip(rgb, 0, 1) * (size - 1)
    i0 = np.floor(x).astype(int)
    i1 = np.minimum(i0 + 1, size - 1)
    f = x - i0
    out = np.zeros_like(rgb)
    for dr in (0, 1):
        for dg in (0, 1):
            for db in (0, 1):
                ir = i1[:, 0] if dr else i0[:, 0]
                ig = i1[:, 1] if dg else i0[:, 1]
                ib = i1[:, 2] if db else i0[:, 2]
                w = (f[:, 0] if dr else 1 - f[:, 0]) * (f[:, 1] if dg else 1 - f[:, 1]) * (f[:, 2] if db else 1 - f[:, 2])
                out += c[ig, ib, ir] * w[:, None]
    return out


def smoothness(rgb, size):
    """相邻网格点之间的最大跳变（0–1），太大说明有色块。"""
    c = rgb.reshape(size, size, size, 3)
    d = max(np.abs(np.diff(c, axis=a)).max() for a in range(3))
    return float(d)


def preview(fit, ours_paths, refs_paths, out):
    rows = []
    for p in ours_paths[:4]:
        img = cv2.imread(p)
        h = 220
        img = cv2.resize(img, (int(img.shape[1] * h / img.shape[0]), h))
        rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        after = fit(rgb.reshape(-1, 3)).reshape(rgb.shape)
        after = cv2.cvtColor((after * 255).astype(np.uint8), cv2.COLOR_RGB2BGR)
        rows.append(np.hstack([img, np.full((h, 6, 3), 255, np.uint8), after]))
    w = max(r.shape[1] for r in rows)
    rows = [np.pad(r, ((0, 6), (0, w - r.shape[1]), (0, 0)), constant_values=255) for r in rows]
    refs = []
    for p in refs_paths[:4]:
        img = cv2.imread(p)
        refs.append(cv2.resize(img, (int(w / 4), int(w / 4 * img.shape[0] / img.shape[1]))))
    strip = np.hstack(refs)
    strip = np.pad(strip, ((0, 0), (0, w - strip.shape[1]), (0, 0)), constant_values=255)
    cv2.imwrite(out, np.vstack(rows + [strip]), [cv2.IMWRITE_JPEG_QUALITY, 85])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", default="lut")
    ap.add_argument("--ours", nargs="*", default=[])
    ap.add_argument("--refs", nargs="*", default=[])
    ap.add_argument("--out")
    ap.add_argument("--size", type=int, default=32)
    ap.add_argument("--mkl", type=float, default=1.0, help="MKL 线性变换的强度 0..1")
    ap.add_argument("--curve", type=float, default=0.7, help="逐通道曲线的强度 0..1")
    ap.add_argument("--preview")
    ap.add_argument("--smooth", type=float, default=0.8, help="网格三维高斯平滑（格），0 = 不平滑")
    ap.add_argument("--no-hue-lock", action="store_true", help="不锁色相（MKL 的 a、b 斜向拉伸会转色相）")
    ap.add_argument("--curve-ab", type=float, default=0.0, help="色度通道的分位数曲线强度（乘 --curve）")
    ap.add_argument("--identity", action="store_true")
    a = ap.parse_args()
    out = a.out or f"public/assets/lut/{a.name}.png"
    g = grid(a.size)
    if a.identity:
        write_lut(out, g, a.size)
        print(f"写好不改色的查找表 {out}")
        return
    if not a.ours or not a.refs:
        ap.error("要 --ours 和 --refs")
    ours = np.concatenate([load(p, False) for p in a.ours])
    refs = np.concatenate([load(p, True) for p in a.refs])
    fit = Fit(ours, refs, a.mkl, a.curve, not a.no_hue_lock)
    fit.curve_ab = a.curve_ab
    lut = fit(g)
    # 网格上再做一次很轻的三维高斯平滑：Lab → RGB 超出色域被截断的地方（很亮很饱和的角落）不会有折痕。
    if a.smooth > 0:
        c = lut.reshape(a.size, a.size, a.size, 3)
        c = np.stack([gaussian_filter(c[..., i], a.smooth, mode="nearest") for i in range(3)], -1)
        lut = c.reshape(-1, 3)
    write_lut(out, lut, a.size)
    sm = smoothness(lut, a.size)
    applied = lut_apply(lut, a.size, ours)
    lab_o, lab_r, lab_f = to_lab(ours).mean(0), to_lab(refs).mean(0), to_lab(applied).mean(0)
    print(f"{a.name}: 我们 {len(ours)} 像素 / 参考 {len(refs)} 像素；写到 {out}（{a.size}³）")
    print(f"  平均 Lab：我们 {np.round(lab_o, 1)} → 拟合后 {np.round(lab_f, 1)}，参考 {np.round(lab_r, 1)}")
    print(f"  亮度标准差：我们 {to_lab(ours)[:, 0].std():.1f} → {to_lab(applied)[:, 0].std():.1f}，参考 {to_lab(refs)[:, 0].std():.1f}")
    print(f"  相邻网格最大跳变 {sm:.3f}（< 0.12 算平滑）")
    if a.preview:
        bake = lambda rgb: lut_apply(lut, a.size, rgb)
        preview(bake, a.ours, a.refs, a.preview)
        print(f"  预览 {a.preview}")


if __name__ == "__main__":
    main()
