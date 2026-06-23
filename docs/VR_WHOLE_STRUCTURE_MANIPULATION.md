# VR Whole-Structure Manipulation

本文档记录 ProVR 第一阶段正式 WebXR 能力。它服从 `PRODUCT_DEFINITION.md` 与 `DEVELOPMENT_PRINCIPLES.md`，不得被理解为完整 Design、Docking 或 Refine。

## 一、产品目标

用户在 Home 对服务器结构执行一次 `Open in VR` 后，系统直接进入沉浸式分子空间。用户首先面对分子，而不是桌面工作区、模式选择或第二个启动按钮；能够清楚判断控制器射线是否已经获得完整结构，并直接抓取、移动、旋转和调整观察尺度。

本阶段只改变 Molecular Stage 的观察变换，不改变 PDB/mmCIF 原子坐标、分子构象或 ProjectSession 科学修改历史。

## 二、正式用户流程

1. 用户在 Home 结构卡片点击 `Open in VR`；
2. Home 在该次用户激活中立即请求 `immersive-vr` Session；
3. 系统在同一文档运行宿主中启动同一个 `ProVRApplication`，先 attach XR Session 并提交可见 VR 首帧；
4. 结构源文本随后在沉浸空间内异步读取、解析并提交到统一 `MolecularWorkspace`；
5. 结构按权威坐标边界和当前 viewer pose 自动放置；
6. 用户移动射线：未命中保持中性，命中后射线准确停止在可见分子表面，出现小型命中光标和一次轻触觉反馈；
7. 用户按住任一 Grip，完整 Molecular Stage 保持相对姿态开始随手柄平移和旋转；
8. 双手 Grip 时，双手中点、连线和距离分别控制平移、旋转和 View Scale；
9. 松手后观察姿态保持；
10. A/X 位置的首个扩展按键重新 framing；
11. 退出 Session 后释放本次运行实例并返回原 Home。

## 三、第一面视觉

- 新加载的蛋白质默认只显示 Cartoon；
- 纯核酸结构使用核酸主表示；没有蛋白或核酸主表示时，系统自动启用原子兜底，避免空场景；
- 不显示圆形地板、网格、平台、房间、墙壁或明显地平线；
- `local-floor` 继续作为不可见坐标基准；
- 空间采用低对比度、近白蓝灰的连续背景，分子 Azure/Mint 色彩保持主视觉；
- 射线和命中反馈使用同一正式视觉令牌，不在输入模块中分散硬编码颜色。

## 四、目标获取与抓取闭环

### WholeStructureTargetResolver

这是完整结构目标获取的唯一正式判定器：

- `MolecularWorkspace` 权威坐标边界经 Stage transform 形成 broad-phase 球体；
- 射线通过 broad phase 后，再与 `molecularStageLayer` 中实际可见分子几何相交；
- 返回一个不可变 acquisition result：是否获得、获得方式、精确射线距离和命中点；
- 近距离 Grip 与远距离射线都进入同一结果类型。

### XrControllerInput

只呈现 acquisition result 和输出设备输入：

- 未命中：中性短射线；
- 射线命中：射线截断到表面、颜色变化、表面 reticle；
- 近距离获得：使用同一目标色反馈；
- 已抓取：隐藏射线和 reticle，避免反馈竞争；
- 不拥有分子目标状态，不自行判断是否可抓取。

### ImmersiveVrFeature

每帧只调用一次正式 resolver，并将同一结果同时用于：

- 控制器视觉；
- 首次获得时触觉；
- Grip 开始时的可操作资格。

不允许复制第二套 ray/sphere 判断。

## 五、正式状态与唯一入口

