export const MolecularManipulationIntent = Object.freeze({
  DIRECT: "direct",
  RESHAPE_LOCAL_CONFORMATION: "reshape_local_conformation",
  MOVE_SECONDARY_STRUCTURE_ELEMENT: "move_secondary_structure_element",
  RESHAPE_SECONDARY_STRUCTURE_ELEMENT: "reshape_secondary_structure_element",
});

const VALUES = new Set(Object.values(MolecularManipulationIntent));

export function normalizeMolecularManipulationIntent(value, { allowNull = true } = {}) {
  if (value == null || value === "") {
    if (allowNull) return null;
    throw new TypeError("Molecular manipulation intent is required");
  }
  const normalized = String(value);
  if (!VALUES.has(normalized)) {
    throw new RangeError(`Unsupported molecular manipulation intent: ${normalized}`);
  }
  return normalized;
}
