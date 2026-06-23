import { MolecularCoordinateTargetKind } from "./MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "./MolecularTargetDescriptor.js";

function normalizeIndexes(indexes) {
  const values = Array.from(indexes ?? [], Number);
  const seen = new Set();
  for (const index of values) {
    if (!Number.isInteger(index) || index < 0) throw new RangeError(`Invalid target atom index: ${index}`);
    if (seen.has(index)) throw new RangeError(`Duplicate target atom index: ${index}`);
    seen.add(index);
  }
  return Uint32Array.from(values);
}

/** Immutable resolved target used inside one validated operation. */
export class ResolvedMolecularTarget {
  #atomIndexes;

  constructor({ descriptor, atomIndexes, atomIds, instanceRevision, coordinateRevision, topologyRevision, boundaryBondIds = [] }) {
    this.descriptor = MolecularTargetDescriptor.from(descriptor);
    this.#atomIndexes = normalizeIndexes(atomIndexes);
    if (this.#atomIndexes.length === 0) throw new RangeError("A molecular target must contain at least one atom");
    this.atomIds = Object.freeze(Array.from(atomIds ?? [], String));
    if (this.atomIds.length !== this.#atomIndexes.length) {
      throw new RangeError("Resolved molecular target atom IDs and indexes must have equal length");
    }
    this.instanceRevision = Number(instanceRevision);
    this.coordinateRevision = Number(coordinateRevision);
    this.topologyRevision = Number(topologyRevision);
    for (const [label, value] of Object.entries({
      instanceRevision: this.instanceRevision,
      coordinateRevision: this.coordinateRevision,
      topologyRevision: this.topologyRevision,
    })) {
      if (!Number.isInteger(value) || value < 0) throw new RangeError(`${label} must be a non-negative integer`);
    }
    this.boundaryBondIds = Object.freeze(Array.from(boundaryBondIds ?? [], String));
    this.atomCount = this.#atomIndexes.length;
    this.isWholeStructure = this.descriptor.kind === MolecularCoordinateTargetKind.STRUCTURE;
    Object.freeze(this);
  }

  get atomIndexes() { return new Uint32Array(this.#atomIndexes); }

  includesAtomIndex(atomIndex) {
    return this.#atomIndexes.includes(Number(atomIndex));
  }

  toJSON() {
    return Object.freeze({
      ...this.descriptor.toJSON(),
      atomCount: this.atomCount,
      boundaryBondIds: this.boundaryBondIds,
      instanceRevision: this.instanceRevision,
      coordinateRevision: this.coordinateRevision,
      topologyRevision: this.topologyRevision,
    });
  }

  toProjectionTarget() {
    return Object.freeze({
      descriptor: this.descriptor,
      atomIndexes: this.atomIndexes,
      atomIds: this.atomIds,
      boundaryBondIds: this.boundaryBondIds,
    });
  }
}
