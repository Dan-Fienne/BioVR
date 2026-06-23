/** Runtime-only coordinate overlay for one active molecular target preview. */
export class TargetCoordinateCandidatePreview {
  #previewId = null;
  #targetIdentity = null;
  #coordinatesByAtomIndex = new Map();

  get active() { return this.#previewId != null; }
  get previewId() { return this.#previewId; }

  begin(target, previewId, preview) {
    const key = String(previewId);
    if (this.#previewId && this.#previewId !== key) {
      throw new Error("Coordinate candidate preview is already active");
    }
    this.#previewId = key;
    this.#targetIdentity = target.identityKey;
    this.#replace(preview);
    return true;
  }

  update(target, previewId, preview) {
    this.#assert(target, previewId);
    this.#replace(preview);
    return true;
  }

  clear(target, previewId) {
    if (this.#previewId !== String(previewId) || this.#targetIdentity !== target.identityKey) return false;
    this.#previewId = null;
    this.#targetIdentity = null;
    this.#coordinatesByAtomIndex = new Map();
    return true;
  }

  positionForAtom(atom, fallback) {
    const candidate = this.#coordinatesByAtomIndex.get(Number(atom?.atomIndex));
    return candidate ?? fallback;
  }

  includesAtomIndex(atomIndex) {
    return this.#coordinatesByAtomIndex.has(Number(atomIndex));
  }

  #replace(preview) {
    const indexes = Array.from(preview?.affectedAtomIndexes ?? [], Number);
    const coordinates = Array.from(preview?.afterCoordinates ?? [], Number);
    if (indexes.length === 0 || coordinates.length !== indexes.length * 3) {
      throw new RangeError("Coordinate candidate preview requires aligned atom indexes and coordinates");
    }
    const next = new Map();
    indexes.forEach((atomIndex, localIndex) => {
      if (!Number.isInteger(atomIndex) || atomIndex < 0) {
        throw new RangeError(`Invalid coordinate preview atom index: ${atomIndex}`);
      }
      const offset = localIndex * 3;
      const point = Object.freeze({
        x: coordinates[offset],
        y: coordinates[offset + 1],
        z: coordinates[offset + 2],
      });
      if (![point.x, point.y, point.z].every(Number.isFinite)) {
        throw new TypeError(`Coordinate preview for atom ${atomIndex} must be finite`);
      }
      next.set(atomIndex, point);
    });
    this.#coordinatesByAtomIndex = next;
  }

  #assert(target, previewId) {
    if (this.#previewId !== String(previewId) || this.#targetIdentity !== target.identityKey) {
      throw new Error("Coordinate candidate preview identity mismatch");
    }
  }
}
