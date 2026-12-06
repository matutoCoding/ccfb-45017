# OLED Mura 检测仿真系统（TypeScript + WebGPU / WGSL + IndexedDB）

浏览器里的面板厂 OLED Mura 检测调参仿真平台：录入面板与亚像素结构、管理点/线/块 Mura 缺陷库（带已知真值）、
按相机/镜头/对焦/曝光成像（含平场校正与摩尔纹）、在 WGSL 中完成背景估计与差分检测、
按 SEMU/JND 标准做梁柱人眼可见度对比、统计漏检/误检并输出多参数对比曲线。

> 目标 KPI（已在本机 Node + Dawn 真实 WGSL 路径上验证，见下文「验证」）：
> **真值缺陷聚合漏检率 1.11%（2/180）< 2%**；**3840×2160 单帧检测约 0.2–0.95 s（< 1 s）**。

## 快速开始

```bash
npm install
npm run dev        # 打开 http://127.0.0.1:5173 （推荐 Chrome/Edge 113+，开启硬件加速以使用 WebGPU）
npm run build      # tsc 类型检查 + vite 生产构建到 dist/
npm run preview    # 预览构建产物
```

无 WebGPU 的浏览器会自动回退到与 WGSL 同算法的 CPU 参考管线（功能完整；4K 较慢，默认改用 1080p）。

### 命令行验收（不需要浏览器）

```bash
npm run gpu:gate    # 用 Node + webgpu(Dawn) 跑真实 WGSL 引擎：3 种子 × 60 真值的 4K KPI 门禁，漏检<2% 时退出码 0
npm run gpu:check  # 真实 WGSL 全链路冒烟（1080p/灰阶/色偏/4K 计时）
npm run validate   # CPU 参考管线回归（1080p KPI 套件 + 阈值扫描）
```

## 六个页面（与需求一一对应）

| 页面 | 路由 | 能力 |
|---|---|---|
| 面板录入 | `#/panel` | 名称、物理尺寸 mm、分辨率、**RGB 条状 / 钻石(Pentile 风格)排列**；子像素节距系数、发光填充率、钻石相位、γ、峰值亮度、固有不均；亚像素结构实时放大预览；面板存入 IndexedDB，可新建/编辑/删除 |
| 缺陷库 | `#/library` | 点/线/块 Mura 模板；亮/暗极性、对比度（驱动码 ΔG，经 γ 映射）、尺寸（点直径/线长×宽+角度/块宽×高）、高斯或平顶轮廓、生成数量；确定性种子生成**带已知真值**的测试集；真值分布图 |
| 成像仿真 | `#/imaging` | 相机分辨率预设（720p/1080p/2K/4K，像元间距）、焦距/拍摄距离（薄透镜几何→mm/px，可一键自动构图）、构图边距、对焦离焦 σ、镜头 MTF σ、曝光增益、读出/散粒噪声、PRNU、暗角；**WGSL 成像链**：亚像素积分（条状为解析面积积分、钻石为 8×8 抽点）→ 镜头 PSF 可分离高斯 → 平场图 → 曝光/噪声 → FFC 平场校正（强度可调）→ 摩尔纹低通；原始图/校正图双视图 |
| 检测算法 | `#/detect` | **WGSL** 背景估计（大尺度可分离高斯，17 抽头）+ 亮度差分 + 阈值（robust σ 的倍数）+ 差分匹配平滑；CPU 侧按极性分割、膨胀合并近邻碎片、8 连通域、面积/长边/合并间距过滤；全部滑块 ~0.2s 实时重算；检测框/真值/误检叠加、差分热力图、组件表、漏检清单；可一键载入 KPI 标定参数 |
| 人眼对比 | `#/eye` | **SEMU = (ΔL/L)·√S / 0.008**（JND 关系 C_JND=0.008/√S，S 为 mm²），阈值可调；逐缺陷 Weber 对比/面积/SEMU/人眼判定/检测命中/一致性；人眼直视渲染（无相机畸变）与相机标记视图；灰阶巡检曲线（低灰阶 SEMU 显著升高）与色偏柱状对比 |
| 统计分析 | `#/stats` | **KPI 门禁**（1/3 种子 × 60 真值，4K WGSL，漏检率 vs 2%、耗时 vs 1s 的 PASS 横幅）；bgσ × 阈值 k 的漏检/误检对比曲线；IndexedDB 运行记录（KPI/扫描/手动）表格、删除/清空、历史漏检柱状图 |

## 架构

