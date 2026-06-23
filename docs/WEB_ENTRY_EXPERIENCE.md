# ProVR Web 入口体验

本文档记录登录/注册页面与 `ProVR Home` 的正式职责。它服从 `PRODUCT_DEFINITION.md`、`DEVELOPMENT_PRINCIPLES.md` 与 `AUTHENTICATION_AND_STRUCTURE_LIBRARY.md`。

## 一、入口职责

网页不是 ProVR 的桌面版本，也不是研究工作区。它只承担适合二维页面完成的准备：

- 确认当前用户；
- 管理服务器中的原始 PDB/CIF；
- 暴露正式研究入口：新 Design 起点、最小 `.provr` 快照恢复、服务器结构直接进入 VR；
- 从一个明确结构或可恢复快照直接启动同一个沉浸式分子世界。

尚未形成完整头显闭环的 de novo Design 不应通过桌面测试壳伪装成可用工作区。当前版本中 `Start a New Design` 直接进入空白 Design VR 场景：它只验证头显沉浸式渲染链路与正式 Design 入口，不加载结构，也不声称具备完整设计能力。

## 二、登录与注册

登录和注册共享稳定的页面骨架、内容宽度、控件尺寸和对齐。状态切换不改变页面视觉重心。页面只提供账号所需行为，不增加设备绑定、第三方登录或后台式导航。

## 三、ProVR Home

Home 是进入研究的准备面，不是 Dashboard。其主次顺序是：

1. 当前账号与 ProVR 身份；
2. 正式研究入口：`Start a New Design`、`Open Snapshot`、结构卡片 `Open in VR`；
3. 服务器结构资料库；
4. 上传、搜索、排序、重命名、下载和删除等辅助管理行为。

Home 不显示桌面 Molecular Workspace、`Enter VR`、representation 面板、fixture、运行诊断或 Design/Docking/Refine 模式按钮。

## 四、直接 WebXR 启动

服务器结构的 `Open in VR` 是一个完整产品动作：

1. 在原按钮激活任务中立即调用 `requestSession("immersive-vr")`；
2. 同一文档创建统一 `ProVRApplication` 与唯一 Molecular Canvas；
3. 将已请求 Session 交给 Molecular Canvas，并尽快提交沉浸式首帧；
4. 在已经可见的 VR 空间中异步读取 `/source`、解析结构并构建正式 representation；
5. 结构准备完成后自动 framing 到用户前方；
6. 退出后释放该运行实例并恢复 Home。

`Start a New Design` 使用同一直接启动路径，但启动文档为 `blank-design`，不读取结构源文本。`.provr` 最小快照恢复也使用同一路径，但结构源来自用户选择的快照文件。用户不能先进入中间页，也不能再次确认。浏览器的用户激活和权限要求由系统内部承担；系统权限提示不属于 ProVR 中间界面。

## 五、结构资料库

支持 PDB、ENT、CIF、mmCIF 多文件上传、搜索、按需排序、重命名、原文件下载和删除。结构列表采用紧凑单列；`Open in VR` 是清楚但克制的主要动作，三点菜单只承载次级文件管理。

后端明确区分两个读取语义：

- `/content`：人工下载原文件，可携带下载型响应头；
- `/source`：ProVR 应用内部读取结构文本，不携带附件下载语义，供 VR 启动和结构恢复使用。

## 六、视觉与人体工学

“乔布斯式”不是复制配色、圆角或大标题，而是让默认路径、比例、层级、文案和细节共同承担用户意图：

- 每个入口只表达一个清楚动作；
- 技术步骤不转嫁给用户；
- 控件尺寸和视觉权重严格成比例；
- 头显浏览器的重要动作不依赖 hover；
- 粗指针主要目标保持充足触控热区；
- 动画只解释状态，不装饰；
- Home 与沉浸空间使用同一 Azure/Mint/中性蓝灰视觉语言，但空间本身退后，分子成为主角。

## 七、开发验证边界

浏览器 validation 页面可以继续存在，但必须与正式入口隔离：

- 不出现在 Home；
- 不使用产品主要文案；
- 不成为用户启动 VR 的必要步骤；
- 不拥有另一套项目、分子或表示状态。

## 启动架构说明

0.15.6 起，Home 直接 VR 启动的代码层级整理记录在 `docs/VR_LAUNCH_ARCHITECTURE.md`。后续任何新的研究入口必须扩展正式启动模型，而不是在启动链路中增加孤立字符串分支。

## 0.15.7 Scope Ring Foundation

0.15.7 将 Scope Ring 从桌面验证路径中解耦并接入正式 VR 控制器输入。XR 射线复用 PickRegistry 与 MolecularTargetResolver 解析 residue-centered molecular target；Trigger 确认 focus 或 Ring scope；Scope Ring 通过既有 SelectionManager / ScopeHierarchyResolver 表达 Protein、Chain、Residue 作用范围；当前只进行选择、高亮、取消和状态清理，不执行 chain/residue 科学坐标移动。

## 0.15.8 VR Molecular Manipulation Foundation

0.15.8 将 VR Scope Ring 选出的 Chain / Residue 作用范围接入既有 `SpatialManipulationManager` 与 `ProjectSession`。Grip 不再只服务整体观察：当用户确认 Chain 或 Residue scope 后，Grip 会进入正式 molecular manipulation transaction，包含 preview、release commit、cancel rollback、session/controller cleanup 和 SelectionManager reconcile。Protein scope 在当前非 Docking 单分子场景中仍保持 whole-structure view manipulation，避免用户把观察移动误写成科学坐标修改。详细架构见 `docs/VR_MOLECULAR_MANIPULATION_ARCHITECTURE.md`。
