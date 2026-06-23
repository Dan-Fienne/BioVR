import { CoordinateStore } from "./CoordinateStore.js";
import { LifecycleState } from "./MolecularConstants.js";
import { DisposedResourceError, RevisionConflictError } from "./MolecularErrors.js";

export class StructureModel {
  #state = LifecycleState.ACTIVE;

  constructor({ modelId, documentId, modelOrdinal, topology, coordinates, metadata = {}, provenance = {} }) {
    if (!modelId || !documentId) throw new TypeError("StructureModel requires modelId and documentId");
    if (!Number.isInteger(modelOrdinal) || modelOrdinal < 1) {
      throw new RangeError("modelOrdinal must be a positive integer");
    }
    if (!topology || typeof topology.atomCount !== "number") {
      throw new TypeError("StructureModel requires a StructureTopology");
    }
    this.modelId = modelId;
    this.documentId = documentId;
    this.modelOrdinal = modelOrdinal;
    this.topology = topology;
    this.coordinates = coordinates instanceof CoordinateStore
      ? coordinates
      : new CoordinateStore(modelId, coordinates);
    if (this.coordinates.atomCount !== topology.atomCount) {
      throw new RangeError("Topology atom count and coordinate count must match");
    }
    this.metadata = Object.freeze({ ...metadata });
    this.provenance = Object.freeze({ ...provenance });
    this.topologyRevision = 1;
  }

  get lifecycleState() { return this.#state; }
  get disposed() { return this.#state === LifecycleState.DISPOSED; }
  get coordinateRevision() { this.#assertActive(); return this.coordinates.revision; }

  assertIntegrity() {
    this.#assertActive();
    if (this.coordinates.disposed) throw new DisposedResourceError("CoordinateStore", this.modelId);
    if (this.coordinates.atomCount !== this.topology.atomCount) {
      throw new RangeError("Topology atom count and coordinate count must match");
    }
    if (!Number.isInteger(this.topologyRevision) || this.topologyRevision < 1) {
      throw new RangeError("topologyRevision must be a positive integer");
    }
    return true;
  }

  createCoordinatePatch(atomIndexes, nextCoordinates, expectedRevision = this.coordinateRevision) {
    this.#assertActive();
    return this.coordinates.createPatch(atomIndexes, nextCoordinates, expectedRevision);
  }

  commitCoordinatePatch(patch) {
    this.#assertActive();
    return this.coordinates.commitPatch(patch);
  }

  restoreCoordinateMutation(mutation, expectedRevision = this.coordinateRevision) {
    this.#assertActive();
    return this.coordinates.restoreMutation(mutation, expectedRevision);
  }

  assertTopologyRevision(expectedRevision) {
    this.#assertActive();
    if (expectedRevision !== this.topologyRevision) {
      throw new RevisionConflictError(this.modelId, expectedRevision, this.topologyRevision);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.coordinates.dispose();
    this.#state = LifecycleState.DISPOSED;
  }

  #assertActive() {
    if (this.disposed) throw new DisposedResourceError("StructureModel", this.modelId);
  }
}

/**
 * Scene-independent projection identity for one molecular model.
 * Scientific position lives exclusively in StructureModel.coordinates.
 */
export class StructureInstance {
  #revision = 0;
  #disposed = false;
  #visible;
  #selectable;
  #locked;

  constructor({ instanceId, modelId, visible = true, selectable = true, locked = false, displayName = "" }) {
    if (!instanceId || !modelId) throw new TypeError("StructureInstance requires instanceId and modelId");
    this.instanceId = instanceId;
    this.modelId = modelId;
    this.#visible = Boolean(visible);
    this.#selectable = Boolean(selectable);
    this.#locked = Boolean(locked);
    this.displayName = String(displayName || instanceId);
  }

  get revision() { this.#assertActive(); return this.#revision; }
  get disposed() { return this.#disposed; }
  get visible() { this.#assertActive(); return this.#visible; }
  get selectable() { this.#assertActive(); return this.#selectable; }
  get locked() { this.#assertActive(); return this.#locked; }

  assertIntegrity() {
    this.#assertActive();
    if (!this.instanceId || !this.modelId) throw new RangeError("StructureInstance identity is invalid");
    return true;
  }

  setVisibility(visible, expectedRevision = this.revision) {
    return this.#setFlag("visible", Boolean(visible), expectedRevision);
  }

  setSelectable(selectable, expectedRevision = this.revision) {
    return this.#setFlag("selectable", Boolean(selectable), expectedRevision);
  }

  setLocked(locked, expectedRevision = this.revision) {
    return this.#setFlag("locked", Boolean(locked), expectedRevision);
  }

  dispose() { this.#disposed = true; }

  #setFlag(name, value, expectedRevision) {
    this.#assertActive();
    this.#assertRevision(expectedRevision);
    const before = name === "visible" ? this.#visible : name === "selectable" ? this.#selectable : this.#locked;
    if (before === value) {
      return Object.freeze({
        instanceId: this.instanceId,
        field: name,
        previousRevision: this.#revision,
        committedRevision: this.#revision,
        before,
        after: value,
        changed: false,
      });
    }
    if (name === "visible") this.#visible = value;
    else if (name === "selectable") this.#selectable = value;
    else this.#locked = value;
    const previousRevision = this.#revision;
    this.#revision += 1;
    return Object.freeze({
      instanceId: this.instanceId,
      field: name,
      previousRevision,
      committedRevision: this.#revision,
      before,
      after: value,
      changed: true,
    });
  }

  #assertRevision(expectedRevision) {
    if (expectedRevision !== this.#revision) {
      throw new RevisionConflictError(this.instanceId, expectedRevision, this.#revision);
    }
  }

  #assertActive() {
    if (this.#disposed) throw new DisposedResourceError("StructureInstance", this.instanceId);
  }
}
