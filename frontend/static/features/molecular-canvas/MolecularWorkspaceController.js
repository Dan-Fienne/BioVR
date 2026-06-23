import { ProjectCommandType } from "../../project/command/CommandTypes.js";

/** UI-facing application controller. It exposes intent-level operations, never mutable owners. */
export class MolecularWorkspaceController {
  #projectSession;
  #workspace;
  #representationState;
  #selectionManager;
  #interactionCoordinator = null;
  #spatialManipulation = null;
  #molecularStage = null;

  constructor({ projectSession, workspace, representationState, selectionManager }) {
    if (!projectSession || !workspace || !representationState || !selectionManager) {
      throw new TypeError("MolecularWorkspaceController requires project, workspace, representation, and selection owners");
    }
    this.#projectSession = projectSession;
    this.#workspace = workspace;
    this.#representationState = representationState;
    this.#selectionManager = selectionManager;
  }

  bindInteractionCoordinator(interactionCoordinator) {
    if (!interactionCoordinator) throw new TypeError("interactionCoordinator is required");
    if (this.#interactionCoordinator && this.#interactionCoordinator !== interactionCoordinator) {
      throw new Error("InteractionCoordinator is already bound");
    }
    this.#interactionCoordinator = interactionCoordinator;
  }


  bindSpatialServices({ manipulation, stage }) {
    if (!manipulation || !stage) throw new TypeError("Spatial manipulation and Molecular Stage services are required");
    if ((this.#spatialManipulation && this.#spatialManipulation !== manipulation)
      || (this.#molecularStage && this.#molecularStage !== stage)) {
      throw new Error("Spatial services are already bound");
    }
    this.#spatialManipulation = manipulation;
    this.#molecularStage = stage;
  }

  get workspace() { return this.#workspace; }
  get representationState() { return this.#representationState; }
  get projectSnapshot() { return this.#projectSession.snapshot(); }

  subscribe(listener) { return this.#projectSession.subscribe(listener); }

  importStructure(importResult, options = {}) {
    return this.#projectSession.importStructure(importResult, options);
  }

  async removeDocument(documentId, options = {}) {
    const document = this.#workspace.requireDocument(documentId);
    const modelIds = new Set(document.modelIds);
    const instanceIds = this.#workspace.listInstances()
      .filter((instance) => modelIds.has(instance.modelId))
      .map((instance) => instance.instanceId);
    const result = await this.#projectSession.removeDocument(documentId, options);
    if (this.#interactionCoordinator) this.#interactionCoordinator.clearForInstances(instanceIds);
    else this.#selectionManager.invalidateInstances(instanceIds, { source: "workspace-removal" });
    return result;
  }

  setActiveInstance(instanceId, options = {}) {
    return this.#projectSession.setActiveInstance(instanceId, options);
  }

  setProductIntent(intent, options = {}) {
    return this.#projectSession.setProductIntent(intent, options);
  }

  setInstanceVisibility(instanceId, visible, options = {}) {
    return this.#projectSession.executeCommand(
      ProjectCommandType.SET_INSTANCE_VISIBILITY,
      { instanceId: String(instanceId), visible: Boolean(visible) },
      options,
    );
  }

  setRepresentationLayerVisibility(instanceId, layer, visible, options = {}) {
    return this.#projectSession.executeCommand(
      ProjectCommandType.SET_REPRESENTATION_LAYER_VISIBILITY,
      { instanceId: String(instanceId), layer: String(layer), visible: Boolean(visible) },
      options,
    );
  }

  setRepresentationQuality(instanceId, quality, options = {}) {
    return this.#projectSession.executeCommand(
      ProjectCommandType.SET_REPRESENTATION_QUALITY,
      { instanceId: String(instanceId), quality: String(quality) },
      options,
    );
  }


  beginMolecularManipulation(request) {
    return this.#requireManipulation().begin(request);
  }

  updateMolecularManipulationFromPose(sessionId, pose) {
    return this.#requireManipulation().updateFromInputPose(sessionId, pose);
  }

  updateMolecularManipulationTransform(sessionId, transform) {
    return this.#requireManipulation().updateTransform(sessionId, transform);
  }

  releaseMolecularManipulation(sessionId) {
    return this.#requireManipulation().release(sessionId);
  }

  cancelMolecularManipulation(sessionId, options = {}) {
    return this.#requireManipulation().cancel(sessionId, options);
  }

  setMolecularStage(transform, options = {}) {
    if (!this.#molecularStage) throw new Error("Molecular Stage service is not bound");
    return this.#molecularStage.setTransform(transform, options);
  }

  resetMolecularStage(options = {}) {
    if (!this.#molecularStage) throw new Error("Molecular Stage service is not bound");
    return this.#molecularStage.reset(options);
  }

  async undo() {
    const result = await this.#projectSession.undo();
    this.#reconcileTransientState(result);
    return result;
  }

  async redo() {
    const result = await this.#projectSession.redo();
    this.#reconcileTransientState(result);
    return result;
  }

  markSaved(options = {}) { return this.#projectSession.markSaved(options); }


  #requireManipulation() {
    if (!this.#spatialManipulation) throw new Error("SpatialManipulationManager is not bound");
    return this.#spatialManipulation;
  }

  #reconcileTransientState(result) {
    for (const target of result.affectedTargets ?? []) {
      if (target.kind !== "structure_instance") continue;
      const instance = this.#workspace.getInstance(target.id);
      if (instance && !instance.visible) this.#interactionCoordinator?.clearHoverForInstances([target.id]);
    }
    this.#selectionManager.reconcile({ source: "project-history" });
  }
}
