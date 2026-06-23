import { StructureImportResult } from "../../domain/molecular/StructureDocument.js";
import { ProjectAtomicityError } from "../domain/ProjectErrors.js";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";

const INSTANCE_SPACING_ANGSTROM = 24;

function placementOffset(index) {
  if (index === 0) return 0;
  const magnitude = Math.ceil(index / 2) * INSTANCE_SPACING_ANGSTROM;
  return index % 2 === 1 ? magnitude : -magnitude;
}

/** Approved non-history mutation boundary for structure import and removal. */
export class ProjectWorkspaceOperations {
  #workspace;
  #representationState;
  #projection;
  #representationPolicy;
  #intentController;

  constructor({ workspace, representationState, projection, representationPolicy, intentController }) {
    this.#workspace = workspace;
    this.#representationState = representationState;
    this.#projection = projection;
    this.#representationPolicy = representationPolicy;
    this.#intentController = intentController;
  }

  async importStructure(importResult, { setActive = true } = {}) {
    if (!(importResult instanceof StructureImportResult)) {
      throw new TypeError("importStructure requires StructureImportResult");
    }
    const commit = this.#workspace.addImportResult(importResult, { createDefaultInstance: true });
    const instances = [...commit.instances];
    const registered = [];
    const attached = [];
    try {
      for (const model of commit.models.slice(1)) {
        instances.push(this.#workspace.createInstance(model.modelId, { setActive: false }));
      }
      this.#placeNewModels(instances);
      for (const instance of instances) {
        const model = this.#workspace.requireModel(instance.modelId);
        const spec = this.#representationPolicy.createDefaultSpec(
          instance,
          model,
          this.#intentController.intent,
        );
        this.#representationState.register(spec);
        registered.push(instance.instanceId);
        await this.#projection.attachInstance(instance.instanceId, spec, {
          intent: this.#intentController.intent,
        });
        attached.push(instance.instanceId);
      }
      if (setActive && instances.length > 0) this.#workspace.setActiveInstance(instances[0].instanceId);
      return Object.freeze({
        importResult,
        commit,
        instances: Object.freeze(instances),
        instanceIds: Object.freeze(instances.map((instance) => instance.instanceId)),
      });
    } catch (error) {
      const rollbackFailures = [];
      for (const instanceId of attached.reverse()) {
        try { await this.#projection.removeInstance(instanceId); } catch (rollbackError) { rollbackFailures.push(rollbackError); }
      }
      for (const instanceId of registered.reverse()) {
        try { this.#representationState.remove(instanceId); } catch (rollbackError) { rollbackFailures.push(rollbackError); }
      }
      try { this.#workspace.removeDocument(commit.document.documentId); } catch (rollbackError) { rollbackFailures.push(rollbackError); }
      if (rollbackFailures.length) {
        throw new ProjectAtomicityError("workspace.import", rollbackFailures, { cause: error });
      }
      throw error;
    }
  }

  async removeDocument(documentId) {
    const key = String(documentId);
    const document = this.#workspace.requireDocument(key);
    const modelIds = new Set(document.modelIds);
    const instances = this.#workspace.listInstances().filter((instance) => modelIds.has(instance.modelId));
    const specs = instances.map((instance) => this.#representationState.require(instance.instanceId));
    const removedRuntimeIds = [];
    try {
      for (const instance of instances) {
        await this.#projection.removeInstance(instance.instanceId);
        removedRuntimeIds.push(instance.instanceId);
      }
    } catch (error) {
      const rollbackFailures = await this.#restoreRuntime(
        instances.filter((instance) => removedRuntimeIds.includes(instance.instanceId)),
        specs,
      );
      if (rollbackFailures.length) {
        throw new ProjectAtomicityError("workspace.remove.prepare", rollbackFailures, { cause: error });
      }
      throw error;
    }

    const removedSpecs = [];
    try {
      for (const instance of instances) {
        const removed = this.#representationState.remove(instance.instanceId);
        if (removed) removedSpecs.push(removed);
      }
      const removed = this.#workspace.removeDocument(key);
      if (!removed) throw new Error(`Structure document was not removed: ${key}`);
      return Object.freeze({
        documentId: key,
        instanceIds: Object.freeze(instances.map((instance) => instance.instanceId)),
        removed: true,
      });
    } catch (error) {
      const rollbackFailures = [];
      for (const spec of removedSpecs) {
        try { this.#representationState.register(spec); } catch (rollbackError) { rollbackFailures.push(rollbackError); }
      }
      rollbackFailures.push(...await this.#restoreRuntime(instances, specs));
      if (rollbackFailures.length) {
        throw new ProjectAtomicityError("workspace.remove.commit", rollbackFailures, { cause: error });
      }
      throw error;
    }
  }

  async #restoreRuntime(instances, specs) {
    const failures = [];
    const specByInstance = new Map(specs.map((spec) => [spec.instanceId, spec]));
    for (const instance of instances) {
      if (this.#projection.hasInstance(instance.instanceId)) continue;
      try {
        await this.#projection.attachInstance(
          instance.instanceId,
          specByInstance.get(instance.instanceId),
          { intent: this.#intentController.intent },
        );
      } catch (error) {
        failures.push(error);
      }
    }
    return failures;
  }

  #placeNewModels(instances) {
    const uniqueModelIds = [...new Set(instances.map((instance) => instance.modelId))];
    const allModelIds = [...new Set(this.#workspace.listInstances().map((instance) => instance.modelId))];
    const firstNewIndex = Math.max(allModelIds.length - uniqueModelIds.length, 0);
    uniqueModelIds.forEach((modelId, index) => {
      const x = placementOffset(firstNewIndex + index);
      if (x === 0) return;
      const model = this.#workspace.requireModel(modelId);
      const snapshot = model.coordinates.snapshot();
      const transform = new RigidTransform3D({ translation: [x, 0, 0] });
      const patch = model.createCoordinatePatch(
        snapshot.atomIndexes,
        transform.applyToCoordinates(snapshot.coordinates),
        snapshot.revision,
      );
      model.commitCoordinatePatch(patch);
    });
  }
}
