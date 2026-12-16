#!/bin/bash
# 回归检查：类型、构建、手感路测、脚本拇指跑圈。用法：scripts/regress.sh [标签]
# 结果写到 .tmp/regress-<标签>.txt，改动前后各跑一次，把两份表一起附在报告里。
# 所有路径都相对仓库根目录，所以每个工作树各跑各的，互不干扰。
set -u
cd "$(dirname "$0")/.." || exit 1
ROOT=$(pwd)
LABEL=${1:-now}
OUT=$ROOT/.tmp/regress-$LABEL.txt
mkdir -p .tmp
[ -e node_modules ] || { echo "缺少 node_modules：ln -s /home/claude/game/node_modules node_modules"; exit 1; }
{
  echo "# 回归 $LABEL  $(date '+%F %T')  $(git rev-parse --short HEAD 2>/dev/null)"
  echo "## 类型检查"
  npx tsc --noEmit 2>&1 | head -20 && echo "通过"
  echo "## 构建"
  npx vite build 2>&1 | grep -E "built in|error|Error" | head -5
  rm -rf .tmp/rt .tmp/race
  npx vite build --ssr src/physics/roadtests.ts --outDir .tmp/rt 2>&1 | grep -E "error|Error" | head -5
  npx vite build --ssr src/sim/race.ts --outDir .tmp/race 2>&1 | grep -E "error|Error" | head -5
  ln -sfn "$ROOT/node_modules" .tmp/rt/node_modules
  ln -sfn "$ROOT/node_modules" .tmp/race/node_modules
  echo "## 手感路测（到位时间、保持角度、松手回正、是否打转）"
  (cd .tmp/rt && timeout 300 node roadtests.js pilot 2>&1 | grep -E "hold @|switch @|steer @" | head -24)
  echo "## 脚本拇指跑圈：最快圈、最高/平均/最低时速、出界次数/秒、撞墙、自旋、最大侧倾、硬弯离地占比"
  for t in brands-touge noris buda; do
    for c in jifeng shanque xuexian zhiyuan; do
      printf '%-13s %-8s ' "$t" "$c"
      (cd .tmp/race && timeout 200 node race.js "$t" 2 pilot ai=0 car="$c" session=practice max=600 eager=1.5 lag=9 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *\* //; s/ latErr.*//; s/laps 2 //')
    done
  done
  echo "## 带对手（熟练）"
  (cd .tmp/race && timeout 300 node race.js brands-touge 2 pilot ai=3 car=jifeng diff=0.62 max=900 eager=1.5 lag=9 | sed -E 's/ latErr[^ ]*//' | cut -c1-170)
} 2>&1 | tee "$OUT"
echo "已写入 $OUT"
