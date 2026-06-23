# ProVR 当前实现状态

更新时间：2026-06-18  
版本：0.15.8

## 已实现

### 正式产品入口

- 登录与注册共享稳定页面骨架、尺寸和对齐；
- 登录后进入 `ProVR Home`，Home 只承担账号、服务器结构资料库和正式研究启动准备；
- Home 顶部恢复正式产品入口：`Start a New Design`、`Open Snapshot` 与结构库 `Open in VR`；
- `Start a New Design` 现在直接请求 WebXR 并进入空白 Design VR 场景，用于验证头显沉浸式渲染链路；它不加载结构、不进入旧桌面测试页，也不伪装完整 de novo Design；
- `.provr` 最小结构快照可从 Home 选择，并在同一次启动路径中进入 VR；完整项目快照仍未实现；
- 服务器结构卡片的 `Open in VR` 在同一次用户激活中直接请求 `immersive-vr` Session，随后在 Home 当前文档内启动统一 `ProVRApplication`；
- 结构 `Open in VR` 路径已调整为先进入可见 VR 空间，再在沉浸空间内异步读取 `/source`、解析并构建 representation，避免 Pico 进入系统加载圈后等待首帧；
- 正式用户流程不经过桌面工作区，不存在第二个 `Enter VR`；
- 原桌面测试工作区模板、启动脚本和样式已从正式源码入口移除，`/workspace` 仅兼容重定向至 Home；
- 浏览器 validation 页面继续独立保留，只承担开发验证，不属于产品流程。

### 账号、数据库与结构资料库

- FastAPI 页面与版本化 API；
- PostgreSQL + SQLAlchemy Async；
- Alembic 首次迁移；
- 用户名和密码注册、scrypt 密码哈希、服务端不透明 Session 与 HttpOnly Cookie；
- PDB、ENT、CIF、mmCIF 多文件上传；
- 用户所有权隔离、重名递增、列表、搜索、排序、重命名、原文件下载和删除；
- 后端区分人工下载与应用内部结构读取：`/content` 用于浏览器下载原文件，`/source` 用于 ProVR VR 启动读取结构文本；
- 从服务器读取原始结构后复用浏览器端 `StructureImporter`、`MolecularWorkspaceController` 与 `ProjectSession`，不建立第二套分子状态。

### 第一阶段 WebXR 与完整结构观察操作

- 统一 Molecular Canvas 接入 `immersive-vr`，不建立 VR 专用场景、分子、坐标或项目状态；
- 优先使用 `local-floor` reference space，不可用时回退到 `local`；可见地板、网格和平台已删除，reference space 只承担坐标基准；
- 依据权威 Ångström 坐标边界和 viewer pose 自动 framing；
- 新加载的蛋白质默认采用 Cartoon-first：蛋白质结构只显示 Cartoon；纯核酸结构使用核酸表示；无蛋白和核酸主表示时才启用原子兜底；
- VR 环境使用统一视觉令牌驱动的连续、明亮、无边界背景，空间、灯光、分子和控制器反馈属于同一视觉语言；
- 射线目标获取由一个正式 `WholeStructureTargetResolver` 统一判断：权威分子边界负责 broad phase，可见分子几何负责精确命中；
- 未命中时射线保持中性；命中时射线截断到蛋白质表面、变为 Azure、显示 Mint 命中光标，并在首次进入命中状态时给出轻触觉反馈；
- 相同目标获取结果同时决定视觉反馈和 Grip 是否允许开始抓取，不存在平行的“看起来命中”与“实际可抓取”规则；
- 任一控制器 Grip 可抓取完整 Molecular Stage 并平移、旋转；双手 Grip 可平移、旋转和调整 View Scale；
- A/X 位置的首个扩展按键可重新 framing；
- 所有观察操作只修改 `MolecularStageState`，不修改分子科学坐标或 ProjectSession 科学历史；
- Session 退出后释放本次直接启动的统一应用实例并回到 Home。


### 0.15.8 VR Molecular Manipulation Foundation

