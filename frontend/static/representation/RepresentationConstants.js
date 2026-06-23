export const RepresentationType = Object.freeze({
  COMPOSITE: "composite_structure",
  ATOM_SPHERES: "atom_spheres",
  BOND_CYLINDERS: "bond_cylinders",
  POLYMER_TRACE: "polymer_trace",
  CARTOON: "protein_cartoon",
  NUCLEIC: "nucleic",
  LINE: "line",
  SURFACE: "surface",
});

export const RepresentationLifecycleState = Object.freeze({
  CREATED: "created",
  BUILDING: "building",
  READY: "ready",
  INVALID: "invalid",
  UPDATING: "updating",
  REBUILDING: "rebuilding",
  DISPOSING: "disposing",
  DISPOSED: "disposed",
  FAILED: "failed",
});

export const RepresentationQuality = Object.freeze({
  INTERACTIVE: "interactive",
  BALANCED: "balanced",
  PRESENTATION: "presentation",
});

export const PickTargetKind = Object.freeze({
  ATOM: "atom",
  BOND: "bond",
  COMPONENT: "component",
  CHAIN: "chain",
  STRUCTURE: "structure",
  SURFACE: "surface",
});
