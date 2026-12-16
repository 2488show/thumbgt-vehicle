# 拇指 GT

漫画画风的竖屏漂移赛车。**玩家只动一根拇指，开的是一台真实物理的车。**

## 怎么玩

按住屏幕任意处，左右拉。拉多少，车尾甩多少；松手，车自己收直。电脑上用 ← → 或 A D。

方向、反打、油门、手刹、换挡都由“自动车手”完成。它每秒修正 120 次，目标只有一个：让车的甩尾角跟上拇指。

## 哪些是真的，哪些打了折扣

真的：120 Hz 刚体、四轮独立悬挂、魔术公式轮胎、涡轮迟滞、离合和变速箱、限滑差速器、尾流。自动车手只用方向盘、油门和手刹三样东西去控制车。

打了折扣的（都能在设置里调，调到 0 就是完全真实）：

- **甩尾掉速补偿**（默认 0.5）：甩尾时后轮横着刮地面损失的速度，还回一半。
- **姿态辅助**（默认 0.5）：一个额外的偏航力矩，让车更快到达拇指要的角度。关掉以后六台车仍然能靠方向、油门、手刹甩起来，只是慢半拍。
- **车身动作夸张**（默认 2.2 倍）：只影响画面上车壳的侧倾和点头，不影响物理。

## 车

| 车 | 驱动 | 甩尾性格 |
| --- | --- | --- |
| 山雀 16 | 前驱 | 角度最小，靠手刹，容易收 |
| 纸鸢 16 | 后驱 | 动力小，角度大，靠惯性 |
| 疾风 20T | 后驱涡轮 | 涡轮起来以后一脚油门就横 |
| 蜂鸟 RE | 后驱转子 | 高转，角度最大 |
| 雪线 4T | 四驱 | 角度中等，出弯最快 |
| 赤隼 V6 | 中置后驱 | 转得快，收得也要快 |

## 赛道

五条，线形取自 [TUMFTM/racetrack-database](https://github.com/TUMFTM/racetrack-database)（LGPL-3.0）里的真实赛道中心线：Norisring、Spielberg、Brands Hatch、Budapest、Oschersleben。按 0.5 倍（Norisring 0.9 倍）缩小，最紧的弯放宽到 18 米半径，路面统一 15 米宽，地面是平的。转换脚本在 `tools/tracks.py`，生成的数据只在 `src/core/trackdata.ts` 一个文件里。

## 开发

```
npm install
npm run dev        # 本地运行
npm run build      # 打包到 dist/
npm run roadtests -- pilot   # 自动车手的数值测试
npm run race -- noris 2 pilot ai=5 car=jifeng   # 无头比赛，拇指由脚本代替
```

调参：`public/tuning.json` 和 `window.__OHMYGAME_TUNING__.set(id, value)`，游戏里 ⚙ 设置里也有同一组滑杆。

## 许可

- 代码：MIT。模拟核心（物理、对手、比赛流程、赛道样条）源自 APEX FORMULA（MIT © 2026 BridgeMind），见 `LICENSE`。
- 赛道数据：源自 TUMFTM racetrack-database，LGPL-3.0，见 `licenses/racetrack-database-LGPL-3.0.txt`。
