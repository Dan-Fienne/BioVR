import { StructureImportResult } from "./StructureDocument.js";
import { StructureInstance } from "./StructureModel.js";
import { WorkspaceState } from "./MolecularConstants.js";
import { DisposedResourceError, DuplicateIdentifierError } from "./MolecularErrors.js";
import { createInstanceId } from "./StructureIdentifiers.js";

function createStagedDefaultInstance(document, models, instances) {
  const model = models[0];
  if (model.disposed) throw new DisposedResourceError("StructureModel", model.modelId);
  model.assertIntegrity();
  const ordinal = 1;
  const instanceId = createInstanceId(model.modelId, ordinal);
  if (instances.has(instanceId)) throw new DuplicateIdentifierError("instance", instanceId);
  const instance = new StructureInstance({
    instanceId,
    modelId: model.modelId,
    displayName: document.sourceName,
  });
  instance.assertIntegrity();
  return Object.freeze({ instance, ordinal });
}

/** Single owner of all molecular documents, models, and scene-independent instances. */
export class MolecularWorkspace {
  #documents = new Map();
  #models = new Map();
  #instances = new Map();
  #instanceOrdinalByModel = new Map();
  #activeInstanceId = null;
  #compositionRevision = 0;
  #focusRevision = 0;
  #state = WorkspaceState.ACTIVE;

