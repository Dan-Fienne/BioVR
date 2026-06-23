import * as THREE from "three";
import { RepresentationInstance } from "./RepresentationInstance.js";
import { RepresentationSpec } from "./RepresentationSpec.js";
import { DuplicateRepresentationError, UnknownRepresentationResourceError } from "./RepresentationErrors.js";
import { ElementVisualPolicy } from "./style/ElementVisualPolicy.js";
import { IntentVisualPolicy } from "./style/IntentVisualPolicy.js";
import { createOpaqueId } from "../project/shared/ImmutableJson.js";
import { RigidTransform3D } from "../domain/molecular/RigidTransform3D.js";
import { MolecularProjectionTarget } from "./targeting/MolecularProjectionTarget.js";

const InstanceRuntimeState = Object.freeze({
  ACTIVE: "active",
  RETIRING: "retiring",
  REMOVED: "removed",
});

/** Unique owner of runtime Three.js representations. It never authors project or molecular state. */
export class RepresentationManager {
  #workspace;
  #canvas;
  #pickRegistry;
  #visualPolicy = new ElementVisualPolicy();
  #intentPolicy = new IntentVisualPolicy();
  #representations = new Map();
  #representationIdByInstance = new Map();
  #operationQueues = new Map();
  #instanceEpochs = new Map();
  #instanceStates = new Map();
  #preparedReplacements = new Map();
  #projectionIssues = [];
  #targetPreviewByModelId = new Map();
  #disposed = false;

  constructor({ workspace, canvas, pickRegistry }) {
    if (!workspace || !canvas || !pickRegistry) {
      throw new TypeError("RepresentationManager requires workspace, canvas, and pick registry");
    }
    this.#workspace = workspace;
    this.#canvas = canvas;
    this.#pickRegistry = pickRegistry;
  }

