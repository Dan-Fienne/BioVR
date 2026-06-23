import { RigidTransform3D } from "../RigidTransform3D.js";
import { CovalentGeometryGuard } from "./CovalentGeometryGuard.js";
import { SecondaryStructureElementLimits } from "./SecondaryStructureElementConstants.js";

function coordinatesByAtomIndex(atomIndexes, coordinates) {
  const result = new Map();
  atomIndexes.forEach((atomIndex, localIndex) => {
    const offset = localIndex * 3;
    result.set(atomIndex, Object.freeze({
      x: coordinates[offset],
      y: coordinates[offset + 1],
      z: coordinates[offset + 2],
    }));
  });
  return result;
}

function sourcePoint(model, atomIndex) { return model.coordinates.get(atomIndex); }
function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }

/** Authoritative validation for a prepared secondary-structure element move. */
export class SecondaryStructureElementMoveValidator {
  #geometryGuard;

  constructor({ geometryGuard = null } = {}) {
    this.#geometryGuard = geometryGuard ?? new CovalentGeometryGuard({
      maximumAbsoluteDeviationAngstrom: SecondaryStructureElementLimits.MAX_COVALENT_BOND_DEVIATION_ANGSTROM,
      maximumRelativeDeviation: SecondaryStructureElementLimits.MAX_COVALENT_BOND_RELATIVE_DEVIATION,
    });
  }

  validate({ model, context, atomIndexes, afterCoordinates, effectiveTransform }) {
    if (atomIndexes.length !== context.atomIndexes.length) {
      throw new RangeError("Secondary-structure movement atom count does not match the authoritative context");
    }
    for (let index = 0; index < atomIndexes.length; index += 1) {
      if (atomIndexes[index] !== context.atomIndexes[index]) {
        throw new RangeError("Secondary-structure movement atom set does not match the authoritative context");
      }
    }
    if (afterCoordinates.length !== atomIndexes.length * 3) {
      throw new RangeError("Secondary-structure movement coordinate length mismatch");
    }
    for (let index = 0; index < afterCoordinates.length; index += 1) {
      if (!Number.isFinite(afterCoordinates[index])) {
        throw new TypeError(`Secondary-structure coordinate ${index} must be finite`);
      }
    }

    const candidate = coordinatesByAtomIndex(atomIndexes, afterCoordinates);
    const transform = RigidTransform3D.from(effectiveTransform);
    for (const atomIndex of context.coreAtomIndexes) {
      const before = sourcePoint(model, atomIndex);
      const expected = transform.applyToPoint([before.x, before.y, before.z]);
      const actual = candidate.get(atomIndex);
      if (!actual || distance(expected, actual) > 1e-6) {
        throw new RangeError("Secondary-structure core must remain a rigid coordinate body");
      }
    }

    for (const connector of context.connectors) {
      const sequence = [
        sourcePoint(model, connector.fixedAnchorCaAtomIndex),
        ...connector.movableCaAtomIndexes.map((atomIndex) => candidate.get(atomIndex)),
        candidate.get(connector.movingAnchorCaAtomIndex),
      ];
      const sourceSequence = [
        sourcePoint(model, connector.fixedAnchorCaAtomIndex),
        ...connector.movableCaAtomIndexes.map((atomIndex) => sourcePoint(model, atomIndex)),
        sourcePoint(model, connector.movingAnchorCaAtomIndex),
      ];
      if (sequence.some((value) => value == null)) {
        throw new RangeError("Secondary-structure connector candidate is incomplete");
      }
      for (let index = 0; index + 1 < sequence.length; index += 1) {
        const beforeLength = distance(sourceSequence[index], sourceSequence[index + 1]);
        const afterLength = distance(sequence[index], sequence[index + 1]);
        if (Math.abs(afterLength - beforeLength) > SecondaryStructureElementLimits.MAX_CA_DISTANCE_DEVIATION_ANGSTROM) {
          throw new RangeError("Secondary-structure connector violates the C-alpha distance contract");
        }
      }
    }

    const covalentGeometry = this.#geometryGuard.assertValid(
      this.#geometryGuard.prepare(model, atomIndexes),
      afterCoordinates,
      "Secondary-structure movement",
    );
    return Object.freeze({
      valid: true,
      changedAtomCount: atomIndexes.length,
      connectorCount: context.connectors.length,
      elementType: context.element.type,
      elementId: context.element.elementId,
      covalentGeometry,
    });
  }
}
