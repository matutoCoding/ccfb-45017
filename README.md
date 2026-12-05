# OLED Mura 检测仿真系统（TypeScript + WebGPU / WGSL + IndexedDB）

浏览器内的面板厂 OLED Mura 检测仿真与调参平台：程序化生成带已知真值的面板与缺陷，
成像与检测的核心像素计算全部在 **WGSL compute shader** 中执行，产线数据（面板、缺陷库、
缺陷集、评估记录、参数方案）持久化在 **IndexedDB**。

## 快速开始

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5180 （推荐 Chrome/Edge 113+，支持 WebGPU）
npm run build      # tsc 类型检查 + vite 生产构建到 dist/
npm run preview    # 预览构建产物 http://127.0.0.1:5199
```

无 WebGPU 的浏览器会自动降级到内置 **CPU 参考管线**（同一套数学公式，结果一致，速度较慢），
界面左下角会显示当前后端。

### 自动化验收 / 巡检（本机装有 Chrome 或 Edge 时）

```bash
npm run eval            # Node 跑完整 30 试验 / 620 真值的 CPU 基准，输出 bench-report.json
npm run eval:quick      # 6 个代表试验快速标定
node scripts/gpu-smoke.mjs   # Puppeteer 启动本机 Chrome(WebGPU 标志) 跑浏览器内 WGSL 全链路验收
node scripts/ui-check.mjs    # 六个页面逐路由截图 + 收集页面错误（输出到 shots/）
node scripts/stats-check.mjs# 统计页端到端：浏览器内跑快速评估并截图
```

## 六个页面

| 路由 | 页面 | 功能 |
|---|---|---|
| `#/panels` | 面板录入 | 尺寸/分辨率/像素排列（**RGB 条状**、**钻石 Pentile**）、子像素开口率、钻石晶格间距、γ、亮度；子像素布局实时画布预览；增删改并写入 IndexedDB；内置 3 块测试面板（4K 条状 3840×2160、FHD 钻石 1080×2340、2K 条状 2560×1440） |
| `#/defects` | 缺陷库 | 点/线/块 Mura × 亮/暗 6 类模板，尺寸/对比度/数量范围可调并持久化；按种子程序生成带真值缺陷集（可复现、去重、边距约束）；缺陷热图画廊、单缺陷参数微调、真值 JSON 导出 |
| `#/imaging` | 成像仿真 | 相机分辨率预设/自定义、传感器宽度、焦距、工作距离、自动取景、光圈衍射、对焦离焦、镜头 PSF、曝光增益、读出/散粒噪声、RGB 色偏预设与增益；**平场校正**（渐晕+低频增益+PRNU 增益图）、**摩尔纹去除**（高斯低通混合，强度可调）；相机图/校正图双视图、缩放平移、耗时与映射/PSF 读数 |
| `#/detect` | 检测算法 | WGSL 金字塔背景估计 + 多尺度差分；绝对亮度差/相对对比度两种阈值、极性、bgSigma、最小/最大面积、最大边长、形态学开运算、鲁棒噪声自适应 k；阈值/尺寸调参对缓存残差即时重算；真值/检测/掩膜叠加、仅显示匹配框；连通域表、漏检清单、TP/FN/FP 与分段耗时 |
| `#/eye` | 人眼对比 | 按 **SEMU/Barten 对比度敏感函数**计算可见度（`SEMU=δL·CSF`，SEMU≥1 判可见），观察距离/标定系数/色偏可调；16~255 共 8 个灰阶扫描；SEMU-灰阶曲线（按缺陷类型）、人眼可见率 vs 检测器召回、逐缺陷对比表、2×2 一致性矩阵（重点列“人眼可见但算法漏检”） |
| `#/stats` | 统计分析 | 快速 12 / 完整 30 试验（620 真值）；漏检率（目标 <2%）、误检数、4K 检测耗时（目标 <1s）KPI；阈值扫描双轴曲线（漏检率+误检数，含 2% 目标线）、各灰阶/各类型漏检柱状图；运行记录存 IndexedDB，可载入参数、叠加历史参数曲线、删除、导出 CSV |

## 架构

```
src/
  core/
    types.ts          领域类型
    rng.ts            确定性 mulberry32 / 哈希
    defaults.ts       内置面板/模板/默认参数/扫描序列/验收目标
    model.ts          坐标映射、子像素布局、缺陷形状、SEMU/Barten、哈希噪声
    generator.ts      程序生成缺陷与 30 试验基准集（带真值）
    detect.ts         金字塔背景、残差、阈值/形态学、8-连通域、尺寸过滤、真值栅格匹配、指标
    pipeline-cpu.ts    CPU 成像管线（参考实现，Node 评估与降级后端）
    eval.ts           评估运行器（阈值扫描、参数标定）
    backend.ts        Backend 接口（capture / computeResidual）
  gpu/
    shaders.ts        全部 WGSL compute 入口（render/flatCorrect/blurH/V/demMix/downsample/upsample/residual）
    backend-gpu.ts    WebGPU 设备/管线/缓冲/回读编排，实现 Backend
  db.ts               IndexedDB（panels/templates/sets/runs/kv）+ 种子
  state.ts            全局状态、设置持久化、后端选择（WebGPU 优先，失败回退 CPU）
  ui/                 dom 组件、Canvas 图表、可缩放查看器
  pages/              六个页面
  eval/               Node 基准/标定/可视化脚本（rolldown 打包后 node 运行）
  smoke.ts            浏览器内冒烟报告（供 scripts/gpu-smoke.mjs 调用）
scripts/              Puppeteer 验收/巡检脚本
```

