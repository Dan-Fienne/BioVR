import { RepresentationLifecycleState, RepresentationType } from "./RepresentationConstants.js";
import {
  RepresentationDisposedError,
  RepresentationLifecycleError,
  StaleRepresentationBuildError,
} from "./RepresentationErrors.js";
import { RepresentationResourceOwner } from "./RepresentationResourceOwner.js";
import { CompositeStructureRepresentation } from "./primitives/CompositeStructureRepresentation.js";

/** Runtime representation lifecycle with revision capture, stale-result rejection, and owned cleanup. */
export class RepresentationInstance {
  #state = RepresentationLifecycleState.CREATED;
  #runtime = null;
  #resources = new RepresentationResourceOwner();
  #buildGeneration = 0;
  #disposed = false;
  #attached = false;

  constructor({ spec, model, instance, sceneNode, pickRegistry, visualPolicy, intentProfile }) {
    this.spec = spec;
    this.model = model;
    this.instance = instance;
    this.sceneNode = sceneNode;
    this.pickRegistry = pickRegistry;
    this.visualPolicy = visualPolicy;
    this.intentProfile = intentProfile;
    this.sourceTopologyRevision = 0;
    this.sourceCoordinateRevision = -1;
    this.sourceInstanceRevision = -1;
    this.sourceSpecRevision = 0;
    this.invalidationReason = null;
  }

