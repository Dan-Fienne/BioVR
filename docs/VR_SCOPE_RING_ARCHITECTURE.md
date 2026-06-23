# VR Scope Ring Architecture

版本：0.15.7

本文档记录 VR Scope Ring Foundation 的代码层级边界。Scope Ring 是 ProVR 在头显中表达“关注对象”和 Protein / Chain / Residue 作用范围的正式空间语言，不是临时菜单或视觉高亮补丁。

## 产品边界

0.15.7 完整实现 Scope Ring 成立所需的基础系统：

- XR 射线解析分子语义目标；
- Trigger 确认 residue-centered focus；
- Ring 在 residue anchor 附近出现，面向用户，不继承 Molecular Workspace Scale；
- Protein、Chain、Residue 三层作用范围来自 `ScopeHierarchyResolver`；
- Ring hover 写入 `SelectionManager.scopePreview` 并高亮对应分子范围；
- Trigger 确认 scope 写入 `SelectionManager.selectionScope`；
- B/Y 辅助按键取消 Ring 与 selection；
- Grip 保持完整结构观察抓取，但不对 chain/residue 执行未定义科学坐标移动；
- session end、控制器断开和结构清空会清理状态。

本轮不实现 Action Ring、mutation、measure、clip、Docking、Refine 或 chain/residue 科学坐标移动。

## 代码边界

- `SelectionManager` 仍是 hover、active selection、scope preview 与 selection scope 的唯一状态来源；
- `ScopeHierarchyResolver` 仍是 Protein / Chain / Residue scope descriptor 的唯一来源；
- `XrMolecularTargetRaycaster` 只把 XR ray 转成共享 PickRegistry hit，不猜 residue；
- `XrScopeInteractionController` 只把 XR input 映射成 interaction intent，不持有 selection 状态；
- `MolecularInteractionRuntime` 只拥有可重建的空间 UI projection，不拥有业务状态；
- `ScopeRingPresenter` 是唯一 Scope Ring 呈现器，桌面 validation 和 VR 共享它；
- `ImmersiveVrFeature` 只协调 XR session、stage manipulation 和 scope interaction，不直接拥有 Ring 规则。