- `MolecularWorkspace`：权威拓扑和科学坐标；
- `MolecularStageState / MolecularStageController`：位置、旋转和 View Scale 的唯一状态来源；
- `MolecularCanvas`：唯一 scene、renderer、stage 和 representation；
- `RepresentationPolicy`：新结构默认显示策略的唯一来源，VR 不覆盖一套专用表示状态；
- `DirectVrLaunchCoordinator`：Home 一次用户动作到 XR Session 与统一应用启动的唯一入口；
- `ImmersiveVrFeature`：Session 生命周期和 XR 意图编排；
- `XrControllerInput`：设备适配和反馈投影。

XR 输入不得直接修改 Three.js 分子 Object3D，也不得建立 `VRMoleculeState`、`XRSelectionState` 或 VR 专用项目历史。

## 六、桌面测试工作区边界

原桌面工作区曾用于浏览器开发验证，不是 ProVR 正式产品表面。其模板、启动脚本和样式已从正式实现移除；Home 的 `Start a New Design` 与 `Open Snapshot` 是正式研究入口，不得重新指向旧桌面测试页。

当前 `Start a New Design` 进入空白 Design VR 场景，用于验证 Pico/头显上无需结构加载的沉浸式渲染链路；这不是完整 de novo Design。当前 `.provr` 最小快照可通过同一直接启动路径恢复结构文本并进入 VR。需要的验证继续位于独立 `frontend/static/validation/` 页面，不得重新包装为用户界面。

## 七、异常与生命周期

- 结构路径不得在 `renderer.xr.setSession()` 之前等待下载、解析、representation 或普通 `window.requestAnimationFrame()`；Pico/头显应先看到 ProVR VR 空间，再等待结构出现；
- 不支持 WebXR、非安全上下文、权限拒绝和 Session 冲突必须回到 Home 的明确错误状态；
- 结构加载失败时结束已经请求的 Session，并释放部分启动资源；
- 控制器断开时结束对应 gesture，清除目标反馈；
- 结构投影变化时取消 gesture、清除 acquisition 并重新 framing；
- Session 结束时取消临时 gesture、隐藏环境、释放同一应用实例；
- 应用销毁先结束 immersive feature，再释放共享 MolecularCanvas。

## 八、真机验收

必须在目标 Quest/PICO 上验证：

- 点击一次 `Open in VR` 后直接进入分子空间；
- 射线命中状态是否无需说明即可辨认；
- reticle 是否准确停在 Cartoon 表面且不抖动；
- Azure/Mint 反馈在头显显示中是否克制、清楚；
- 无边界背景是否舒适且不丢失深度感；
- 单手和双手操作、recenter、退出、断连和再次进入；
- 72/90Hz 帧率及大型结构表现。

## 启动架构说明

0.15.6 起，Home 直接 VR 启动的代码层级整理记录在 `docs/VR_LAUNCH_ARCHITECTURE.md`。后续任何新的研究入口必须扩展正式启动模型，而不是在启动链路中增加孤立字符串分支。

## 0.15.7 Scope Ring Foundation

0.15.7 将 Scope Ring 从桌面验证路径中解耦并接入正式 VR 控制器输入。XR 射线复用 PickRegistry 与 MolecularTargetResolver 解析 residue-centered molecular target；Trigger 确认 focus 或 Ring scope；Scope Ring 通过既有 SelectionManager / ScopeHierarchyResolver 表达 Protein、Chain、Residue 作用范围；当前只进行选择、高亮、取消和状态清理，不执行 chain/residue 科学坐标移动。

## 0.15.8 VR Molecular Manipulation Foundation

0.15.8 将 VR Scope Ring 选出的 Chain / Residue 作用范围接入既有 `SpatialManipulationManager` 与 `ProjectSession`。Grip 不再只服务整体观察：当用户确认 Chain 或 Residue scope 后，Grip 会进入正式 molecular manipulation transaction，包含 preview、release commit、cancel rollback、session/controller cleanup 和 SelectionManager reconcile。Protein scope 在当前非 Docking 单分子场景中仍保持 whole-structure view manipulation，避免用户把观察移动误写成科学坐标修改。详细架构见 `docs/VR_MOLECULAR_MANIPULATION_ARCHITECTURE.md`。
