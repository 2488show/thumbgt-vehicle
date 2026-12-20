# 拇指 GT 车辆引擎（thumbgt-vehicle）

给网页赛车游戏用的**车辆物理 + 辅助驾驶**：TypeScript + three.js，固定步长 120 Hz。

如果你在做赛车游戏，但车开起来“像在冰上推箱子”，可以直接拿去用。

[![实验报告视频](media/cover.jpg)](media/experiment-report.mp4)

▶ [实验报告视频（2 分 51 秒）](media/experiment-report.mp4)：7 组对照实验，每组只改一个参数，同一台车、同一块场地、同一份逐帧输入，左对照右实验。另附[字幕](media/experiment-report.srt)和[口播稿](media/narration.md)。

## 和常见做法有什么不同

网页物理库（cannon-es、Rapier、Ammo）里的车是“射线车”：轮胎只有一个摩擦系数，没有发动机和变速箱，基本不会漂移。本引擎是：

- 魔术公式轮胎、四轮独立载荷、组合滑移，沥青、砂石、雪、冰等路面
- 发动机扭矩曲线、离合、变速箱、涡轮，开放 / 粘性限滑 / 锁止差速器，ABS、TC
- **辅助驾驶也受轮胎抓地力约束**：玩家意图换成侧向加速度和偏航力矩，再按实时载荷和路面摩擦分到四个轮胎上，不直接推车身。`assist` 一个参数，从 0（纯轮胎物理）到 1（一根拇指就能漂）连续可调
- 最小曲率赛车线、速度剖面、电脑车手，和玩家用同一套手感模型
- 同一输入逐位可复现（同一 JS 引擎同一版本内）

## 实验结果（视频里的数字，全部由引擎逐帧计算）

| 实验 | 对照组 → 实验组 | 结果 |
| --- | --- | --- |
| E1 辅助强度 | assist 0 → 1 | 平均侧偏角 17.8° → 13.2° |
| E2 防抱死 | ABS 关 → 开 | 车轮抱死 1.87 s → 0 s；急刹中避让 −0.3 m → 4.2 m |
| E3 牵引力控制 | TC 关 → 开（雪地） | 0–60 km/h 7.10 s → 6.19 s |
| E4 路面 | 沥青 → 压实雪地 | 侧向加速度 1.04 g → 0.54 g |
| E5 差速器 | 开放 → 锁止（左冰右沥青） | 到 20 km/h 3.00 s → 1.78 s |
| E6 对照射线车 | Rapier 射线车 → 本引擎 | 漂移角 >15° 保持 0 s → 4.02 s；最大侧偏角 3.2° → 22.0° |
| E7 确定性 | 第一次 → 第二次运行 | 7200 步状态哈希不一致 0 步 |

E6 的两台车质量、惯量、轮距、扭矩曲线、刹车力相同，Rapier 的摩擦系数校准到相同的稳态侧向 g；公平性说明见 `docs/报告10-基线.md`。

**真车对照**（丰田 GR86，参数照抄规格表、不按结果调）：0–60 mph +3.9%，70–0 mph 刹车距离 −15.4%，稳态圆周侧向 g −5.2%。刹车偏差是已知限制，原因见 `docs/引擎-真车对照.md`。

## 快速上手

入口：`src/engine/index.ts`。完整例子见 [`docs/引擎-快速上手.md`](docs/引擎-快速上手.md)。

```ts
import { createWorld, createReadout, placeCar, holdCar, setInput, stepWorld, readCar, setAssist, THUMB } from './src/engine';

const w = createWorld({ cars: ['jifeng'], assists: THUMB });
setAssist(w, 0, 0);          // 0 = 纯轮胎物理，1 = 拇指手感（默认）
placeCar(w, 0, -250);
holdCar(w, 0, false);
const r = createReadout();
for (let i = 0; i < 1200; i++) {
  setInput(w, 0, { throttle: 1, steer: i < 600 ? 0 : 0.3 });
  stepWorld(w);              // 1/120 s
}
readCar(w, 0, r);            // 位置、速度、四轮载荷、轮胎力、滑移、是否抱死……
```

## 验证

```
npm run check     # 54 项带判据的检查：0–100、100–0、真 skidpad、确定性、稳定性，约 15 秒
```

说明见 [`docs/引擎-验证.md`](docs/引擎-验证.md)。实验台：`npm run dev` 后打开 `/lab.html`。

## 已知限制

轮胎是单曲线归一化魔术公式（不是完整 .tir）；没有轮胎松弛长度、悬挂几何和回正力矩；刹车偏强（见真车对照）；有一个可关闭的非物理角速度阻尼（`setAngularDamping`，默认 0.25）。拇指模式下侧向力由手感层给出，不是纯轮胎结果，这正是 `assist` 参数要讲清楚的界线。

## 署名

作者 **Mamutijiang Saimaiti**，与 Claude（Anthropic）协作开发。MIT 协议：使用、修改、商用都可以，请保留 `LICENSE` 里的版权声明。

---

# 附：拇指 GT（用这个引擎做的游戏）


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