```
src/
  core/                  # 与后端无关的仿真语义核心（CPU 参考实现 + 验收共用）
    types.ts             # 全部领域类型与默认参数、色偏预设
    model.ts             # 随机数/哈希、gamma、相机几何、亚像素模型、缺陷场、SEMU
    generate.ts          # 内置缺陷模板、确定性测试集、KPI 套件(60)、极限验收集(48)
    pipeline-cpu.ts      # CPU 成像/预处理/检测（与 WGSL 同公式；含连通域/膨胀合并）
    evaluate.ts          # 真值匹配、漏检/误检指标、SEMU 行、参数/灰阶扫描
    params.ts            # 4K KPI 标定参数、均衡参数、分辨率缩放
  gpu/
    shaders.ts           # 8 个 WGSL pass（字符串）：render/flat/camera/ffc/blur/diff/tonemap/smoothR32
    engine.ts            # GpuEngine：设备/管线/纹理池/参数缓冲/dispatch/读回；浏览器与 Node-Dawn 共用
  app/
    context.ts           # 全局状态、跨页编排、IndexedDB 装配、运行/重检动作
    runtime.ts           # WebGPU 主路径 + CPU 回退的统一 Runtime
  data/db.ts             # IndexedDB 封装（panels / templates / runs / presets / meta，首启种子）
  ui/                    # dom 辅助、滑块/表格/模态、Canvas 折线/柱状图、ImageViewer/热力图
  pages/                 # 六个页面模块
  main.ts                # 骨架 + hash 路由
  styles.css             # 深色工程工作站主题（响应式）
scripts/                 # validate / gpu-check / gpu-gate / 调参与 CDP 浏览器冒烟
```

### 关键建模决策

- **统一语义双实现**：`model.ts` 的坐标映射、γ、亚像素结构、缺陷轮廓、SEMU 与 `gpu/shaders.ts` 中的 WGSL 函数逐式对应；
  `scripts/gpu-gate.ts` 用 Node Dawn 跑真实着色器并与 CPU 结果交叉验证（漏检行为一致）。
- **RGB 条状亚像素的解析面积积分**：4K/1080p 相机像素横跨数个亚像素，逐点采样会产生栅格混叠噪声；
  条状排列改用一维周期发光带重叠长度，精确计算每个相机像素脚印内 R/G/B 子像素的覆盖面积（等价理想像素孔径），
  从根上保证图像干净、摩尔纹来自真实的采样拍频而非蒙特卡洛噪声。钻石排列使用 8×8 面积抽点。
- **检测链**：WGSL 完成背景高斯模糊与差分（检测核心），读回 diff 后在 CPU 做 robust-σ 阈值、
  按极性分离的膨胀合并 + 8 连通域 + 尺寸过滤（blob 分析）。阈值倍数基于残差 MAD 稳健估计，对灰阶/噪声自适应。
- **KPI 工作点**（`KPI_GATE_PARAMS`，4K）：bgσ=60、k=2.7、diffSmooth=0.9、minArea=6、mergeGap=3、moireσ=0.9。
  统计页门禁使用该参数与 `buildKpiSuite`（点 1.3–4.5mm/ΔG≥6、线 8–42mm、块 6–30mm，对比度不低于档位标称）。
  更苛刻的 0.7–1.2mm、ΔG 4–5 样本保留在 `buildAcceptanceSet` 与缺陷库困难模式中，用于观察曲线尾部。
- **性能**：WGSL 全流程在 GPU；4K 纹理池复用、17 抽头常代价高斯、读回仅 diff/RGBA；
  连通域为 O(n) 两遍 + 膨胀合并，避免 O(n²) 碎片合并。

## 已验证结果（本机 Windows 11 / Node 22 / webgpu 0.6.2 Dawn）

- `npm run gpu:gate`（真实 WGSL，3 种子 × 60 真值 = 180）：**聚合漏检 2/180 = 1.11%**（种子 45017=0、7=2、99=0），退出码 0；
  4K 单帧检测 wall-time 约 0.66–0.95 s（含 Node↔GPU 读回与 CPU 连通域；`gpu-tune` 同引擎新鲜进程中检测多为 0.15–0.30 s）。
- `npm run gpu:check`：8 个 WGSL pass 全部编译通过；1080p 成像约 40–210 ms、检测约 0.3–0.4 s；灰阶 32→255 的 SEMU 均值单调下降（低灰阶更明显）。
- 无头 Edge（CDP）冒烟：应用在真实浏览器正常启动、6 页路由与控件渲染、无未捕获异常；
  CPU 回退路径在浏览器内对种子测试集完成成像→检测→指标→画布更新全链路；`npm run build` 与 `tsc --noEmit` 通过。

> 说明：无头 SwiftShader 环境未提供 WebGPU 适配器，故浏览器冒烟走 CPU 回退；
> WebGPU/WGSL 路径由 Node Dawn（同一套 shaders/engine 代码）端到端验证。
> 在带独显/核显且开启硬件加速的 Chrome/Edge 中，页面右上角徽标应显示绿色 `WebGPU · <adapter>`。

## 数据存储

IndexedDB 数据库 `oled-mura-sim-db` v1，stores：`panels`、`templates`、`runs`（含 createdAt 索引）、`presets`、`meta`。
首次打开自动写入 2 个内置面板（27″ 4K RGB 条状、6.7″ 钻石）与 6 个内置缺陷模板；统计页/设置可重置演示数据。
运行记录（指标、SEMU 行、扫描曲线点）持久化，刷新不丢失。