0.15.8 将 Scope Ring 选出的 Chain / Residue 作用范围正式接入已有分子拖拽系统。VR Grip 通过 `XrMolecularManipulationController` 调用 `MolecularWorkspaceController.begin/update/release/cancelMolecularManipulation()`，由 `SpatialManipulationManager`、`ProjectSession` 和 representation preview/commit 负责科学坐标预览、提交、取消、撤销与重做。Protein scope 在当前单分子非 Docking 场景中仍保留观察舞台抓取语义，不默认写入科学坐标。

### 0.15.7 VR Scope Ring Foundation

- VR 正式路径现在启用共享 `MolecularInteractionRuntime`，不再把 SelectionProjection、Scope Ring、Tooltip 和 Focus Overlay 绑定在桌面 controls 初始化分支中；
- XR 控制器射线通过 `XrMolecularTargetRaycaster` 复用 `PickRegistry` 与 `MolecularTargetResolver`，优先解析到 residue，再由既有 `SelectionManager` 和 `ScopeHierarchyResolver` 表达 Protein / Chain / Residue 作用范围；
- Trigger 用于确认当前分子目标或 Ring scope，Grip 仍用于整体观察抓取，B/Y 所在的辅助按键用于取消当前 Ring / selection，A/X 仍用于重新 framing；
- Scope Ring 仍由 `ScopeRingPresenter` 呈现，并新增 XR ray picking，不新建 VR 专用 Ring Presenter；
- Ring 激活时可 hover Protein / Chain / Residue 并通过统一 `MolecularFocusOverlay` 高亮对应作用范围；确认 scope 只写入 `SelectionManager.selectionScope`，不执行 chain/residue 科学坐标移动；
- Session 结束、控制器断开、空场景和结构清空时会清理 hover、scope preview 与 active selection，避免空间 UI 遗留。

### 0.15.6 启动架构整理

- Home 到 VR 的用户可见流程保持不变；
- 新增正式启动模型 `ProVRLaunchIntent / StartupDocument / ImmersiveStartupPlan`，统一解释 Blank Design、服务器结构与最小 Snapshot 的启动语义；
- `DirectVrLaunchCoordinator` 不再直接承担结构源缓存、启动文档构造、Home 状态投影和应用宿主职责，这些职责分别拆分为 `LaunchSourceCache`、`StartupDocumentFactory`、`HomeLaunchStateView` 与 `ImmersiveApplicationHost`；
- `ProVRApplication`、`MolecularCanvasFeature` 与 `ImmersiveVrFeature` 通过启动计划协作，不再各自硬编码 `blank-design / deferred-text / structure-loading` 的推导关系；
- 本轮不新增分子状态、VR 专用应用或 Pico 专用加载器。

## 仍未实现

- Quest/PICO 真机上的最终目标反馈、颜色、尺度、抖动、舒适度和帧率验收；
- hand tracking；
- Action Ring 的正式头显输入；
- Protein 级科学坐标操作仍未作为默认 VR 行为启用；当前非 Docking 单分子场景中 Protein scope 仍保持观察舞台操作；
- Design、Docking、Refine 的正式头显业务闭环；
- de novo Design 创建流程；当前空白 Design VR 场景仅是正式入口与渲染链路诊断起点；
- 完整 `.provr` 项目快照、下载和恢复；当前只支持含结构文本的最小快照进入 VR；
- 服务器结构解析、缩略图和科学 metadata；
- 邮箱、账号恢复、团队、共享和权限角色。

## 运行前置条件

1. 安装 PostgreSQL；
2. 根据 `.env.example` 配置 `.env`；
3. 执行 `alembic upgrade head`；
4. 执行 `provr serve`；
5. immersive VR 使用支持 WebXR 的头显浏览器和可信安全上下文。

## 验证边界

代码级验证必须覆盖：一方 JavaScript 语法、Python 测试、Ruff、Mypy、Home 正式入口契约、服务器结构 `/source` 读取契约、Cartoon-first 默认策略、无地板环境、精确射线命中、单手/双手 Stage gesture、Home 直接启动顺序和 Session 清理。代码级验证不能替代 Quest/PICO 真机验收；未在真实头显完成的体验不得声明为已验证。
