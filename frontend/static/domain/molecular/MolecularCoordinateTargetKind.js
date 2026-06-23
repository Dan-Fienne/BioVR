export const MolecularCoordinateTargetKind = Object.freeze({
  STRUCTURE: "structure",
  CHAIN: "chain",
  RESIDUE: "residue",
  COMPONENT: "component",
  ATOM: "atom",
});

export const MolecularManipulationCapability = Object.freeze({
  [MolecularCoordinateTargetKind.STRUCTURE]: Object.freeze({ enabled: true, rigid: true }),
  [MolecularCoordinateTargetKind.CHAIN]: Object.freeze({ enabled: true, rigid: true }),
  [MolecularCoordinateTargetKind.RESIDUE]: Object.freeze({ enabled: true, rigid: false, conformation: true }),
  [MolecularCoordinateTargetKind.COMPONENT]: Object.freeze({ enabled: false, rigid: false }),
  [MolecularCoordinateTargetKind.ATOM]: Object.freeze({ enabled: false, rigid: false }),
});

export function assertMolecularCoordinateTargetKind(kind) {
  const normalized = String(kind ?? "");
  if (!Object.values(MolecularCoordinateTargetKind).includes(normalized)) {
    throw new RangeError(`Unsupported molecular target kind: ${normalized}`);
  }
  return normalized;
}
