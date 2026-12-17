#!/bin/bash
# 报告 9：音频降码率（原文件 44.1 kHz 单声道 192 kbps / 领航员 160 kbps）→ 音效 96 kbps、领航员 64 kbps，仍是 44.1 kHz 单声道 mp3。
# 用法：tools/perf/reencode-audio.sh <原始目录> <输出目录>   频谱对比：python3 tools/perf/audio_spec.py <原始目录> <输出目录> --radio
set -eu
src=$1; out=$2; mkdir -p "$out"
for f in "$src"/*.mp3; do
  n=$(basename "$f")
  case "$n" in
    cd_*) b=64k ;;                   # 领航员：游戏里还要过 300–3400 Hz 无线电带通
    shift_*) cp "$f" "$out/$n"; continue ;; # 换挡咔嗒：16 kHz 以上有 -40 dB 的瞬态，128k 也会切掉；文件小（每个 8 KB），原样保留
    wall_scrape_*) b=128k ;;         # 16 kHz 以上还有 -42 dB 左右的“空气感”，96k 会切掉
    *) b=96k ;;
  esac
  ffmpeg -v error -y -i "$f" -map_metadata -1 -ac 1 -ar 44100 -c:a libmp3lame -b:a $b "$out/$n"
done