  get representationId() { return this.spec.representationId; }
  get state() { return this.#state; }
  get disposed() { return this.#disposed; }
  get root() { return this.#runtime?.root ?? null; }
  get attached() { return this.#attached; }

  async build({ attach = true } = {}) {
    this.#assertState([RepresentationLifecycleState.CREATED, RepresentationLifecycleState.INVALID], "build");
    const generation = ++this.#buildGeneration;
    const expected = this.#captureSource();
    this.#state = this.#state === RepresentationLifecycleState.INVALID
      ? RepresentationLifecycleState.REBUILDING
      : RepresentationLifecycleState.BUILDING;
    try {
      await Promise.resolve();
      if (generation !== this.#buildGeneration) {
        throw new StaleRepresentationBuildError(this.representationId, generation, this.#buildGeneration);
      }
      this.#assertSource(expected);
      const runtime = this.#createRuntime();
      const result = await runtime.build();
      this.#assertSource(expected);
      this.#runtime = runtime;
      this.#resources.own(() => runtime.dispose(), "runtime");
      for (const resource of result.resources) {
        this.#resources.own(resource, resource.type || resource.constructor?.name || "three-resource");
      }
      if (attach) this.attach();
      this.sourceTopologyRevision = expected.topologyRevision;
      this.sourceCoordinateRevision = expected.coordinateRevision;
      this.sourceInstanceRevision = expected.instanceRevision;
      this.sourceSpecRevision = expected.specRevision;
      this.#state = RepresentationLifecycleState.READY;
      return this;
    } catch (error) {
      this.#state = RepresentationLifecycleState.FAILED;
      try { await this.#resources.dispose(); } catch { /* original build failure remains authoritative */ }
      throw error;
    }
  }

  attach() {
    if (this.#disposed) throw new RepresentationDisposedError(this.representationId);
    if (!this.#runtime) throw new RepresentationLifecycleError(this.representationId, this.#state, "attach before build");
    if (this.#attached) return this;
    this.sceneNode.addRepresentationRoot(this.#runtime.root);
    this.#attached = true;
    return this;
  }

  attachReplacing(current) {
    if (!(current instanceof RepresentationInstance)) {
      throw new TypeError("attachReplacing requires the current RepresentationInstance");
    }
    if (this.#disposed || current.#disposed) {
      throw new RepresentationDisposedError(this.#disposed ? this.representationId : current.representationId);
    }
    if (!this.#runtime || !current.#runtime || !current.#attached || this.#attached) {
      throw new RepresentationLifecycleError(this.representationId, this.#state, "replace attached runtime");
    }
    if (this.sceneNode !== current.sceneNode) {
      throw new TypeError("Replacement representations must share one StructureSceneNode");
    }
    this.sceneNode.replaceRepresentationRoot(current.#runtime.root, this.#runtime.root);
    current.#attached = false;
    this.#attached = true;
    return this;
  }

  updateCoordinates() {
    this.#assertState([RepresentationLifecycleState.READY], "update coordinates");
    if (this.model.topologyRevision !== this.sourceTopologyRevision) {
      this.invalidate("topology_changed");
      return Object.freeze({ updated: false, rebuildRequired: true });
    }
    if (this.model.coordinateRevision === this.sourceCoordinateRevision) {
      return Object.freeze({ updated: false, rebuildRequired: false });
    }
    this.#state = RepresentationLifecycleState.UPDATING;
    try {
      this.#runtime.updateCoordinates();
      this.sourceCoordinateRevision = this.model.coordinateRevision;
      return Object.freeze({ updated: true, rebuildRequired: false });
    } finally {
      this.#state = RepresentationLifecycleState.READY;
    }
  }


  applyRigidCoordinateTransform(transformMatrix, coordinateRevision) {
    this.#assertState([RepresentationLifecycleState.READY], "apply rigid coordinate transform");
    if (!Number.isInteger(coordinateRevision) || coordinateRevision < 0) {
      throw new RangeError("coordinateRevision must be a non-negative integer");
    }
    this.#runtime.applyRigidCoordinateTransform(transformMatrix, { coordinateRevision });
    this.sourceCoordinateRevision = coordinateRevision;
    return Object.freeze({ updated: true, rebuildRequired: false, coordinateRevision });
  }

  beginTargetRigidPreview(target, previewId) {
    this.#assertState([RepresentationLifecycleState.READY], "begin target rigid preview");
    return this.#runtime.beginTargetRigidPreview(target, previewId);
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    this.#assertState([RepresentationLifecycleState.READY], "update target rigid preview");
    return this.#runtime.updateTargetRigidPreview(target, previewId, transformMatrix);
  }

  clearTargetRigidPreview(target, previewId, options = {}) {
    this.#assertState([RepresentationLifecycleState.READY], "clear target rigid preview");
    return this.#runtime.clearTargetRigidPreview(target, previewId, options);
  }

  beginTargetCoordinatePreview(target, previewId, preview) {
    this.#assertState([RepresentationLifecycleState.READY], "begin target coordinate preview");
    return this.#runtime.beginTargetCoordinatePreview(target, previewId, preview);
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    this.#assertState([RepresentationLifecycleState.READY], "update target coordinate preview");
    return this.#runtime.updateTargetCoordinatePreview(target, previewId, preview);
  }

  clearTargetCoordinatePreview(target, previewId) {
    this.#assertState([RepresentationLifecycleState.READY], "clear target coordinate preview");
    return this.#runtime.clearTargetCoordinatePreview(target, previewId);
  }

  async commitTargetCoordinateChange(
    target,
    transformMatrix,
    coordinateRevision,
    { previewId = null, coordinateCandidate = false } = {},
  ) {
    this.#assertState([RepresentationLifecycleState.READY], "commit target coordinate change");
    if (!Number.isInteger(coordinateRevision) || coordinateRevision < 0) {
      throw new RangeError("coordinateRevision must be a non-negative integer");
    }
    const result = await this.#runtime.commitTargetCoordinateChange(target, transformMatrix, {
      coordinateRevision,
      previewId,
      coordinateCandidate,
    });
    this.sourceCoordinateRevision = coordinateRevision;
    return result;
  }

  syncInstance() {
    this.#assertState([RepresentationLifecycleState.READY, RepresentationLifecycleState.INVALID], "sync instance");
    this.sceneNode.syncFromInstance(this.instance);
    this.sourceInstanceRevision = this.instance.revision;
    this.setVisible(this.spec.visible && this.instance.visible);
  }

  setVisible(visible) {
    if (this.#disposed) throw new RepresentationDisposedError(this.representationId);
    this.#runtime?.setVisible(Boolean(visible));
  }

  invalidate(reason) {
    if (this.#disposed) return;
    if (this.#state === RepresentationLifecycleState.READY) this.#state = RepresentationLifecycleState.INVALID;
    this.invalidationReason = String(reason || "unknown");
  }

  diagnostics() {
    return Object.freeze({
      representationId: this.representationId,
      state: this.#state,
      attached: this.#attached,
      topologyRevision: this.sourceTopologyRevision,
      coordinateRevision: this.sourceCoordinateRevision,
      instanceRevision: this.sourceInstanceRevision,
      specRevision: this.sourceSpecRevision,
      invalidationReason: this.invalidationReason,
      resources: this.#resources.size,
      ...(this.#runtime?.diagnostics() ?? {}),
    });
  }

  async dispose() {
    if (this.#disposed) return;
    this.#state = RepresentationLifecycleState.DISPOSING;
    this.#buildGeneration += 1;
    const root = this.#runtime?.root ?? null;
    if (root && this.#attached) {
      this.sceneNode.removeRepresentationRoot(root);
      this.#attached = false;
    }
    await this.#resources.dispose();
    this.#runtime = null;
    this.#disposed = true;
    this.#state = RepresentationLifecycleState.DISPOSED;
  }

  #createRuntime() {
    if (this.spec.type !== RepresentationType.COMPOSITE) {
      throw new RepresentationLifecycleError(
        this.representationId,
        this.#state,
        `build unsupported type ${this.spec.type}`,
      );
    }
    return new CompositeStructureRepresentation({
      model: this.model,
      instance: this.instance,
      spec: this.spec,
      pickRegistry: this.pickRegistry,
      visualPolicy: this.visualPolicy,
      intentProfile: this.intentProfile,
    });
  }

  #captureSource() {
    this.model.assertIntegrity();
    this.instance.assertIntegrity();
    return Object.freeze({
      topologyRevision: this.model.topologyRevision,
      coordinateRevision: this.model.coordinateRevision,
      instanceRevision: this.instance.revision,
      specRevision: this.spec.specRevision,
    });
  }

  #assertSource(expected) {
    const actual = this.#captureSource();
    if (Object.keys(expected).some((key) => expected[key] !== actual[key])) {
      throw new StaleRepresentationBuildError(this.representationId, expected, actual);
    }
  }

  #assertState(states, operation) {
    if (this.#disposed) throw new RepresentationDisposedError(this.representationId);
    if (!states.includes(this.#state)) {
      throw new RepresentationLifecycleError(this.representationId, this.#state, operation);
    }
  }
}
