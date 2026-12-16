#!/bin/bash
# 重测奖牌基准：每台车在每条赛段上原地起步跑一次（脚本拇指），输出可贴进 src/race/targets.ts 的表。
set -u
cd "$(dirname "$0")/.." || exit 1
rm -rf .tmp/race && npx vite build --ssr src/sim/race.ts --outDir .tmp/race >/dev/null 2>&1
ln -sfn "$PWD/node_modules" .tmp/race/node_modules
cd .tmp/race || exit 1
TRACKS=$(node -e "import('./race.js').then(m=>console.log('@'+m.ALL_CIRCUITS.filter(c=>c.id!=='kingsmere').map(c=>c.id).join(' ')))" 2>/dev/null | grep '^@' | tr -d '@')
for t in $TRACKS; do
  printf "  '%s': { " "$t"
  for c in jifeng shanque xuexian zhiyuan fengniao chisun; do
    r=$(timeout 100 node race.js "$t" 1 pilot ai=0 car="$c" max=1500 eager=1.5 lag=9 2>&1 | tail -1 | grep -oE "best [0-9]+:[0-9.]+" | cut -d' ' -f2)
    printf "%s: %s, " "$c" "$(echo "$r" | awk -F: '{printf "%.2f", $1*60+$2}')"
  done
  echo "},"
done