  get state() { return this.#state; }
  get revision() { this.#assertActive(); return this.#compositionRevision; }
  get compositionRevision() { this.#assertActive(); return this.#compositionRevision; }
  get focusRevision() { this.#assertActive(); return this.#focusRevision; }
  get activeInstanceId() { this.#assertActive(); return this.#activeInstanceId; }
  get documentCount() { this.#assertActive(); return this.#documents.size; }
  get modelCount() { this.#assertActive(); return this.#models.size; }
  get instanceCount() { this.#assertActive(); return this.#instances.size; }

  listDocuments() { this.#assertActive(); return Object.freeze([...this.#documents.values()]); }
  listModels() { this.#assertActive(); return Object.freeze([...this.#models.values()]); }
  listInstances() { this.#assertActive(); return Object.freeze([...this.#instances.values()]); }

  getDocument(documentId) { this.#assertActive(); return this.#documents.get(documentId) ?? null; }
  getModel(modelId) { this.#assertActive(); return this.#models.get(modelId) ?? null; }
  getInstance(instanceId) { this.#assertActive(); return this.#instances.get(instanceId) ?? null; }
  getActiveInstance() {
    this.#assertActive();
    return this.#activeInstanceId ? this.#instances.get(this.#activeInstanceId) ?? null : null;
  }

  requireDocument(documentId) {
    const document = this.getDocument(documentId);
    if (!document) throw new RangeError(`Unknown structure document: ${documentId}`);
    return document;
  }

  requireModel(modelId) {
    const model = this.getModel(modelId);
    if (!model) throw new RangeError(`Unknown structure model: ${modelId}`);
    return model;
  }

  requireInstance(instanceId) {
    const instance = this.getInstance(instanceId);
    if (!instance) throw new RangeError(`Unknown structure instance: ${instanceId}`);
    return instance;
  }

  /**
   * Atomically commit an independently constructed import result.
   * No workspace collection, active focus, ordinal allocator, or revision changes until every
   * document/model/default-instance invariant has been validated and staged successfully.
   */
  addImportResult(importResult, { createDefaultInstance = true } = {}) {
    this.#assertActive();
    if (!(importResult instanceof StructureImportResult)) {
      throw new TypeError("importResult must be a StructureImportResult");
    }
    importResult.assertIntegrity();
    const { document, models } = importResult;
    if (this.#documents.has(document.documentId)) {
      throw new DuplicateIdentifierError("document", document.documentId);
    }
    for (const model of models) {
      model.assertIntegrity();
      if (this.#models.has(model.modelId)) throw new DuplicateIdentifierError("model", model.modelId);
    }

    const stagedDefault = createDefaultInstance
      ? createStagedDefaultInstance(document, models, this.#instances)
      : null;

    // Commit begins only after all validation and constructor work has succeeded.
    this.#documents.set(document.documentId, document);
    for (const model of models) this.#models.set(model.modelId, model);
    const createdInstances = [];
    if (stagedDefault) {
      const { instance, ordinal } = stagedDefault;
      this.#instances.set(instance.instanceId, instance);
      this.#instanceOrdinalByModel.set(instance.modelId, ordinal);
      if (this.#activeInstanceId == null) {
        this.#activeInstanceId = instance.instanceId;
        this.#focusRevision += 1;
      }
      createdInstances.push(instance);
    }
    this.#compositionRevision += 1;
    return Object.freeze({
      document,
      models: Object.freeze([...models]),
      instances: Object.freeze(createdInstances),
      workspaceRevision: this.#compositionRevision,
      workspaceCompositionRevision: this.#compositionRevision,
      workspaceFocusRevision: this.#focusRevision,
    });
  }

  /** Create an instance without consuming an ordinal when validation or construction fails. */
  createInstance(modelId, options = {}) {
    this.#assertActive();
    if (options == null || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("instance options must be an object");
    }
    const allowedOptions = new Set(["visible", "selectable", "locked", "displayName", "setActive"]);
    for (const key of Object.keys(options)) {
      if (!allowedOptions.has(key)) throw new TypeError(`Unknown instance option: ${key}`);
    }
    const {
      visible = true,
      selectable = true,
      locked = false,
      displayName = "",
      setActive = false,
    } = options;
    const model = this.requireModel(modelId);
    model.assertIntegrity();
    const ordinal = (this.#instanceOrdinalByModel.get(modelId) ?? 0) + 1;
    const instanceId = createInstanceId(modelId, ordinal);
    if (this.#instances.has(instanceId)) throw new DuplicateIdentifierError("instance", instanceId);

    const instance = new StructureInstance({
      instanceId,
      modelId,
      visible,
      selectable,
      locked,
      displayName: displayName || `${model.metadata.title || modelId} #${ordinal}`,
    });
    instance.assertIntegrity();

    // Allocation state is committed only after the instance is fully valid.
    this.#instances.set(instanceId, instance);
    this.#instanceOrdinalByModel.set(modelId, ordinal);
    if (setActive || this.#activeInstanceId == null) {
      if (this.#activeInstanceId !== instanceId) this.#focusRevision += 1;
      this.#activeInstanceId = instanceId;
    }
    this.#compositionRevision += 1;
    return instance;
  }

  setActiveInstance(instanceId) {
    this.#assertActive();
    this.requireInstance(instanceId).assertIntegrity();
    if (this.#activeInstanceId === instanceId) return this.getActiveInstance();
    this.#activeInstanceId = instanceId;
    this.#focusRevision += 1;
    return this.getActiveInstance();
  }

  removeInstance(instanceId) {
    this.#assertActive();
    const instance = this.#instances.get(instanceId);
    if (!instance) return false;
    instance.dispose();
    this.#instances.delete(instanceId);
    if (this.#activeInstanceId === instanceId) {
      this.#activeInstanceId = this.#instances.keys().next().value ?? null;
      this.#focusRevision += 1;
    }
    this.#compositionRevision += 1;
    return true;
  }

  removeDocument(documentId) {
    this.#assertActive();
    const document = this.#documents.get(documentId);
    if (!document) return false;
    const modelIds = new Set(document.modelIds);
    const removedInstanceIds = [];
    for (const instance of [...this.#instances.values()]) {
      if (!modelIds.has(instance.modelId)) continue;
      instance.dispose();
      this.#instances.delete(instance.instanceId);
      removedInstanceIds.push(instance.instanceId);
    }
    for (const modelId of modelIds) {
      const model = this.#models.get(modelId);
      model?.dispose();
      this.#models.delete(modelId);
      this.#instanceOrdinalByModel.delete(modelId);
    }
    this.#documents.delete(documentId);
    if (this.#activeInstanceId && removedInstanceIds.includes(this.#activeInstanceId)) {
      this.#activeInstanceId = this.#instances.keys().next().value ?? null;
      this.#focusRevision += 1;
    }
    this.#compositionRevision += 1;
    return true;
  }

  clear() {
    this.#assertActive();
    for (const instance of this.#instances.values()) instance.dispose();
    for (const model of this.#models.values()) model.dispose();
    this.#instances.clear();
    this.#models.clear();
    this.#documents.clear();
    this.#instanceOrdinalByModel.clear();
    const focusChanged = this.#activeInstanceId !== null;
    this.#activeInstanceId = null;
    this.#compositionRevision += 1;
    if (focusChanged) this.#focusRevision += 1;
  }

  dispose() {
    if (this.#state === WorkspaceState.DISPOSED) return;
    this.clear();
    this.#state = WorkspaceState.DISPOSED;
  }

  #assertActive() {
    if (this.#state === WorkspaceState.DISPOSED) {
      throw new DisposedResourceError("MolecularWorkspace", "workspace");
    }
  }
}
