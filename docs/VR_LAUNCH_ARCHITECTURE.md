# ProVR VR Launch Architecture

本文档记录 0.15.6 对直接 VR 启动链路的代码层级整理。它不新增用户功能，只把 0.15.0–0.15.5 中逐步形成的启动行为收敛为统一模型，避免后续 Design、Docking、Refine 在入口处继续形成补丁式分支。

## 一、目标

Home 到 VR 的正式产品行为保持不变：

- `Start a New Design` 直接进入空白 Design VR 场景；
- 结构卡片 `Open in VR` 先进入可见 VR 空间，再在沉浸空间内异步读取和呈现结构；
- `Open Snapshot` 通过同一启动路径恢复最小结构快照；
- 不恢复桌面工作区，不增加第二个 `Enter VR`。

0.15.6 只整理代码边界：启动意图、启动文档、Home 状态投影、结构源缓存和应用宿主各自成为清楚的职责单元。

## 二、正式启动模型

`frontend/static/app/launch/ProVRLaunchIntent.js` 是启动语义的唯一来源：

- `ProVRLaunchIntentKind`：用户发起的研究入口意图；
- `StartupDocumentKind`：进入应用时要恢复或加载的文档形态；
- `ImmersiveEmptySceneMode`：沉浸空间中允许暂时没有可见结构的正式状态；
- `createImmersiveStartupPlan()`：把启动文档转换成应用生命周期可执行的启动计划。

临时字符串如 `blank-design`、`deferred-text`、`structure-loading` 不再由多个模块各自推导，而是通过启动模型统一解释。

## 三、Home 直接启动职责拆分

`DirectVrLaunchCoordinator` 只保留用户激活边界和端到端编排。其内部职责拆分为：

- `StartupDocumentFactory`：创建 Blank Design、Server Structure、Snapshot 的正式启动文档；
- `LaunchSourceCache`：缓存服务器结构 `/source` 读取，不拥有结构状态；
- `HomeLaunchStateView`：投影 Home 按钮与 runtime host 状态；
- `ImmersiveApplicationHost`：预加载、创建和释放统一 `ProVRApplication`。

这些拆分不改变用户行为，也不创建新的分子、项目、表示或历史状态。

## 四、统一状态边界

启动链路仍只进入一个 `ProVRApplication`。权威状态保持为：

- `MolecularWorkspace`：拓扑和科学坐标；
- `ProjectSession`：项目修改和保存状态；
- `RepresentationStateStore`：表示状态；
- `MolecularStageState`：观察平移、旋转和 View Scale；
- `MolecularCanvas`：唯一 scene、renderer 和 stage layer。

0.15.6 没有引入 Pico 专用应用、VR 专用分子模型或第二套结构读取权限。

## 五、后续约束

新增 Design、Docking、Refine 入口时，必须先扩展 `ProVRLaunchIntentKind` 与 `StartupDocumentKind`，再由 `createImmersiveStartupPlan()` 解释其生命周期。不得在 `DirectVrLaunchCoordinator`、`ProVRApplication`、`MolecularCanvasFeature` 或 `ImmersiveVrFeature` 中直接新增孤立字符串分支。
