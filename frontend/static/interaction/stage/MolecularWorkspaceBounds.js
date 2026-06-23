const DEFAULT_PADDING_ANGSTROM = 2.5;

function assertWorkspace(workspace) {
  if (!workspace || typeof workspace.listInstances !== "function" || typeof workspace.requireModel !== "function") {
    throw new TypeError("Molecular workspace bounds require MolecularWorkspace");
  }
}

function finitePadding(value) {
  const padding = Number(value);
  if (!Number.isFinite(padding) || padding < 0 || padding > 1000) {
    throw new RangeError("Molecular workspace bounds padding must be in [0, 1000]");
  }
  return padding;
}

/**
 * Resolve authoritative molecular-coordinate bounds for all visible structure instances.
 * The result is expressed in workspace Ångström coordinates and never reads render geometry.
 */
export function resolveVisibleMolecularBounds(
  workspace,
  { padding = DEFAULT_PADDING_ANGSTROM } = {},
) {
  assertWorkspace(workspace);
  const safePadding = finitePadding(padding);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let atomCount = 0;
  let visibleInstanceCount = 0;
  const visitedModels = new Set();

  for (const instance of workspace.listInstances()) {
    if (!instance.visible || visitedModels.has(instance.modelId)) continue;
    visitedModels.add(instance.modelId);
    visibleInstanceCount += 1;
    const model = workspace.requireModel(instance.modelId);
    const coordinates = model.coordinates.snapshot().coordinates;
    atomCount += coordinates.length / 3;
    for (let offset = 0; offset < coordinates.length; offset += 3) {
      const x = coordinates[offset];
      const y = coordinates[offset + 1];
      const z = coordinates[offset + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }

  if (atomCount === 0) return null;

  const min = Object.freeze([minX - safePadding, minY - safePadding, minZ - safePadding]);
  const max = Object.freeze([maxX + safePadding, maxY + safePadding, maxZ + safePadding]);
  const size = Object.freeze([max[0] - min[0], max[1] - min[1], max[2] - min[2]]);
  const center = Object.freeze([
    (min[0] + max[0]) * 0.5,
    (min[1] + max[1]) * 0.5,
    (min[2] + max[2]) * 0.5,
  ]);
  const maxExtent = Math.max(...size);
  const radius = Math.hypot(...size) * 0.5;

  return Object.freeze({
    min,
    max,
    size,
    center,
    maxExtent,
    radius,
    atomCount,
    visibleInstanceCount,
    coordinateUnit: "angstrom",
  });
}
