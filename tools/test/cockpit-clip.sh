#!/bin/bash
# 车内穿模检查（无头）。用法：bash tools/test/cockpit-clip.sh [secs=75] [quick] [out=.tmp/cockpit-clip]
# 表格打到屏幕，最差的几帧写到 <out>/worst.json，再跑 node tools/test/cockpit-clip-shots.mjs 给它们截图。
cd "$(dirname "$0")/../.." || exit 1
rm -rf .tmp/cockpit-clip-build
npx vite build --ssr tools/test/cockpit-clip.ts --outDir .tmp/cockpit-clip-build 2>&1 | grep -E "error|Error" | head -5
ln -sfn "$(pwd)/node_modules" .tmp/cockpit-clip-build/node_modules
node .tmp/cockpit-clip-build/cockpit-clip.js "$@"
