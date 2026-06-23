import { CovalentGeometryGuard } from "./CovalentGeometryGuard.js";
import { LoopConformationLimits } from "./LoopConformationConstants.js";

function sameIndexes(left, right) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** Authoritative validation for one prepared Loop conformation candidate. */
export class LoopConformationValidator {
  #geometryGuard;

  constructor({ geometryGuard = null } = {}) {
    this.#geometryGuard = geometryGuard ?? new CovalentGeometryGuard({
      maximumAbsoluteDeviationAngstrom: LoopConformationLimits.MAX_COVALENT_BOND_DEVIATION_ANGSTROM,
      maximumRelativeDeviation: LoopConformationLimits.MAX_COVALENT_BOND_RELATIVE_DEVIATION,
    });
  }

  validate({ model, region, atomIndexes, afterCoordinates }) {
    if (!sameIndexes(atomIndexes, region.atomIndexes)) {
      throw new RangeError("Loop conformation atom set does not match the authoritative Loop window");
    }
    if (afterCoordinates.length !== atomIndexes.length * 3) {
      throw new RangeError("Loop conformation coordinate length mismatch");
    }
    const covalentGeometry = this.#geometryGuard.assertValid(
      this.#geometryGuard.prepare(model, atomIndexes),
      afterCoordinates,
      "Loop conformation",
    );
    return Object.freeze({
      policyType: "loop_conformation",
      targetResidueId: region.targetComponentId,
      chainId: region.chainId,
      movableResidueCount: region.movableRegion.residueCount,
      covalentGeometry,
    });
  }
}
