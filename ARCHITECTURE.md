# 结构

```
src/core/      类型、常量、车辆规格(cars.ts)、操作预设(controls.ts)、赛道数据(trackdata.ts, 生成)和赛道定义(courses.ts)
src/physics/   120 Hz 车辆物理。CarSim.ts 里的 PILOT 段是自动车手
src/ai/        对手：赛车线和驾驶
src/race/      比赛流程（发车、计圈、名次）
src/game/      画面和交互：Game(主循环/镜头)、TrackScene、CarMesh、Fx、Sound、Hud、Menu、Controls、settings
src/sim/       无头测试：bots.ts(脚本拇指)、race.ts(无头比赛)
tools/         tracks.py：把开源赛道中心线转成 trackdata.ts
```

## 自动车手（Assists.driftPilot）

输入 `steer`(-1..1) 不再是方向盘角度，而是想要的**后轮侧偏角**：`目标 = sign(x)·|x|^1.4 · driftMax · 车辆系数`。小幅拖动落在轮胎抓地范围内，就是普通转向；拉大了超过峰值侧偏角，就是甩尾。

- 手：前轮的侧偏角 = 稳态前馈 + 比例（角度误差）− 阻尼（车尾转动速度）。前轮本身跟着行进方向走（主销后倾回正），所以甩尾时自动反打。
- 手刹：要的角度超过抓地范围、方向已经给够而车尾还不动时，短拉一下手刹。
- 脚：油门默认全开；车尾超过目标角度就松油。进弯前按前方最慢弯的速度自动刹车（`entryHeat` 决定冲多少）。
- 两个折扣：`yawAssist`（额外偏航力矩）和 `slideComp`（掉速补偿），见 README。

## 没用到但还在的代码

物理里保留了双指换挡用的 `shiftBrake` 选项和 `twoFinger` 预设，只有数值测试脚本还在用；游戏界面已经没有横屏模式。
