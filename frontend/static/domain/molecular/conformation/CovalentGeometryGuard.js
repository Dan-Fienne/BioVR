function pointFromFlat(coordinates, offset) {
  return Object.freeze({
    x: coordinates[offset],
    y: coordinates[offset + 1],
    z: coordinates[offset + 2],
  });
}

function distance(left, right) {
  return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
}

function finiteNonNegative(value, label) {
  const normalized = Number(value);
  if (!Number.isFinite(normalized) || normalized < 0) {
    throw new RangeError(`${label} must be finite and non-negative`);
  }
  return normalized;
}

/**
 * Shared covalent-geometry boundary for all local conformation policies.
 *
 * The guard does not own coordinates and does not solve a target. It snapshots
 * authoritative bond lengths touching a prepared atom set, then evaluates a
 * candidate against those same bonds. This keeps Loop, Helix, Sheet and future
 * Atom policies on one scientific acceptance contract.
 */
export class CovalentGeometryGuard {
  constructor({
    maximumAbsoluteDeviationAngstrom = 0.12,
    maximumRelativeDeviation = 0.08,
  } = {}) {
    this.maximumAbsoluteDeviationAngstrom = finiteNonNegative(
      maximumAbsoluteDeviationAngstrom,
      "maximumAbsoluteDeviationAngstrom",
    );
    this.maximumRelativeDeviation = finiteNonNegative(
      maximumRelativeDeviation,
      "maximumRelativeDeviation",
    );
    Object.freeze(this);
  }

  prepare(model, atomIndexesValue) {
    if (!model?.topology || !model?.coordinates) {
      throw new TypeError("CovalentGeometryGuard requires a StructureModel");
    }
    const atomIndexes = Uint32Array.from(atomIndexesValue ?? []);
    const localOffsetByAtomIndex = new Map();
    atomIndexes.forEach((atomIndex, localIndex) => {
      if (!Number.isInteger(atomIndex) || atomIndex < 0 || atomIndex >= model.coordinates.atomCount) {
        throw new RangeError(`Invalid affected atom index: ${atomIndex}`);
      }
      if (localOffsetByAtomIndex.has(atomIndex)) {
        throw new RangeError(`Duplicate affected atom index: ${atomIndex}`);
      }
      localOffsetByAtomIndex.set(atomIndex, localIndex * 3);
    });
    if (!atomIndexes.length) throw new RangeError("Covalent geometry requires at least one affected atom");

    const atomIndexById = new Map(
      model.topology.listAtoms().map((atom) => [atom.atomId, atom.atomIndex]),
    );
    const sourceCoordinates = model.coordinates.snapshot().coordinates;
    const constraints = [];
    for (const bond of model.topology.listBonds()) {
      const atomAIndex = atomIndexById.get(bond.atomAId);
      const atomBIndex = atomIndexById.get(bond.atomBId);
      if (!Number.isInteger(atomAIndex) || !Number.isInteger(atomBIndex)) continue;
      const atomALocalOffset = localOffsetByAtomIndex.get(atomAIndex) ?? null;
      const atomBLocalOffset = localOffsetByAtomIndex.get(atomBIndex) ?? null;
      if (atomALocalOffset == null && atomBLocalOffset == null) continue;
      const sourceLength = distance(
        pointFromFlat(sourceCoordinates, atomAIndex * 3),
        pointFromFlat(sourceCoordinates, atomBIndex * 3),
      );
      if (!Number.isFinite(sourceLength) || sourceLength <= 1e-8) {
        throw new RangeError(`Bond ${bond.bondId} has an invalid authoritative length`);
      }
      constraints.push(Object.freeze({
        bondId: bond.bondId,
        atomAIndex,
        atomBIndex,
        atomALocalOffset,
        atomBLocalOffset,
        sourceLength,
        allowedDeviation: Math.max(
          this.maximumAbsoluteDeviationAngstrom,
          sourceLength * this.maximumRelativeDeviation,
        ),
      }));
    }
    return Object.freeze({
      atomIndexes,
      sourceCoordinates,
      constraints: Object.freeze(constraints),
    });
  }

  evaluate(prepared, candidateCoordinatesValue) {
    const candidateCoordinates = candidateCoordinatesValue instanceof Float64Array
      ? candidateCoordinatesValue
      : Float64Array.from(candidateCoordinatesValue ?? []);
    if (candidateCoordinates.length !== prepared.atomIndexes.length * 3) {
      throw new RangeError("Candidate coordinate length does not match the covalent-geometry atom set");
    }
    for (let index = 0; index < candidateCoordinates.length; index += 1) {
      if (!Number.isFinite(candidateCoordinates[index])) {
        throw new TypeError(`Candidate coordinate ${index} must be finite`);
      }
    }

    let maximumDeviationAngstrom = 0;
    let maximumRelativeDeviation = 0;
    let worstBondId = null;
    let worstBondAllowedDeviationAngstrom = 0;
    let invalidBondCount = 0;
    for (const constraint of prepared.constraints) {
      const pointA = constraint.atomALocalOffset == null
        ? pointFromFlat(prepared.sourceCoordinates, constraint.atomAIndex * 3)
        : pointFromFlat(candidateCoordinates, constraint.atomALocalOffset);
      const pointB = constraint.atomBLocalOffset == null
        ? pointFromFlat(prepared.sourceCoordinates, constraint.atomBIndex * 3)
        : pointFromFlat(candidateCoordinates, constraint.atomBLocalOffset);
      const candidateLength = distance(pointA, pointB);
      const deviation = Math.abs(candidateLength - constraint.sourceLength);
      const relativeDeviation = deviation / constraint.sourceLength;
      if (deviation > maximumDeviationAngstrom) {
        maximumDeviationAngstrom = deviation;
        maximumRelativeDeviation = relativeDeviation;
        worstBondId = constraint.bondId;
        worstBondAllowedDeviationAngstrom = constraint.allowedDeviation;
      }
      if (deviation > constraint.allowedDeviation + 1e-9) invalidBondCount += 1;
    }

    return Object.freeze({
      valid: invalidBondCount === 0,
      bondCount: prepared.constraints.length,
      invalidBondCount,
      worstBondId,
      worstBondAllowedDeviationAngstrom,
      maximumDeviationAngstrom,
      maximumRelativeDeviation,
      maximumAbsoluteDeviationAngstrom: this.maximumAbsoluteDeviationAngstrom,
      allowedRelativeDeviation: this.maximumRelativeDeviation,
    });
  }

  assertValid(prepared, candidateCoordinatesValue, label = "Molecular conformation") {
    const result = this.evaluate(prepared, candidateCoordinatesValue);
    if (!result.valid) {
      throw new RangeError(
        `${label} exceeds covalent-bond tolerance at ${result.worstBondId ?? "an unknown bond"} `
        + `(maximum deviation ${result.maximumDeviationAngstrom.toFixed(4)} Å)`,
      );
    }
    return result;
  }
}
