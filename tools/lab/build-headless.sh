#!/bin/bash
# 把 src/lab/<名字>.ts 以 SSR 方式打成 node 可跑的脚本：bash tools/lab/build-headless.sh probe  → .tmp/lab-h/probe/probe.js
set -e
cd "$(dirname "$0")/../.."
npx vite build --ssr "src/lab/$1.ts" --outDir .tmp/lab-h/$1 --logLevel error
