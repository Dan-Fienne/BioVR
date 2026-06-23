# VR Molecular Manipulation Architecture

版本：0.15.8

本文档记录 ProVR 在 0.15.8 中对 VR 分子对象拖拽的代码层级接入。它不是新增一套 VR 专用拖拽系统，而是把 Scope Ring 选择出的正式作用范围接入既有 `SpatialManipulationManager`、`MolecularWorkspaceController`、`ProjectSession` 与 representation preview/commit 链路。

## 产品边界

当前 VR 中已有两类不同操作：

- **Molecular Stage view manipulation**：没有明确科学作用范围时，Grip 移动的是观察舞台，用于把完整结构拿近、旋转、缩放观察，不修改 PDB/mmCIF 科学坐标。
- **Molecular target manipulation**：用户通过 Scope Ring 明确选中 Chain 或 Residue 后，Grip 进入正式分子对象拖拽事务，由 ProjectSession 记录、预览、提交或取消。

`Protein scope` 在当前非 Docking 单分子场景中继续保留整体观察语义。它不会默认写入结构坐标，避免用户只是想调整观察角度却意外修改科学数据。未来 Docking 或多分子相对位姿场景可以在 Action Ring 中显式引入 Protein-level scientific manipulation。

## 正式链路

0.15.8 的 VR 分子拖拽链路为：

```text
XR Grip
→ XrMolecularManipulationController
→ SelectionManager.activeSelection / selectionScope
→ MolecularManipulationTargetFactory
→ MolecularWorkspaceController.beginMolecularManipulation
→ SpatialManipulationManager
→ ProjectSession transient operation
→ Representation preview
→ release commit / cancel rollback
```

`XrMolecularManipulationController` 是薄适配器。它不持有分子坐标，不持有 selection 状态，不创建 ProjectSession，也不创建第二套 `SpatialManipulationManager`。它只把 VR 控制器输入转成现有正式控制器的 begin/update/release/cancel 调用。

## Scope 规则

- `Protein scope`：保持 whole-structure view manipulation，不进行科学坐标修改。
- `Chain scope`：进入 rigid target manipulation，使用既有 `RigidTargetManipulationPolicy`。
- `Residue scope`：根据既有 `MolecularManipulationPolicyRegistry` 选择策略。
  - Loop residue 默认进入 local conformation manipulation。
  - Helix / Sheet residue 使用 `MOVE_SECONDARY_STRUCTURE_ELEMENT` intent，由既有 secondary-structure policy 判断是否可移动。
  - 不支持的 residue 明确拒绝，并清理 preview，不静默失败。

## 完整性要求

每次 molecular manipulation 都必须包含：

- begin preview；
- per-frame update preview；
- Grip release commit；
- cancel rollback；
- controller disconnect cleanup；
- session end cleanup；
- workspace projection change cleanup；
- ProjectSession revision / dirty / undo / redo 兼容；
- SelectionManager reconcile。

## 禁止事项

0.15.8 不允许：

- 新增 VR 专用 MolecularWorkspace；
- 新增 VR 专用坐标状态；
- 直接修改 Three.js Object3D 来伪装科学拖拽；
- 绕过 ProjectSession；
- 在 ImmersiveVrFeature 中硬编码 chain/residue 坐标修改；
- 把 Action Ring、Mutation、Measure、Clip、Docking 或 Refine 混入本次实现。

这保证 VR molecular manipulation 进入的是 ProVR 的统一分子世界，而不是一个新的局部实现。
