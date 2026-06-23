import { MolecularCoordinateTargetKind } from "../../domain/molecular/MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "../../domain/molecular/MolecularTargetDescriptor.js";

/** Runtime-only normalized target for Representation projection. */
export class MolecularProjectionTarget {
  #atomIndexes;
  #atomIndexSet;

  constructor({ descriptor, atomIndexes, atomIds = [], boundaryBondIds = [] }) {
    this.descriptor = MolecularTargetDescriptor.from(descriptor);
    const indexes = Array.from(atomIndexes ?? [], Number);
    if (!indexes.length || indexes.some((value) => !Number.isInteger(value) || value < 0)) {
      throw new RangeError("MolecularProjectionTarget requires valid atom indexes");
    }
    this.#atomIndexes = Uint32Array.from(indexes);
    this.#atomIndexSet = new Set(indexes);
    this.atomIds = Object.freeze(Array.from(atomIds ?? [], String));
    this.boundaryBondIds = Object.freeze(Array.from(boundaryBondIds ?? [], String));
    Object.freeze(this);
  }

  static from(value) {
    return value instanceof MolecularProjectionTarget ? value : new MolecularProjectionTarget(value ?? {});
  }

  get kind() { return this.descriptor.kind; }
  get instanceId() { return this.descriptor.instanceId; }
  get modelId() { return this.descriptor.modelId; }
  get entityId() { return this.descriptor.entityId; }
  get identityKey() { return this.descriptor.identityKey; }
  get isWholeStructure() { return this.kind === MolecularCoordinateTargetKind.STRUCTURE; }
  get atomIndexes() { return new Uint32Array(this.#atomIndexes); }

  includesAtomIndex(atomIndex) { return this.#atomIndexSet.has(Number(atomIndex)); }
  includesAtom(atom) { return Boolean(atom) && this.includesAtomIndex(atom.atomIndex); }
  includesChain(chainId) {
    return this.isWholeStructure
      || (this.kind === MolecularCoordinateTargetKind.CHAIN && String(chainId) === this.entityId);
  }
}
