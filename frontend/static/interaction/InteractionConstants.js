export const MolecularTargetKind = Object.freeze({
  RESIDUE: "residue",
  COMPONENT: "component",
  CHAIN: "chain",
  PROTEIN: "protein",
});

export const SelectionScopeKind = Object.freeze({
  PROTEIN: "protein",
  CHAIN: "chain",
  RESIDUE: "residue",
  COMPONENT: "component",
});

export const SelectionEventKind = Object.freeze({
  HOVER_CHANGED: "hover_changed",
  SELECTION_CHANGED: "selection_changed",
  SCOPE_CHANGED: "scope_changed",
  SCOPE_PREVIEW_CHANGED: "scope_preview_changed",
  INVALIDATED: "invalidated",
  RECONCILED: "reconciled",
  DISPOSED: "disposed",
});

export const InteractionCoordinatorEventKind = Object.freeze({
  FOCUS_CHANGED: "focus_changed",
  DISPOSED: "disposed",
});

export const InteractionDiagnosticCode = Object.freeze({
  TARGET_UNRESOLVED: "INTERACTION_TARGET_UNRESOLVED",
  TARGET_STALE: "INTERACTION_TARGET_STALE",
  TARGET_INVALID: "INTERACTION_TARGET_INVALID",
  SELECTION_INVALIDATED: "INTERACTION_SELECTION_INVALIDATED",
  TOOLTIP_ANCHOR_UNAVAILABLE: "INTERACTION_TOOLTIP_ANCHOR_UNAVAILABLE",
  VISUAL_PROJECTION_FAILED: "INTERACTION_VISUAL_PROJECTION_FAILED",
  SCOPE_PREVIEW_UNAVAILABLE: "INTERACTION_SCOPE_PREVIEW_UNAVAILABLE",
  SCOPE_RING_PROJECTION_FAILED: "INTERACTION_SCOPE_RING_PROJECTION_FAILED",
});