  get count() { this.#assertActive(); return this.#representations.size; }
  list() { this.#assertActive(); return Object.freeze([...this.#representations.values()]); }
  get(representationId) { this.#assertActive(); return this.#representations.get(representationId) ?? null; }

  hasInstance(instanceId) {
    this.#assertActive();
    const key = String(instanceId);
    return this.#instanceStates.get(key) === InstanceRuntimeState.ACTIVE
      && this.#representationIdByInstance.has(key);
  }

  async attachInstance(instanceId, spec, { intent = "design" } = {}) {
    this.#assertActive();
    if (!(spec instanceof RepresentationSpec)) throw new TypeError("attachInstance requires RepresentationSpec");
    const key = String(instanceId);
    if (spec.instanceId !== key) throw new TypeError("RepresentationSpec instance identity does not match attach target");
    const epoch = this.#beginInstanceLifetime(key);
    const instance = this.#workspace.requireInstance(key);
    const model = this.#workspace.requireModel(instance.modelId);
    if (this.#representations.has(spec.representationId)) {
      throw new DuplicateRepresentationError(spec.representationId);
    }
    const sceneNode = this.#canvas.createStructureNode(instance);
    const runtime = this.#createRuntime({ spec, model, instance, sceneNode, intent });
    try {
      await runtime.build();
      this.#assertCurrentLifetime(key, epoch);
      runtime.syncInstance();
      this.#commitRuntime(runtime);
      this.#canvas.scheduleRender();
      return runtime;
    } catch (error) {
      try { await runtime.dispose(); } catch { /* preserve authoritative attach error */ }
      this.#canvas.removeStructureNode(key);
      if (this.#instanceEpochs.get(key) === epoch) this.#instanceStates.set(key, InstanceRuntimeState.REMOVED);
      throw error;
    }
  }

  requireForInstance(instanceId) {
    this.#assertActive();
    const key = String(instanceId);
    const id = this.#representationIdByInstance.get(key);
    if (!id) throw new UnknownRepresentationResourceError("instance representation", key);
    const runtime = this.#representations.get(id);
    if (!runtime) throw new UnknownRepresentationResourceError("representation", id);
    return runtime;
  }

  async prepareReplacement(instanceId, nextSpec, { intent = "design" } = {}) {
    if (!(nextSpec instanceof RepresentationSpec)) {
      throw new TypeError("prepareReplacement requires RepresentationSpec");
    }
    const key = String(instanceId);
    const prepared = await this.#enqueueActive(key, async () => {
      const lifecycleEpoch = this.#instanceEpochs.get(key);
      const current = this.requireForInstance(key);
      if (nextSpec.instanceId !== key || nextSpec.representationId !== current.representationId) {
        throw new TypeError("Replacement representation identity must remain stable");
      }
      const instance = this.#workspace.requireInstance(key);
      const model = this.#workspace.requireModel(instance.modelId);
      const sceneNode = this.#canvas.requireStructureNode(key);
      const replacement = this.#createRuntime({
        spec: nextSpec,
        model,
        instance,
        sceneNode,
        intent,
      });
      await replacement.build({ attach: false });
      if (this.#instanceEpochs.get(key) !== lifecycleEpoch || this.#instanceStates.get(key) !== InstanceRuntimeState.ACTIVE) {
        await replacement.dispose();
        throw new UnknownRepresentationResourceError("retired instance representation", key);
      }
      const token = createOpaqueId("representation-prepared");
      this.#preparedReplacements.set(token, Object.freeze({
        token,
        instanceId: key,
        lifecycleEpoch,
        current,
        replacement,
      }));
      return Object.freeze({
        token,
        instanceId: key,
        representationId: nextSpec.representationId,
        specRevision: nextSpec.specRevision,
      });
    });
    if (!prepared) throw new UnknownRepresentationResourceError("active instance representation", key);
    return prepared;
  }

  async activatePreparedReplacement(handle) {
    const record = this.#requirePrepared(handle);
    return this.#enqueueActive(record.instanceId, async () => {
      const currentRecord = this.#requirePrepared(handle);
      if (
        this.#instanceEpochs.get(currentRecord.instanceId) !== currentRecord.lifecycleEpoch
        || this.requireForInstance(currentRecord.instanceId) !== currentRecord.current
      ) {
        await this.discardPreparedReplacement(handle);
        throw new UnknownRepresentationResourceError("stale prepared replacement", currentRecord.instanceId);
      }
      const { current, replacement, instanceId, token } = currentRecord;
      try {
        replacement.attachReplacing(current);
        replacement.syncInstance();
      } catch (error) {
        this.#preparedReplacements.delete(token);
        if (replacement.attached && !current.attached) {
          try { current.attachReplacing(replacement); } catch (rollbackError) {
            this.#recordProjectionIssue("representation.swap_rollback_failed", instanceId, rollbackError);
          }
        }
        try { await replacement.dispose(); } catch { /* preserve activation failure */ }
        throw error;
      }

      this.#representations.set(replacement.representationId, replacement);
      this.#representationIdByInstance.set(instanceId, replacement.representationId);
      this.#preparedReplacements.delete(token);
      try {
        await current.dispose();
      } catch (error) {
        this.#recordProjectionIssue("representation.old_runtime_dispose_failed", instanceId, error);
      }
      this.#canvas.scheduleRender();
      return replacement;
    });
  }

  async discardPreparedReplacement(handle) {
    if (!handle?.token) return false;
    const record = this.#preparedReplacements.get(String(handle.token));
    if (!record) return false;
    this.#preparedReplacements.delete(record.token);
    await record.replacement.dispose();
    return true;
  }


  beginTargetRigidPreview(targetValue, previewId) {
    this.#assertActive();
    const target = MolecularProjectionTarget.from(targetValue);
    const previewKey = String(previewId);
    const active = this.#targetPreviewByModelId.get(target.modelId);
    if (active && active.previewId !== previewKey) {
      throw new Error(`Model already has an active molecular target preview: ${target.modelId}`);
    }

    const started = [];
    try {
      if (target.isWholeStructure) {
        for (const instance of this.#workspace.listInstances()) {
          if (instance.modelId !== target.modelId || !this.hasInstance(instance.instanceId)) continue;
          const sceneNode = this.#canvas.requireStructureNode(instance.instanceId);
          sceneNode.beginRigidPreview(previewKey);
          started.push(Object.freeze({ kind: "scene_node", value: sceneNode }));
        }
      } else {
        for (const runtime of this.#representations.values()) {
          if (runtime.model.modelId !== target.modelId) continue;
          runtime.beginTargetRigidPreview(target, previewKey);
          started.push(Object.freeze({ kind: "runtime", value: runtime }));
        }
      }
      this.#targetPreviewByModelId.set(target.modelId, Object.freeze({ previewId: previewKey, target }));
      this.#canvas.scheduleRender();
      return true;
    } catch (error) {
      for (const record of started.reverse()) {
        try {
          if (record.kind === "scene_node") record.value.clearRigidPreview(previewKey);
          else record.value.clearTargetRigidPreview(target, previewKey);
        } catch { /* preserve begin failure */ }
      }
      this.#targetPreviewByModelId.delete(target.modelId);
      this.#canvas.scheduleRender();
      throw error;
    }
  }

  updateTargetRigidPreview(targetValue, previewId, transform) {
    this.#assertActive();
    const target = MolecularProjectionTarget.from(targetValue);
    const previewKey = String(previewId);
    const active = this.#targetPreviewByModelId.get(target.modelId);
    if (!active || active.previewId !== previewKey || active.target.identityKey !== target.identityKey) {
      throw new Error("Molecular target preview identity mismatch");
    }
    const normalized = RigidTransform3D.from(transform);
    if (target.isWholeStructure) {
      const payload = normalized.toJSON();
      for (const instance of this.#workspace.listInstances()) {
        if (instance.modelId !== target.modelId || !this.hasInstance(instance.instanceId)) continue;
        this.#canvas.requireStructureNode(instance.instanceId).updateRigidPreview(previewKey, payload);
      }
    } else {
      const matrix = new THREE.Matrix4().fromArray(normalized.toMatrix4());
      for (const runtime of this.#representations.values()) {
        if (runtime.model.modelId !== target.modelId) continue;
        runtime.updateTargetRigidPreview(target, previewKey, matrix);
      }
    }
    this.#canvas.scheduleRender();
    return normalized.toJSON();
  }

  clearTargetRigidPreview(targetValue, previewId) {
    this.#assertActive();
    const target = MolecularProjectionTarget.from(targetValue);
    const previewKey = String(previewId);
    const active = this.#targetPreviewByModelId.get(target.modelId);
    if (!active || active.previewId !== previewKey || active.target.identityKey !== target.identityKey) return false;
    if (target.isWholeStructure) {
      for (const instance of this.#workspace.listInstances()) {
        if (instance.modelId !== target.modelId || !this.hasInstance(instance.instanceId)) continue;
        this.#canvas.requireStructureNode(instance.instanceId).clearRigidPreview(previewKey);
      }
    } else {
      for (const runtime of this.#representations.values()) {
        if (runtime.model.modelId !== target.modelId) continue;
        runtime.clearTargetRigidPreview(target, previewKey);
      }
    }
    this.#targetPreviewByModelId.delete(target.modelId);
    this.#canvas.scheduleRender();
    return true;
  }


  beginTargetCoordinatePreview(targetValue, previewId, preview) {
    this.#assertActive();
    const target = MolecularProjectionTarget.from(targetValue);
    const previewKey = String(previewId);
    const active = this.#targetPreviewByModelId.get(target.modelId);
    if (active && active.previewId !== previewKey) {
      throw new Error(`Model already has an active molecular target preview: ${target.modelId}`);
    }
    this.#targetPreviewByModelId.set(target.modelId, Object.freeze({
      previewId: previewKey,
      target,
      kind: "coordinate_candidate",
      previewDescriptor: preview?.previewDescriptor ?? null,
    }));
    for (const runtime of this.#representations.values()) {
      if (runtime.model.modelId !== target.modelId) continue;
      runtime.beginTargetCoordinatePreview?.(target, previewKey, preview);
    }
    this.#canvas.scheduleRender();
    return true;
  }

  updateTargetCoordinatePreview(targetValue, previewId, preview) {
    this.#assertActive();
    const target = MolecularProjectionTarget.from(targetValue);
    const previewKey = String(previewId);
    const active = this.#targetPreviewByModelId.get(target.modelId);
    if (!active || active.previewId !== previewKey || active.target.identityKey !== target.identityKey) {
      throw new Error("Molecular target coordinate preview identity mismatch");
    }
    this.#targetPreviewByModelId.set(target.modelId, Object.freeze({
      previewId: previewKey,
      target,
      kind: "coordinate_candidate",
      previewDescriptor: preview?.previewDescriptor ?? null,
    }));
    for (const runtime of this.#representations.values()) {
      if (runtime.model.modelId !== target.modelId) continue;
      runtime.updateTargetCoordinatePreview?.(target, previewKey, preview);
    }
    this.#canvas.scheduleRender();
    return preview;
  }

  clearTargetCoordinatePreview(targetValue, previewId) {
    this.#assertActive();
    const target = MolecularProjectionTarget.from(targetValue);
    const previewKey = String(previewId);
    const active = this.#targetPreviewByModelId.get(target.modelId);
    if (!active || active.previewId !== previewKey || active.target.identityKey !== target.identityKey) return false;
    for (const runtime of this.#representations.values()) {
      if (runtime.model.modelId !== target.modelId) continue;
      runtime.clearTargetCoordinatePreview?.(target, previewKey);
    }
    this.#targetPreviewByModelId.delete(target.modelId);
    this.#canvas.scheduleRender();
    return true;
  }

  async commitTargetCoordinateChange(
    targetValue,
    { previewId = null, transform = null, coordinateRevision, coordinateCandidate = false } = {},
  ) {
    this.#assertActive();
    const target = MolecularProjectionTarget.from(targetValue);
    const normalized = transform == null ? RigidTransform3D.identity() : RigidTransform3D.from(transform);
    const matrix = new THREE.Matrix4().fromArray(normalized.toMatrix4());
    const outcomes = [];
    if (target.isWholeStructure && !coordinateCandidate) {
      for (const runtime of this.#representations.values()) {
        if (runtime.model.modelId !== target.modelId) continue;
        outcomes.push(runtime.applyRigidCoordinateTransform(matrix, coordinateRevision));
      }
      if (previewId) this.clearTargetRigidPreview(target, previewId);
    } else {
      for (const runtime of this.#representations.values()) {
        if (runtime.model.modelId !== target.modelId) continue;
        outcomes.push(await runtime.commitTargetCoordinateChange(
          target,
          matrix,
          coordinateRevision,
          { previewId, coordinateCandidate },
        ));
      }
      if (previewId) this.#targetPreviewByModelId.delete(target.modelId);
    }
    this.#canvas.scheduleRender();
    return Object.freeze(outcomes);
  }

  syncInstance(instanceId) {
    if (!this.hasInstance(instanceId)) return null;
    const runtime = this.requireForInstance(instanceId);
    runtime.syncInstance();
    this.#canvas.scheduleRender();
    return runtime;
  }

  syncCoordinates(modelId) {
    const outcomes = [];
    for (const runtime of this.#representations.values()) {
      if (runtime.model.modelId !== modelId) continue;
      outcomes.push(runtime.updateCoordinates());
    }
    this.#canvas.scheduleRender();
    return Object.freeze(outcomes);
  }

  async removeInstances(instanceIds, options = {}) {
    const unique = [...new Set(instanceIds.map((value) => String(value)))];
    const results = [];
    for (const instanceId of unique) results.push(await this.removeInstance(instanceId, options));
    return Object.freeze(results);
  }

  async removeInstance(instanceId, { removeSceneNode = true } = {}) {
    this.#assertActive();
    const key = String(instanceId);
    if (!this.#representationIdByInstance.has(key) && !this.#operationQueues.has(key)) {
      this.#instanceStates.set(key, InstanceRuntimeState.REMOVED);
      return false;
    }
    const epoch = this.#retireInstanceLifetime(key);
    return this.#enqueue(key, () => this.#removeInstanceNow(key, { removeSceneNode }), {
      allowRetiring: true,
      epoch,
    });
  }

  async #removeInstanceNow(instanceId, { removeSceneNode = true } = {}) {
    this.#assertActive();
    for (const [token, record] of [...this.#preparedReplacements.entries()]) {
      if (record.instanceId !== instanceId) continue;
      this.#preparedReplacements.delete(token);
      try { await record.replacement.dispose(); } catch (error) {
        this.#recordProjectionIssue("representation.prepared_dispose_failed", instanceId, error);
      }
    }
    const id = this.#representationIdByInstance.get(instanceId);
    const runtime = id ? this.#representations.get(id) : null;
    if (runtime) await runtime.dispose();
    if (id) this.#representations.delete(id);
    this.#representationIdByInstance.delete(instanceId);
    this.#pickRegistry.unregisterInstance(instanceId);
    if (removeSceneNode) this.#canvas.removeStructureNode(instanceId);
    this.#instanceStates.set(instanceId, InstanceRuntimeState.REMOVED);
    this.#canvas.scheduleRender();
    return Boolean(id || runtime);
  }

  diagnostics() {
    this.#assertActive();
    return Object.freeze({
      representations: this.#representations.size,
      pendingInstanceOperations: this.#operationQueues.size,
      preparedReplacements: this.#preparedReplacements.size,
      retiringInstances: [...this.#instanceStates.values()].filter((state) => state === InstanceRuntimeState.RETIRING).length,
      projectionIssues: Object.freeze([...this.#projectionIssues]),
      activeTargetPreviews: this.#targetPreviewByModelId.size,
      items: Object.freeze(this.list().map((item) => item.diagnostics())),
    });
  }

  async dispose() {
    if (this.#disposed) return;
    const failures = [];
    for (const handle of [...this.#preparedReplacements.values()].map((record) => ({ token: record.token }))) {
      try { await this.discardPreparedReplacement(handle); } catch (error) { failures.push(error); }
    }
    for (const instanceId of [...this.#representationIdByInstance.keys()].reverse()) {
      try { await this.removeInstance(instanceId); } catch (error) { failures.push(error); }
    }
    this.#targetPreviewByModelId.clear();
    this.#operationQueues.clear();
    this.#instanceEpochs.clear();
    this.#instanceStates.clear();
    this.#disposed = true;
    if (failures.length) throw new AggregateError(failures, "RepresentationManager cleanup failed");
  }

  #createRuntime({ spec, model, instance, sceneNode, intent }) {
    const effectiveSpec = spec.style.intent === intent
      ? spec
      : new RepresentationSpec({
        ...spec,
        style: { ...spec.style, intent },
        specRevision: spec.specRevision,
      });
    return new RepresentationInstance({
      spec: effectiveSpec,
      model,
      instance,
      sceneNode,
      pickRegistry: this.#pickRegistry,
      visualPolicy: this.#visualPolicy,
      intentProfile: this.#intentPolicy.profileFor(intent),
    });
  }

  #commitRuntime(runtime) {
    this.#representations.set(runtime.representationId, runtime);
    this.#representationIdByInstance.set(runtime.instance.instanceId, runtime.representationId);
  }

  #requirePrepared(handle) {
    this.#assertActive();
    const token = String(handle?.token ?? "");
    const record = this.#preparedReplacements.get(token);
    if (!record) throw new UnknownRepresentationResourceError("prepared representation replacement", token);
    return record;
  }

  #recordProjectionIssue(code, instanceId, error) {
    this.#projectionIssues.push(Object.freeze({
      code,
      instanceId,
      message: String(error?.message ?? error).slice(0, 512),
      occurredAt: new Date().toISOString(),
    }));
    if (this.#projectionIssues.length > 20) this.#projectionIssues.splice(0, this.#projectionIssues.length - 20);
  }

  #beginInstanceLifetime(instanceId) {
    const epoch = (this.#instanceEpochs.get(instanceId) ?? 0) + 1;
    this.#instanceEpochs.set(instanceId, epoch);
    this.#instanceStates.set(instanceId, InstanceRuntimeState.ACTIVE);
    return epoch;
  }

  #retireInstanceLifetime(instanceId) {
    const epoch = (this.#instanceEpochs.get(instanceId) ?? 0) + 1;
    this.#instanceEpochs.set(instanceId, epoch);
    this.#instanceStates.set(instanceId, InstanceRuntimeState.RETIRING);
    return epoch;
  }

  #assertCurrentLifetime(instanceId, epoch) {
    if (this.#instanceEpochs.get(instanceId) !== epoch || this.#instanceStates.get(instanceId) !== InstanceRuntimeState.ACTIVE) {
      throw new UnknownRepresentationResourceError("retired instance representation", instanceId);
    }
  }

  #enqueueActive(instanceId, operation) {
    const key = String(instanceId);
    const epoch = this.#instanceEpochs.get(key);
    if (epoch == null || this.#instanceStates.get(key) !== InstanceRuntimeState.ACTIVE) return Promise.resolve(null);
    return this.#enqueue(key, operation, { epoch, allowRetiring: false });
  }

  #enqueue(instanceId, operation, { epoch, allowRetiring }) {
    this.#assertActive();
    const key = String(instanceId);
    const previous = this.#operationQueues.get(key) ?? Promise.resolve();
    const guarded = async () => {
      const currentEpoch = this.#instanceEpochs.get(key);
      const state = this.#instanceStates.get(key);
      if (currentEpoch !== epoch) return null;
      if (!allowRetiring && state !== InstanceRuntimeState.ACTIVE) return null;
      if (allowRetiring && state !== InstanceRuntimeState.RETIRING) return null;
      if (!allowRetiring && !this.#representationIdByInstance.has(key)) return null;
      return operation();
    };
    const next = previous.catch(() => undefined).then(guarded);
    this.#operationQueues.set(key, next);
    void next.finally(() => {
      if (this.#operationQueues.get(key) === next) this.#operationQueues.delete(key);
    }).catch(() => undefined);
    return next;
  }

  #assertActive() { if (this.#disposed) throw new Error("RepresentationManager is disposed"); }
}
