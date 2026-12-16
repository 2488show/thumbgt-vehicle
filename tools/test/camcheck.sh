#!/bin/bash
# [丙] 镜头逐帧连续性检查（无头，不开浏览器）。用法：bash tools/test/camcheck.sh [赛道] [圈数]
cd "$(dirname "$0")/../.." || exit 1
rm -rf .tmp/cam
npx vite build --ssr tools/test/camcheck.ts --outDir .tmp/cam 2>&1 | grep -E "error|Error" | head -5
ln -sfn "$(pwd)/node_modules" .tmp/cam/node_modules
T=${1:-brands-touge}; L=${2:-2}
node .tmp/cam/camcheck.js "$T" "$L"
node .tmp/cam/camcheck.js "$T" "$L" jitter
