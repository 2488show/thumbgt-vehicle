#!/usr/bin/env python3
"""画面对比尺子：把「参考帧」和「我们的截图」放在同一把尺子上量，输出客观差距。

用法：
  python3 -I tools/art/compare.py <参考.jpg> <我们.jpg> [--out 对比图.jpg] [--json]
  python3 -I tools/art/compare.py --pairs pairs.txt [--out-dir .tmp/art]   # 每行：参考路径 我们路径 [名字]

量的是「画风」而不是「构图」（机位不可能完全一样），所以全部是统计量，不做逐像素相减：
  色调   meanLab        画面平均颜色（L 亮度 0–100，a 绿–红，b 蓝–黄）
         dE             两张平均色的色差 ΔE（<3 很接近，>10 明显不同）
  分布   histL/histA/histB  亮度和两个色度通道的分布距离（Wasserstein，越小越像）
  对比   contrast       亮度标准差（参考视频普遍比我们柔）
         shadowL/highL  第 5 / 95 百分位亮度（暗部有没有压黑、高光有没有溢出）
  饱和   chroma         平均彩度
  质感   sharp          拉普拉斯方差，越大越锐（参考视频带景深和压缩，比我们软）
         edges          边缘像素占比（画面「碎」不「碎」）
         blurFar        画面上半部分（远处）锐度 / 下半部分锐度：参考有景深，这个比值偏小
  空气   hazeTop        上半部分平均 L 减下半部分平均 L（远处被雾抬亮的程度）
         topBlue        上半部分 b 通道均值（远处偏蓝的程度，负数越大越蓝）
  总分   score          把以上差距按权重合成的一个 0–100 分（100 = 统计上无法区分），只用来看趋势

会自动裁掉参考帧四周 6% 和右上角的播放器按钮 / 水印区域，我们的截图会裁掉顶部和底部 HUD 区（竖屏 14%/22%，横屏 8%/8%）。
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np
from scipy.stats import wasserstein_distance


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
    # 统一到短边 360，避免分辨率差别影响锐度统计
    h, w = img.shape[:2]
    s = 360 / min(h, w)
    img = cv2.resize(img, (max(1, int(w * s)), max(1, int(h * s))), interpolation=cv2.INTER_AREA)
    return img


def stats(img):
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    L = lab[..., 0] * (100 / 255)
    a = lab[..., 1] - 128
    b = lab[..., 2] - 128
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    lap = cv2.Laplacian(gray, cv2.CV_32F)
    h = img.shape[0]
    top, bottom = slice(0, h // 2), slice(h // 2, h)
    edges = cv2.Canny(gray, 60, 140)
    sharp_top = float(lap[top].var())
    sharp_bot = float(lap[bottom].var()) or 1.0
    return {
        "meanLab": [round(float(L.mean()), 1), round(float(a.mean()), 1), round(float(b.mean()), 1)],
        "contrast": round(float(L.std()), 1),
        "shadowL": round(float(np.percentile(L, 5)), 1),
        "highL": round(float(np.percentile(L, 95)), 1),
        "chroma": round(float(np.sqrt(a * a + b * b).mean()), 1),
        "sharp": round(float(lap.var()), 0),
        "edges": round(float((edges > 0).mean()), 3),
        "blurFar": round(sharp_top / sharp_bot, 2),
        "hazeTop": round(float(L[top].mean() - L[bottom].mean()), 1),
        "topBlue": round(float(b[top].mean()), 1),
        "_L": L.ravel()[::7], "_a": a.ravel()[::7], "_b": b.ravel()[::7],
    }


def compare(ref_path, our_path):
    r, o = stats(load(ref_path, True)), stats(load(our_path, False))
    d = {}
    d["dE"] = round(float(np.linalg.norm(np.array(r["meanLab"]) - np.array(o["meanLab"]))), 1)
    for k, ch in (("histL", "_L"), ("histA", "_a"), ("histB", "_b")):
        d[k] = round(float(wasserstein_distance(r[ch], o[ch])), 2)
    for k in ("contrast", "shadowL", "highL", "chroma", "hazeTop", "topBlue"):
        d[k] = round(o[k] - r[k], 1)
    d["sharpRatio"] = round(o["sharp"] / max(r["sharp"], 1), 2)
    d["edgesRatio"] = round(o["edges"] / max(r["edges"], 1e-4), 2)
    d["blurFar"] = round(o["blurFar"] - r["blurFar"], 2)
    # 总分：每项差距归一化后加权，100 分 = 无差别
    pen = (
        d["dE"] / 15 * 20
        + (d["histL"] / 12 + d["histA"] / 6 + d["histB"] / 6) / 3 * 20
        + min(abs(d["contrast"]) / 10, 1) * 12
        + min(abs(d["chroma"]) / 10, 1) * 10
        + min(abs(np.log(max(d["sharpRatio"], 1e-3))) / 1.5, 1) * 14
        + min(abs(np.log(max(d["edgesRatio"], 1e-3))) / 1.2, 1) * 8
        + min(abs(d["hazeTop"]) / 15, 1) * 8
        + min(abs(d["blurFar"]) / 0.8, 1) * 8
    )
    d["score"] = round(max(0.0, 100 - pen), 1)
    clean = lambda s: {k: v for k, v in s.items() if not k.startswith("_")}
    return {"ref": clean(r), "ours": clean(o), "diff": d}


def side_by_side(ref_path, our_path, out, res):
    a = cv2.imread(ref_path)
    b = cv2.imread(our_path)
    H = 448
    a = cv2.resize(a, (int(a.shape[1] * H / a.shape[0]), H))
    b = cv2.resize(b, (int(b.shape[1] * H / b.shape[0]), H))
    bar = np.full((H, 8, 3), 255, np.uint8)
    img = np.hstack([a, bar, b])
    d = res["diff"]
    txt = f"score {d['score']}  dE {d['dE']}  contrast {d['contrast']:+}  chroma {d['chroma']:+}  sharp x{d['sharpRatio']}  haze {d['hazeTop']:+}"
    cv2.rectangle(img, (0, 0), (img.shape[1], 26), (20, 20, 20), -1)
    cv2.putText(img, txt, (8, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
    cv2.imwrite(out, img, [cv2.IMWRITE_JPEG_QUALITY, 85])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ref", nargs="?")
    ap.add_argument("ours", nargs="?")
    ap.add_argument("--pairs")
    ap.add_argument("--out")
    ap.add_argument("--out-dir")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    rows = []
    if a.pairs:
        for line in open(a.pairs, encoding="utf-8"):
            p = line.split()
            if len(p) >= 2:
                rows.append((p[0], p[1], p[2] if len(p) > 2 else os.path.basename(p[1])))
    elif a.ref and a.ours:
        rows.append((a.ref, a.ours, os.path.basename(a.ours)))
    else:
        ap.error("给两张图，或者 --pairs 文件")
    results = []
    for ref, ours, name in rows:
        res = compare(ref, ours)
        res["name"] = name
        results.append(res)
        if a.out and len(rows) == 1:
            side_by_side(ref, ours, a.out, res)
        if a.out_dir:
            os.makedirs(a.out_dir, exist_ok=True)
            side_by_side(ref, ours, os.path.join(a.out_dir, f"cmp-{name}.jpg"), res)
    if a.json:
        print(json.dumps(results, ensure_ascii=False, indent=1))
    else:
        print(f"{'名字':<14}{'总分':>6}{'色差':>6}{'对比':>7}{'彩度':>7}{'锐度倍':>7}{'边缘倍':>7}{'远处雾':>7}{'景深':>7}")
        for r in results:
            d = r["diff"]
            print(f"{r['name']:<16}{d['score']:>6}{d['dE']:>6}{d['contrast']:>+7}{d['chroma']:>+7}{d['sharpRatio']:>7}{d['edgesRatio']:>7}{d['hazeTop']:>+7}{d['blurFar']:>+7}")
        print(f"平均总分 {np.mean([r['diff']['score'] for r in results]):.1f}")


if __name__ == "__main__":
    main()