**双后端同构**：CPU 管线与 WGSL 着色器按同一套公式实现（坐标映射、缺陷解析形状、
灰阶对比度振幅、摩尔纹层、平场、哈希高斯噪声、金字塔下采样/高斯/双线性上采样、残差）。
浏览器默认走 WebGPU；`scripts/gpu-smoke.mjs` 在真实 Headless Chrome 158 中验证 WGSL
编译执行且指标与 CPU 标定一致。

## 仿真模型要点

- **成像（码域相机信号 V∈[0,1]）**：基线 `v0=gray/255`；缺陷为加性绝对振幅
  `dv = ±contrast·(128/255)·grayAbs(gray)·shape`，`grayAbs=(128/gray)^0.35` 钳制
  [0.8,2.2] —— 参考灰阶 128 处相对对比度等于对比度参数，低灰阶绝对信号不消失、
  相对对比显著增强（对应“低灰阶 Mura 更明显”）。
- **缺陷形状**：点=椭圆高斯（softness 控制峰形）；线=横向柔端盒 × 纵向高斯；
  块=旋转柔边圆角块（superellipse/smoothstep）。几何参数即真值。
- **相机**：仿射映射把面板坐标映到相机像素（自动取景 FOV=面板尺寸，或按焦距/工作距离/
  传感器尺寸计算 FOV）；PSF σ 由镜头残余 + 光圈衍射 + 离焦合成；平场图含径向渐晕、
  3 个低频增益波、逐像素 PRNU；噪声为确定性哈希 Box-Muller 高斯（读出+散粒项）。
- **检测**：大尺度金字塔低通背景（默认 bgSigma=160px，大于最大块缺陷，使块 Mura 留在
  差分中）→ 绝对残差 `D=C-B` 与相对分 `D/B` → 阈值/极性 → 可选形态学开运算 →
  8-连通域 + 面积/边长过滤 → 与真值栅格（shape>0.35）按重叠匹配。
- **SEMU**：缺陷对比度经面板 γ 与灰阶换算为亮度 Weber 对比，特征角尺寸→空间频率，
  代入 Barten CSF（含亮度适应与目标尺寸项），`SEMU=K·δL·CSF`，JND 标定为 1。

## 验收结果（本次交付实测）

- **Node/CPU 全量基准**（`npm run eval`，30 试验 / **620 个真值缺陷**，默认参数
  T=0.003 绝对差、bgSigma=160、minArea=32）：**漏检 0（0.00%，目标 <2%）**，
  点/线/块与灰阶 32~255 全部零漏检；4K 单图检测最大 **752 ms（CPU 参考口径，<1s）**。
  明细见 `bench-report.json`、`bench-full.log`。
- **浏览器 WebGPU 冒烟**（Chrome 158 + `--enable-unsafe-webgpu`）：4 个代表试验
  88 真值 **0 漏检**；4K（3840×2160）残差+连通域 **394 ms**（目标 <1s PASS）；
  GPU 与 CPU 的误检分布一致（如 4K G255 两后端 FP 均为 35）。
- **统计页浏览器端到端**（`stats-check`，WebGPU 快速 12 试验 / 248 真值）：
  **漏检 0.00%（0/248）**，4K 最大检测 **342 ms**，评估记录已写入 IndexedDB。
- 六个页面 UI 巡检 **0 页面错误**（截图在 `shots/`，由 `ui-check` 生成）。

> 说明：漏检率为对程序生成、带已知真值的基准集的统计；误检数随阈值/面积参数变化，
> 统计页曲线给出完整权衡，便于产线按“漏检优先（<2%）”选工作点。默认参数即按
> 漏检 <2% 标定并保留充分裕量。

## 目录与数据

- 所有业务数据存浏览器 IndexedDB 库 `oled-mura-sim-db`：`panels`、`templates`、
  `sets`（缺陷集+真值）、`runs`（评估记录含曲线）、`kv`（参数方案）。
- 首次打开自动写入 3 块内置面板、6 类缺陷模板、1 个 34 缺陷的 4K 演示集
  （种子 20261206，可复现）。
- `src/eval/` 下脚本仅用于 Node 标定/验收，不进入应用包（tsconfig 已排除）。
