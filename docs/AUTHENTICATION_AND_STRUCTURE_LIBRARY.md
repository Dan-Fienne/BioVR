# ProVR 账号与结构资料库

本文档记录已确认并进入正式实现的账号、文件和入口流程。它服从 `PRODUCT_DEFINITION.md` 与 `DEVELOPMENT_PRINCIPLES.md`。

## 一、产品目的

账号系统只完成：确认当前用户，并让该用户在兼容设备上访问自己保存于服务器的原始结构。账号不绑定 Quest、PICO 或其他设备 ID。

## 二、第一版账号边界

- 用户名、密码和确认密码注册；
- 用户名不区分大小写唯一；
- 密码只要求非空，使用带盐单向哈希；
- 注册成功后直接建立服务端 Session；
- 多设备可使用同一账号；
- 暂不包含邮箱、找回密码、第三方登录、多因素认证和设备管理。

## 三、登录后的正式入口

登录后进入 `ProVR Home`。Home 保留三类正式研究入口：

- `Start a New Design`：ProVR 正式 Design 起点；当前直接进入空白 Design VR 场景以验证头显沉浸式渲染链路，不加载结构，不进入旧桌面测试页，也不代表完整 de novo Design 已完成；
- `Open Snapshot`：从当前设备选择最小 `.provr` 快照并通过同一直接启动路径进入 VR；完整项目快照仍待定义；
- 服务器结构 `Open in VR`：用户表达一次意图后直接进入同一个沉浸式 Molecular Workspace。

## 四、服务器结构文件规则

支持 `.pdb`、`.ent`、`.cif`、`.mmcif`。文件按用户目录隔离并保留用户可见文件名；同一用户重名文件使用 `_1`、`_2` 递增，不覆盖旧文件。数据库使用稳定不可见 ID 进行权限和 API 定位。所有读取、重命名、下载和删除必须验证所有权。

## 五、结构直接进入 VR

用户点击服务器结构 `Open in VR` 后：

1. Home 在本次用户激活中请求 WebXR Session；
2. 浏览器从 `/api/v1/structures/{id}/source` 读取原始结构文本；
3. 复用现有 `StructureImporter` 解析；
4. 通过现有 `MolecularWorkspaceController` 与 `ProjectSession` 提交；
5. 使用唯一 `RepresentationPolicy` 建立默认表示；
6. 由同一 `ProVRApplication`、Molecular Canvas 和 Molecular Stage 进入 VR。

网页不解析结构，不建立第二套模型；VR 不建立专用坐标、项目、选择或表示状态。

## 六、下载与内部读取边界

人工下载和产品内部读取不得混用同一个响应语义：

- `/content` 继续用于用户从三点菜单下载原始文件；
- `/source` 用于 VR 启动读取结构文本，不携带附件下载语义，避免头显浏览器把应用内部读取误处理为文件下载。

两者复用同一所有权检查和存储文件，不建立第二套文件资料库。

## 七、当前表示默认值

- 含蛋白质：Cartoon-only；
- 纯核酸：核酸主表示；
- 无蛋白和核酸主表示：原子/键兜底；
- 水默认隐藏；
- atoms、bonds、surface、line、trace 和 heterogen 不作为蛋白质结构的默认首屏。

该规则属于统一 `RepresentationPolicy`，不是 VR 入口临时覆盖。

## 八、快照边界

当前只支持最小 `.provr` 快照中的结构文本直接恢复到 VR。完整 `.provr` 项目保存和恢复尚未实现；后续必须统一定义科学坐标、表示、空间状态、历史以及 Design/Docking/Refine 上下文后再进入产品。

## 九、明确不采用

- 账号绑定头显 ID；
- 每台设备独立资料库；
- 原始结构只放浏览器私有存储；
- WebRTC 点对点传输作为主要入口；
- UUID 代替用户可见文件名；
- 通过桌面测试工作区启动正式 VR。
