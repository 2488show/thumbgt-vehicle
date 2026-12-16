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
  echo "## 调参清单"
  node tools/gen-tuning.mjs --check 2>&1 | tail -1
  echo "## 构建"
  npx vite build 2>&1 | grep -E "built in|error|Error" | head -5
  rm -rf .tmp/rt .tmp/race
  npx vite build --ssr src/physics/roadtests.ts --outDir .tmp/rt 2>&1 | grep -E "error|Error" | head -5
  npx vite build --ssr src/sim/race.ts --outDir .tmp/race 2>&1 | grep -E "error|Error" | head -5
  ln -sfn "$ROOT/node_modules" .tmp/rt/node_modules
  ln -sfn "$ROOT/node_modules" .tmp/race/node_modules
  echo "## 手感路测（到位时间、保持角度、松手回正、是否打转；碰到试验场护栏的那一段不算打转）"
  (cd .tmp/rt && timeout 300 node roadtests.js pilot 2>&1 | grep -E "hold @|switch @|steer @" | head -24)
  echo "## 低速回正：满舵 1.3 秒冲进草地擦墙再松手（倒滑秒数、几秒后回正、复位）"
  (cd .tmp/rt && timeout 300 node roadtests.js recover 2>&1 | grep -E "recover:|FAIL" | head -12)
  echo "## 擦墙：不转向以 5°/15°/30°/45°/90° 撞直墙（路边救险关掉），撞后 1.5 s 内最低速度占撞前的比例"
  (cd .tmp/rt && timeout 120 node roadtests.js scrape edge=0 2>&1 | grep -E "^scrape")
  echo "## 满舵久按：直道上 40/60/80 km/h 满舵 1.8 s 再松手，车身对路最大角度、撞墙后剩下的速度"
  (cd .tmp/rt && timeout 120 node roadtests.js lockroad 2>&1 | grep -E "^lockroad")
  echo "## 驱动形式：同一台疾风改成后驱/四驱/前驱，0-100 和起步 15 秒的距离"
  (cd .tmp/rt && timeout 120 node roadtests.js drive 2>&1 | grep -vE "^===|^   " | head -10)
  echo "## 脚本拇指跑圈：最快圈、最高/平均/最低时速、出界次数/秒、车碰车、碰护栏次数/秒、自旋、最大侧倾、硬弯离地占比"
  for t in rally-test alpine-snow brands-touge noris buda; do
    for c in jifeng shanque xuexian zhiyuan; do
      printf '%-13s %-8s ' "$t" "$c"
      (cd .tmp/race && timeout 200 node race.js "$t" 2 pilot ai=0 car="$c" bz=auto session=practice max=600 eager=1.5 lag=9 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *\* //; s/ latErr.*//; s/laps 2 //')
    done
  done
  echo "## 松手不转向（只在离护栏 1.5 m 内才像脚本拇指那样转一下）：疾风一圈，看自动刹车/擦墙"
  for t in rally-test alpine-snow brands-touge noris; do
    printf '%-13s hands    ' "$t"
    (cd .tmp/race && timeout 200 node race.js "$t" 1 hands wall=1.5 ai=0 car=jifeng bz=auto session=practice max=300 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *\* //; s/ latErr.*//; s/laps 1 //')
  done
  echo "## 手感方案（physics/feelPresets.ts）：键都是滑杆、默认是哪一套；每套在两条路上的疾风"
  (cd .tmp/rt && timeout 60 node roadtests.js presets 2>&1 | tail -1)
  for p in rally grippy; do
    for t in brands-touge noris; do
      printf '%-8s %-13s ' "$p" "$t"
      (cd .tmp/race && timeout 200 node race.js "$t" 2 pilot ai=0 car=jifeng preset=$p bz=auto session=practice max=600 eager=1.5 lag=9 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *\* //; s/ latErr.*//; s/laps 2 //; s/\[.*\]//')
    done
  done
  echo "## 驱动形式整圈：疾风在压实砂石路面（surf=dirt）上 后驱/四驱/前驱"
  for fd in 0 0.4 1; do
    printf 'dirt brands  fd=%-4s ' "$fd"
    (cd .tmp/race && timeout 200 node race.js brands-touge 2 pilot ai=0 car=jifeng fd=$fd surf=dirt bz=auto session=practice max=600 eager=1.5 lag=9 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *\* //; s/ latErr.*//; s/laps 2 //')
  done
  echo "## 对手三档（同车疾风，单独跑；目标是脚本拇指平均速度的 0.85 / 0.95 / 1.05）"
  for t in brands-touge noris; do
    for d in 0.12 0.62 1; do
      printf '%-13s diff=%-5s ' "$t" "$d"
      (cd .tmp/race && timeout 200 node race.js "$t" 2 ai ai=0 car=jifeng diff=$d bz=auto session=practice max=600 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *//; s/ latErr.*//; s/laps 2 //')
    done
  done
  echo "## 弯中松手（blip=0.6,0.4：甩 0.6 s 后松手 0.4 s 再接着甩，像试玩视频）：两套手感，看推力开始后 3 s 内撞墙（pushWall 撞墙/推力次数）"
  for p in grippy rally; do
    for t in rally-test alpine-snow brands-touge noris buda; do
      printf '%-7s %-13s ' "$p" "$t"
      (cd .tmp/race && timeout 200 node race.js "$t" 2 pilot ai=0 car=jifeng preset=$p bz=auto blip=0.6,0.4 session=practice max=600 eager=1.5 lag=9 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *\* //; s/ latErr.*//; s/laps 2 //; s/\[.*\]//')
    done
  done
  echo "## 飞跃落地：在长直道上临时加跳台/坡顶（kick=cp:at:len:amp，amp<0 = 坡顶），落地评级 完美/一般/歪（land p/o/r）"
  for spec in "brands-touge 0:720:30:0.8,0:1050:40:-1.2,0:1780:30:0.5" "noris 0:450:30:0.9,0:1170:60:-1.5" "rally-test 0:0:1:0"; do
    set -- $spec
    for p in grippy rally; do
      printf '%-7s %-13s ' "$p" "$1"
      (cd .tmp/race && timeout 200 node race.js "$1" 2 pilot ai=0 car=jifeng preset=$p bz=auto kick=$2 session=practice max=600 eager=1.5 lag=9 | tail -1 | sed -E 's/^P1 ... [^ ]+ +[^ ]* *\* //; s/ latErr.*//; s/laps 2 //; s/\[.*\]//')
    done
  done
  echo "## 带对手（熟练）"
  (cd .tmp/race && timeout 300 node race.js brands-touge 2 pilot ai=3 car=jifeng diff=0.62 bz=auto max=900 eager=1.5 lag=9 | sed -E 's/ latErr[^ ]*//; s/\[[^]]*\]//')
} 2>&1 | tee "$OUT"
echo "已写入 $OUT"
