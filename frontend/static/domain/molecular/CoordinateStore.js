import { DisposedResourceError, RevisionConflictError } from "./MolecularErrors.js";

function assertFiniteNumber(value, label) {
  if (!Number.isFinite(value)) throw new TypeError(`${label} must be a finite number`);
  return Number(value);
}

function normalizeIndexes(indexes, atomCount) {
  if (!Array.isArray(indexes) && !(indexes instanceof Uint32Array)) {
    throw new TypeError("atomIndexes must be an array or Uint32Array");
  }
  const normalized = Array.from(indexes, (value) => Number(value));
  const seen = new Set();
  for (const index of normalized) {
    if (!Number.isInteger(index) || index < 0 || index >= atomCount) {
      throw new RangeError(`Atom index is out of bounds: ${index}`);
    }
    if (seen.has(index)) throw new RangeError(`Duplicate atom index in coordinate patch: ${index}`);
    seen.add(index);
  }
  return Uint32Array.from(normalized);
}


function normalizeValueIndexes(indexes, label = "atomIndexes") {
  if (!Array.isArray(indexes) && !(indexes instanceof Uint32Array)) {
    throw new TypeError(`${label} must be an array or Uint32Array`);
  }
  const normalized = Array.from(indexes, (value) => Number(value));
  const seen = new Set();
  for (const index of normalized) {
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`${label} contains an invalid atom index: ${index}`);
    }
    if (seen.has(index)) throw new RangeError(`${label} contains duplicate atom index: ${index}`);
    seen.add(index);
  }
  return Uint32Array.from(normalized);
}

function normalizeCoordinateArray(values, expectedLength, label) {
  const normalized = values instanceof Float64Array
    ? new Float64Array(values)
    : Float64Array.from(values ?? []);
  if (normalized.length !== expectedLength) {
    throw new RangeError(`${label} must contain exactly ${expectedLength} coordinate values`);
  }
  for (let index = 0; index < normalized.length; index += 1) {
    assertFiniteNumber(normalized[index], `${label}[${index}]`);
  }
  return normalized;
}

/** Immutable coordinate snapshot. Typed-array accessors always return defensive copies. */
export class CoordinateSnapshot {
  #atomIndexes;
  #coordinates;

  constructor(atomIndexes, coordinates, revision) {
    if (!Number.isInteger(revision) || revision < 0) {
      throw new RangeError("revision must be a non-negative integer");
    }
    this.#atomIndexes = normalizeValueIndexes(atomIndexes);
    this.#coordinates = normalizeCoordinateArray(
      coordinates,
      this.#atomIndexes.length * 3,
      "snapshot coordinates",
    );
    this.revision = revision;
    this.byteLength = this.#atomIndexes.byteLength + this.#coordinates.byteLength;
    Object.freeze(this);
  }

  get atomCount() { return this.#atomIndexes.length; }
  get atomIndexes() { return new Uint32Array(this.#atomIndexes); }
  get coordinates() { return new Float64Array(this.#coordinates); }
}

/** Immutable proposed coordinate change. Typed-array accessors return defensive copies. */
export class CoordinatePatch {
  #atomIndexes;
  #beforeCoordinates;
  #afterCoordinates;

  constructor({ resourceId, atomIndexes, beforeCoordinates, afterCoordinates, expectedRevision }) {
    if (typeof resourceId !== "string" || resourceId.trim() === "") {
      throw new TypeError("CoordinatePatch requires a non-empty resourceId");
    }
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
      throw new RangeError("expectedRevision must be a non-negative integer");
    }
    this.resourceId = resourceId;
    this.#atomIndexes = normalizeValueIndexes(atomIndexes);
    this.#beforeCoordinates = normalizeCoordinateArray(
      beforeCoordinates,
      this.#atomIndexes.length * 3,
      "beforeCoordinates",
    );
    this.#afterCoordinates = normalizeCoordinateArray(
      afterCoordinates,
      this.#atomIndexes.length * 3,
      "afterCoordinates",
    );
    this.expectedRevision = expectedRevision;
    this.byteLength = this.#atomIndexes.byteLength
      + this.#beforeCoordinates.byteLength
      + this.#afterCoordinates.byteLength;
    Object.freeze(this);
  }

  get atomCount() { return this.#atomIndexes.length; }
  get atomIndexes() { return new Uint32Array(this.#atomIndexes); }
  get beforeCoordinates() { return new Float64Array(this.#beforeCoordinates); }
  get afterCoordinates() { return new Float64Array(this.#afterCoordinates); }
}

/** Immutable committed coordinate mutation suitable for future command history. */
export class CoordinateMutationResult {
  #atomIndexes;
  #beforeCoordinates;
  #afterCoordinates;

  constructor({ resourceId, previousRevision, committedRevision, atomIndexes, beforeCoordinates, afterCoordinates }) {
    if (typeof resourceId !== "string" || resourceId.trim() === "") {
      throw new TypeError("CoordinateMutationResult requires a non-empty resourceId");
    }
    if (!Number.isInteger(previousRevision) || previousRevision < 0) {
      throw new RangeError("previousRevision must be a non-negative integer");
    }
    if (!Number.isInteger(committedRevision) || committedRevision !== previousRevision + 1) {
      throw new RangeError("committedRevision must be exactly one greater than previousRevision");
    }
    this.resourceId = resourceId;
    this.previousRevision = previousRevision;
    this.committedRevision = committedRevision;
    this.#atomIndexes = normalizeValueIndexes(atomIndexes);
    this.#beforeCoordinates = normalizeCoordinateArray(
      beforeCoordinates,
      this.#atomIndexes.length * 3,
      "beforeCoordinates",
    );
    this.#afterCoordinates = normalizeCoordinateArray(
      afterCoordinates,
      this.#atomIndexes.length * 3,
      "afterCoordinates",
    );
    this.byteLength = this.#atomIndexes.byteLength
      + this.#beforeCoordinates.byteLength
      + this.#afterCoordinates.byteLength;
    Object.freeze(this);
  }

  get atomCount() { return this.#atomIndexes.length; }
  get atomIndexes() { return new Uint32Array(this.#atomIndexes); }
  get beforeCoordinates() { return new Float64Array(this.#beforeCoordinates); }
  get afterCoordinates() { return new Float64Array(this.#afterCoordinates); }
}

/** Authoritative molecular coordinates in Ångström with atomic revision-checked mutation. */
export class CoordinateStore {
  #coordinates;
  #revision = 0;
  #disposed = false;

  constructor(resourceId, coordinates) {
    if (typeof resourceId !== "string" || resourceId.trim() === "") {
      throw new TypeError("CoordinateStore requires a non-empty resourceId");
    }
    const normalized = coordinates instanceof Float64Array
      ? new Float64Array(coordinates)
      : Float64Array.from(coordinates ?? []);
    if (normalized.length % 3 !== 0) {
      throw new RangeError("Coordinate array length must be divisible by three");
    }
    for (let index = 0; index < normalized.length; index += 1) {
      assertFiniteNumber(normalized[index], `coordinates[${index}]`);
    }
    this.resourceId = resourceId;
    this.#coordinates = normalized;
  }

  get atomCount() {
    this.#assertActive();
    return this.#coordinates.length / 3;
  }

  get revision() {
    this.#assertActive();
    return this.#revision;
  }

  get byteLength() {
    this.#assertActive();
    return this.#coordinates.byteLength;
  }

  get disposed() {
    return this.#disposed;
  }

  get(atomIndex) {
    this.#assertAtomIndex(atomIndex);
    const offset = atomIndex * 3;
    return Object.freeze({
      x: this.#coordinates[offset],
      y: this.#coordinates[offset + 1],
      z: this.#coordinates[offset + 2],
    });
  }

  getInto(atomIndex, target) {
    this.#assertAtomIndex(atomIndex);
    if (!target || typeof target !== "object") throw new TypeError("target must be an object");
    const offset = atomIndex * 3;
    target.x = this.#coordinates[offset];
    target.y = this.#coordinates[offset + 1];
    target.z = this.#coordinates[offset + 2];
    return target;
  }

  getMany(atomIndexes) {
    const normalized = normalizeIndexes(atomIndexes, this.atomCount);
    const result = new Float64Array(normalized.length * 3);
    normalized.forEach((atomIndex, resultIndex) => {
      const sourceOffset = atomIndex * 3;
      const targetOffset = resultIndex * 3;
      result[targetOffset] = this.#coordinates[sourceOffset];
      result[targetOffset + 1] = this.#coordinates[sourceOffset + 1];
      result[targetOffset + 2] = this.#coordinates[sourceOffset + 2];
    });
    return result;
  }

  snapshot(atomIndexes = null) {
    const indexes = atomIndexes == null
      ? Uint32Array.from({ length: this.atomCount }, (_, index) => index)
      : normalizeIndexes(atomIndexes, this.atomCount);
    return new CoordinateSnapshot(indexes, this.getMany(indexes), this.#revision);
  }

  createPatch(atomIndexes, nextCoordinates, expectedRevision = this.revision) {
    const indexes = normalizeIndexes(atomIndexes, this.atomCount);
    const after = normalizeCoordinateArray(nextCoordinates, indexes.length * 3, "nextCoordinates");
    const before = this.getMany(indexes);
    return new CoordinatePatch({
      resourceId: this.resourceId,
      atomIndexes: indexes,
      beforeCoordinates: before,
      afterCoordinates: after,
      expectedRevision,
    });
  }

  commitPatch(patch) {
    this.#assertActive();
    if (!(patch instanceof CoordinatePatch)) throw new TypeError("patch must be a CoordinatePatch");
    if (patch.resourceId !== this.resourceId) throw new RangeError("Coordinate patch targets a different resource");
    if (patch.expectedRevision !== this.#revision) {
      throw new RevisionConflictError(this.resourceId, patch.expectedRevision, this.#revision);
    }

    const patchIndexes = patch.atomIndexes;
    const patchBefore = patch.beforeCoordinates;
    const patchAfter = patch.afterCoordinates;
    const indexes = normalizeIndexes(patchIndexes, this.atomCount);
    const after = normalizeCoordinateArray(patchAfter, indexes.length * 3, "afterCoordinates");
    const before = normalizeCoordinateArray(patchBefore, indexes.length * 3, "beforeCoordinates");
    const current = this.getMany(indexes);
    for (let index = 0; index < current.length; index += 1) {
      if (current[index] !== before[index]) {
        throw new RevisionConflictError(this.resourceId, patch.expectedRevision, this.#revision);
      }
    }

    indexes.forEach((atomIndex, patchIndex) => {
      const targetOffset = atomIndex * 3;
      const sourceOffset = patchIndex * 3;
      this.#coordinates[targetOffset] = after[sourceOffset];
      this.#coordinates[targetOffset + 1] = after[sourceOffset + 1];
      this.#coordinates[targetOffset + 2] = after[sourceOffset + 2];
    });
    const previousRevision = this.#revision;
    this.#revision += 1;
    return new CoordinateMutationResult({
      resourceId: this.resourceId,
      previousRevision,
      committedRevision: this.#revision,
      atomIndexes: indexes,
      beforeCoordinates: current,
      afterCoordinates: after,
    });
  }

  restoreMutation(mutation, expectedRevision = this.revision) {
    if (!(mutation instanceof CoordinateMutationResult)) {
      throw new TypeError("mutation must be a CoordinateMutationResult");
    }
    const patch = new CoordinatePatch({
      resourceId: this.resourceId,
      atomIndexes: mutation.atomIndexes,
      beforeCoordinates: mutation.afterCoordinates,
      afterCoordinates: mutation.beforeCoordinates,
      expectedRevision,
    });
    return this.commitPatch(patch);
  }

  computeBounds(atomIndexes = null) {
    const indexes = atomIndexes == null
      ? Uint32Array.from({ length: this.atomCount }, (_, index) => index)
      : normalizeIndexes(atomIndexes, this.atomCount);
    if (indexes.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const atomIndex of indexes) {
      const offset = atomIndex * 3;
      const x = this.#coordinates[offset];
      const y = this.#coordinates[offset + 1];
      const z = this.#coordinates[offset + 2];
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    }
    return Object.freeze({
      min: Object.freeze({ x: minX, y: minY, z: minZ }),
      max: Object.freeze({ x: maxX, y: maxY, z: maxZ }),
      size: Object.freeze({ x: maxX - minX, y: maxY - minY, z: maxZ - minZ }),
    });
  }

  computeCentroid(atomIndexes = null) {
    const indexes = atomIndexes == null
      ? Uint32Array.from({ length: this.atomCount }, (_, index) => index)
      : normalizeIndexes(atomIndexes, this.atomCount);
    if (indexes.length === 0) return null;
    let x = 0;
    let y = 0;
    let z = 0;
    for (const atomIndex of indexes) {
      const offset = atomIndex * 3;
      x += this.#coordinates[offset];
      y += this.#coordinates[offset + 1];
      z += this.#coordinates[offset + 2];
    }
    return Object.freeze({ x: x / indexes.length, y: y / indexes.length, z: z / indexes.length });
  }

  toFloat32Array() {
    this.#assertActive();
    return Float32Array.from(this.#coordinates);
  }

  dispose() {
    if (this.#disposed) return;
    this.#coordinates = new Float64Array(0);
    this.#disposed = true;
  }

  #assertActive() {
    if (this.#disposed) throw new DisposedResourceError("CoordinateStore", this.resourceId);
  }

  #assertAtomIndex(atomIndex) {
    this.#assertActive();
    if (!Number.isInteger(atomIndex) || atomIndex < 0 || atomIndex >= this.atomCount) {
      throw new RangeError(`Atom index is out of bounds: ${atomIndex}`);
    }
  }
}
