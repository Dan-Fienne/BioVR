import { ProductIntent } from "../../app/ProductIntent.js";
import { ProductIntentController } from "../../app/ProductIntentController.js";
import { MolecularWorkspace, StructureImporter } from "../../domain/molecular/index.js";
import { ProjectSession } from "../../project/application/ProjectSession.js";
import { CommandEnvelope } from "../../project/command/CommandEnvelope.js";
import { ProjectCommandType } from "../../project/command/CommandTypes.js";
import { ProjectErrorCode } from "../../project/domain/ProjectErrors.js";
import { RepresentationStateStore } from "../../project/representation/RepresentationStateStore.js";
import { RepresentationQuality } from "../../representation/RepresentationConstants.js";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";
import { ComponentType, SecondaryStructureType } from "../../domain/molecular/MolecularConstants.js";
import { MolecularTargetDescriptor } from "../../domain/molecular/MolecularTargetDescriptor.js";
import { MolecularCoordinateTargetResolver } from "../../domain/molecular/MolecularCoordinateTargetResolver.js";
import { SpatialManipulationManager } from "../../interaction/manipulation/SpatialManipulationManager.js";
import { MolecularManipulationIntent } from "../../interaction/manipulation/MolecularManipulationIntent.js";
import { SecondaryStructureElementResolver } from "../../domain/molecular/conformation/SecondaryStructureElementResolver.js";
import { MolecularStageState } from "../../interaction/stage/MolecularStageState.js";
import { MolecularStageController } from "../../interaction/stage/MolecularStageController.js";

const resultElement = document.querySelector("#result");
const results = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function equal(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}: expected ${expected}, received ${actual}`);
}

function approximately(actual, expected, tolerance, message) {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${message}: expected ${expected} ± ${tolerance}, received ${actual}`);
  }
}

async function fixture(path) {
  const injected = globalThis.__PROVR_PROJECT_FIXTURES__?.[path];
  if (typeof injected === "string") return injected;
  const response = await fetch(`../../fixtures/molecular/${path}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Fixture request failed: ${path} (${response.status})`);
  return response.text();
}

async function test(name, callback) {
  try {
    await callback();
    results.push({ name, status: "passed" });
  } catch (error) {
    results.push({
      name,
      status: "failed",
      error: { name: error.name, code: error.code ?? null, message: error.message, stack: error.stack },
    });
  }
}

class FakeRepresentationProjection {
  #runtimes = new Map();
  #prepared = new Set();
  #syncCounts = new Map();
  #sequence = 0;
  #failPrepare = false;
  #failActivation = false;
  #previews = new Map();
  #coordinateCommits = [];
  #coordinatePreviews = new Map();

  failNextPrepare() { this.#failPrepare = true; }
  failNextActivation() { this.#failActivation = true; }

  hasInstance(instanceId) { return this.#runtimes.has(String(instanceId)); }

  async attachInstance(instanceId, spec, { intent = ProductIntent.DESIGN } = {}) {
    const key = String(instanceId);
    if (this.#runtimes.has(key)) throw new Error(`Runtime already attached: ${key}`);
    this.#runtimes.set(key, Object.freeze({ spec, intent }));
    return this.#runtimes.get(key);
  }

  async prepareReplacement(instanceId, spec, { intent = ProductIntent.DESIGN } = {}) {
    const key = String(instanceId);
    if (!this.#runtimes.has(key)) throw new Error(`Runtime is not attached: ${key}`);
    if (this.#failPrepare) {
      this.#failPrepare = false;
      throw new Error("Injected detached preparation failure");
    }
    const prepared = {
      preparedId: `prepared:${++this.#sequence}`,
      instanceId: key,
      spec,
      intent,
      status: "prepared",
    };
    this.#prepared.add(prepared);
    return prepared;
  }

  async activatePreparedReplacement(prepared) {
    if (!this.#prepared.has(prepared) || prepared.status !== "prepared") {
      throw new Error("Prepared replacement is not active");
    }
    if (this.#failActivation) {
      this.#failActivation = false;
      throw new Error("Injected runtime activation failure");
    }
    prepared.status = "activated";
    this.#prepared.delete(prepared);
    this.#runtimes.set(prepared.instanceId, Object.freeze({ spec: prepared.spec, intent: prepared.intent }));
    return this.#runtimes.get(prepared.instanceId);
  }

  async discardPreparedReplacement(prepared) {
    if (!prepared || !this.#prepared.has(prepared)) return false;
    prepared.status = "discarded";
    this.#prepared.delete(prepared);
    return true;
  }

  syncInstance(instanceId) {
    const key = String(instanceId);
    if (!this.#runtimes.has(key)) throw new Error(`Runtime is not attached: ${key}`);
    this.#syncCounts.set(key, (this.#syncCounts.get(key) ?? 0) + 1);
    return true;
  }


  beginTargetRigidPreview(target, previewId) {
    const modelId = target.descriptor.modelId;
    if (this.#previews.has(modelId)) throw new Error(`Preview already active: ${modelId}`);
    this.#previews.set(modelId, Object.freeze({
      previewId: String(previewId),
      targetIdentity: target.descriptor.identityKey,
      transform: RigidTransform3D.identity().toJSON(),
    }));
    return true;
  }

  updateTargetRigidPreview(target, previewId, transform) {
    const modelId = target.descriptor.modelId;
    const current = this.#previews.get(modelId);
    if (!current || current.previewId !== String(previewId)) throw new Error("Preview identity mismatch");
    this.#previews.set(modelId, Object.freeze({
      previewId: current.previewId,
      targetIdentity: current.targetIdentity,
      transform: RigidTransform3D.from(transform).toJSON(),
    }));
    return this.#previews.get(modelId).transform;
  }

  clearTargetRigidPreview(target, previewId) {
    const modelId = target.descriptor.modelId;
    const current = this.#previews.get(modelId);
    if (!current || current.previewId !== String(previewId)) return false;
    return this.#previews.delete(modelId);
  }



  beginTargetCoordinatePreview(target, previewId, preview) {
    const modelId = target.descriptor.modelId;
    if (this.#coordinatePreviews.has(modelId)) throw new Error(`Coordinate preview already active: ${modelId}`);
    this.#coordinatePreviews.set(modelId, Object.freeze({
      previewId: String(previewId),
      targetIdentity: target.descriptor.identityKey,
      preview,
    }));
    return true;
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    const modelId = target.descriptor.modelId;
    const current = this.#coordinatePreviews.get(modelId);
    if (!current || current.previewId !== String(previewId)) throw new Error("Coordinate preview identity mismatch");
    this.#coordinatePreviews.set(modelId, Object.freeze({
      previewId: current.previewId,
      targetIdentity: current.targetIdentity,
      preview,
    }));
    return preview;
  }

  clearTargetCoordinatePreview(target, previewId) {
    const modelId = target.descriptor.modelId;
    const current = this.#coordinatePreviews.get(modelId);
    if (!current || current.previewId !== String(previewId)) return false;
    return this.#coordinatePreviews.delete(modelId);
  }

  async commitTargetCoordinateChange(target, options) {
    const modelId = target.descriptor.modelId;
    this.#coordinateCommits.push(Object.freeze({
      modelId,
      targetIdentity: target.descriptor.identityKey,
      ...options,
    }));
    if (options.previewId) {
      this.clearTargetRigidPreview(target, options.previewId);
      this.clearTargetCoordinatePreview(target, options.previewId);
    }
    return Object.freeze([]);
  }

  async removeInstance(instanceId) {
    return this.#runtimes.delete(String(instanceId));
  }

  async removeInstances(instanceIds) {
    for (const instanceId of instanceIds) this.#runtimes.delete(String(instanceId));
  }

  runtime(instanceId) { return this.#runtimes.get(String(instanceId)) ?? null; }
  syncCount(instanceId) { return this.#syncCounts.get(String(instanceId)) ?? 0; }
  preview(modelId) { return this.#previews.get(String(modelId)) ?? this.#coordinatePreviews.get(String(modelId)) ?? null; }
  coordinatePreview(modelId) { return this.#coordinatePreviews.get(String(modelId)) ?? null; }
  coordinateCommitCount() { return this.#coordinateCommits.length; }
  diagnostics() {
    return Object.freeze({ runtimeCount: this.#runtimes.size, preparedCount: this.#prepared.size });
  }
}

async function createHarness({ fixturePath = "pdb/mixed_complex.pdb" } = {}) {
  const workspace = new MolecularWorkspace();
  const intentController = new ProductIntentController();
  const representationState = new RepresentationStateStore();
  const projection = new FakeRepresentationProjection();
  const session = new ProjectSession({ workspace, intentController, representationState, projection });
  session.start();
  const source = await fixture(fixturePath);
  const importResult = new StructureImporter().importText({ text: source, sourceName: fixturePath.split("/").at(-1) });
  await session.importStructure(importResult, { source: "validation" });
  await session.markSaved({ source: "validation" });
  const instance = workspace.getActiveInstance();
  const manipulation = new SpatialManipulationManager({ workspace, projectSession: session, projection });
  const stageState = new MolecularStageState();
  const stageSnapshots = [];
  const stage = new MolecularStageController({
    state: stageState,
    projection: { apply: (snapshot) => { stageSnapshots.push(snapshot); return true; } },
  });
  return { workspace, intentController, representationState, projection, session, instance, manipulation, stage, stageSnapshots };
}

async function disposeHarness(harness) {
  harness.manipulation.dispose();
  harness.stage.dispose();
  await harness.session.dispose();
  harness.representationState.dispose();
  harness.intentController.dispose();
  harness.workspace.dispose();
}

function structureTarget(harness) {
  return MolecularTargetDescriptor.structure({
    instanceId: harness.instance.instanceId,
    modelId: harness.instance.modelId,
  }).toJSON();
}

function chainTarget(harness, chainId) {
  return MolecularTargetDescriptor.chain({
    instanceId: harness.instance.instanceId,
    modelId: harness.instance.modelId,
    chainId,
  }).toJSON();
}

function residueTarget(harness, componentId) {
  return MolecularTargetDescriptor.residue({
    instanceId: harness.instance.instanceId,
    modelId: harness.instance.modelId,
    componentId,
  }).toJSON();
}

function componentTarget(harness, componentId) {
  return MolecularTargetDescriptor.component({
    instanceId: harness.instance.instanceId,
    modelId: harness.instance.modelId,
    componentId,
  }).toJSON();
}

function atomTarget(harness, atomId) {
  return MolecularTargetDescriptor.atom({
    instanceId: harness.instance.instanceId,
    modelId: harness.instance.modelId,
    atomId,
  }).toJSON();
}

await test("ProjectSession starts with stable identity and explicit lifecycle", async () => {
  const harness = await createHarness();
  try {
    const snapshot = harness.session.snapshot();
    equal(snapshot.lifecycle.state, "active", "project lifecycle");
    assert(snapshot.identity.projectId.startsWith("project:"), "project ID must be stable and explicit");
    equal(snapshot.dirty, false, "saved imported project must be clean");
    equal(snapshot.canUndo, false, "non-historical import must reset history");
  } finally {
    await disposeHarness(harness);
  }
});

await test("instance visibility is committed, audited, undoable and redoable", async () => {
  const harness = await createHarness();
  try {
    const savedStateId = harness.session.savedStateId;
    const revisionBefore = harness.session.projectRevision;
    const result = await harness.session.executeCommand(
      ProjectCommandType.SET_INSTANCE_VISIBILITY,
      { instanceId: harness.instance.instanceId, visible: false },
      { source: "validation" },
    );
    equal(result.status, "committed", "visibility command status");
    equal(harness.instance.visible, false, "instance visibility after command");
    equal(harness.session.dirty, true, "visibility command marks project dirty");
    equal(harness.session.canUndo, true, "visibility command enters history");
    equal(harness.session.projectRevision, revisionBefore + 1, "project revision after command");
    equal(harness.projection.syncCount(harness.instance.instanceId), 1, "runtime sync after visibility command");

    const undo = await harness.session.undo();
    equal(undo.status, "undone", "undo status");
    equal(harness.instance.visible, true, "instance visibility after undo");
    equal(harness.session.currentStateId, savedStateId, "undo restores saved state identity");
    equal(harness.session.dirty, false, "undo to savepoint restores clean state");
    equal(harness.session.canRedo, true, "redo becomes available");

    const redo = await harness.session.redo();
    equal(redo.status, "redone", "redo status");
    equal(harness.instance.visible, false, "instance visibility after redo");
    equal(harness.session.dirty, true, "redo marks project dirty again");
  } finally {
    await disposeHarness(harness);
  }
});

await test("representation layer command changes the state store before runtime projection", async () => {
  const harness = await createHarness();
  try {
    const before = harness.representationState.require(harness.instance.instanceId);
    const result = await harness.session.executeCommand(
      ProjectCommandType.SET_REPRESENTATION_LAYER_VISIBILITY,
      { instanceId: harness.instance.instanceId, layer: "surface", visible: true },
      { source: "validation" },
    );
    equal(result.status, "committed", "layer command status");
    const after = harness.representationState.require(harness.instance.instanceId);
    equal(after.specRevision, before.specRevision + 1, "spec revision after layer command");
    equal(after.filter.surfaceVisible, true, "surface layer state");
    equal(harness.projection.runtime(harness.instance.instanceId).spec, after, "runtime projects authoritative spec");

    await harness.session.undo();
    const restored = harness.representationState.require(harness.instance.instanceId);
    equal(restored.filter.surfaceVisible, before.filter.surfaceVisible, "surface state after undo");
    equal(harness.projection.runtime(harness.instance.instanceId).spec, restored, "runtime projects undo state");
  } finally {
    await disposeHarness(harness);
  }
});

await test("representation quality command is serialized and branch-safe", async () => {
  const harness = await createHarness();
  try {
    await Promise.all([
      harness.session.executeCommand(
        ProjectCommandType.SET_REPRESENTATION_QUALITY,
        { instanceId: harness.instance.instanceId, quality: RepresentationQuality.INTERACTIVE },
        { source: "validation" },
      ),
      harness.session.executeCommand(
        ProjectCommandType.SET_REPRESENTATION_QUALITY,
        { instanceId: harness.instance.instanceId, quality: RepresentationQuality.BALANCED },
        { source: "validation" },
      ),
    ]);
    equal(
      harness.representationState.require(harness.instance.instanceId).quality,
      RepresentationQuality.BALANCED,
      "queued quality command order",
    );
    equal(harness.session.snapshot().command.history.length, 2, "both changed commands enter history");
    await harness.session.undo();
    await harness.session.executeCommand(
      ProjectCommandType.SET_REPRESENTATION_LAYER_VISIBILITY,
      { instanceId: harness.instance.instanceId, layer: "line", visible: true },
      { source: "validation" },
    );
    equal(harness.session.canRedo, false, "new command truncates redo branch");
  } finally {
    await disposeHarness(harness);
  }
});

await test("stale command envelope is rejected without state or history mutation", async () => {
  const harness = await createHarness();
  try {
    const before = harness.session.snapshot();
    const envelope = new CommandEnvelope({
      commandType: ProjectCommandType.SET_INSTANCE_VISIBILITY,
      projectId: harness.session.projectId,
      source: "validation",
      productIntent: harness.intentController.intent,
      targets: [{ kind: "structure_instance", id: harness.instance.instanceId }],
      expectedRevisions: { instanceRevision: harness.instance.revision + 10 },
      payload: { instanceId: harness.instance.instanceId, visible: false },
    });
    let error = null;
    try { await harness.session.executeEnvelope(envelope); } catch (caught) { error = caught; }
    equal(error?.code, ProjectErrorCode.COMMAND_REVISION_CONFLICT, "stale command error code");
    equal(harness.instance.visible, true, "stale command preserves instance state");
    equal(harness.session.projectRevision, before.projectRevision, "stale command preserves project revision");
    equal(harness.session.snapshot().command.history.length, before.command.history.length, "stale command preserves history");
  } finally {
    await disposeHarness(harness);
  }
});

await test("focus and product intent remain non-historical non-dirty context", async () => {
  const harness = await createHarness();
  try {
    const before = harness.session.snapshot();
    await harness.session.setActiveInstance(harness.instance.instanceId, { source: "validation" });
    await harness.session.setProductIntent(ProductIntent.REFINEMENT, { source: "validation" });
    const after = harness.session.snapshot();
    equal(after.dirty, false, "focus and intent preserve dirty state");
    equal(after.command.history.length, before.command.history.length, "focus and intent do not enter history");
    equal(after.projectRevision, before.projectRevision, "focus and intent do not change project content revision");
    equal(harness.intentController.intent, ProductIntent.REFINEMENT, "intent changes through explicit project operation");
  } finally {
    await disposeHarness(harness);
  }
});

await test("non-historical structural operations reset obsolete command history", async () => {
  const harness = await createHarness();
  try {
    await harness.session.executeCommand(
      ProjectCommandType.SET_INSTANCE_VISIBILITY,
      { instanceId: harness.instance.instanceId, visible: false },
      { source: "validation" },
    );
    equal(harness.session.canUndo, true, "history exists before import");
    const source = await fixture("pdb/insertion_codes.pdb");
    const importResult = new StructureImporter().importText({ text: source, sourceName: "insertion_codes.pdb" });
    await harness.session.importStructure(importResult, { source: "validation" });
    equal(harness.session.canUndo, false, "structural import resets history");
    equal(harness.session.canRedo, false, "structural import clears redo history");
    equal(harness.session.dirty, true, "structural import changes project content");
    const audit = harness.session.snapshot().audit;
    assert(audit.count >= 6, "project audit must retain operation facts");
  } finally {
    await disposeHarness(harness);
  }
});


await test("no-op command is audited without changing project state or history", async () => {
  const harness = await createHarness();
  try {
    const before = harness.session.snapshot();
    const result = await harness.session.executeCommand(
      ProjectCommandType.SET_INSTANCE_VISIBILITY,
      { instanceId: harness.instance.instanceId, visible: harness.instance.visible },
      { source: "validation" },
    );
    equal(result.status, "no_change", "no-op command status");
    equal(harness.session.projectRevision, before.projectRevision, "no-op preserves project revision");
    equal(harness.session.currentStateId, before.currentStateId, "no-op preserves state identity");
    equal(harness.session.snapshot().command.history.length, before.command.history.length, "no-op preserves history");
  } finally {
    await disposeHarness(harness);
  }
});

await test("detached preparation failure preserves authority, Dirty and history", async () => {
  const harness = await createHarness();
  try {
    const before = harness.session.snapshot();
    const specBefore = harness.representationState.require(harness.instance.instanceId);
    harness.projection.failNextPrepare();
    let error = null;
    try {
      await harness.session.executeCommand(
        ProjectCommandType.SET_REPRESENTATION_QUALITY,
        { instanceId: harness.instance.instanceId, quality: RepresentationQuality.INTERACTIVE },
        { source: "validation" },
      );
    } catch (caught) {
      error = caught;
    }
    equal(error?.code, ProjectErrorCode.COMMAND_PREPARE_FAILED, "prepare failure code");
    equal(harness.representationState.require(harness.instance.instanceId), specBefore, "prepare failure preserves spec authority");
    equal(harness.session.currentStateId, before.currentStateId, "prepare failure preserves state identity");
    equal(harness.session.dirty, before.dirty, "prepare failure preserves Dirty");
    equal(harness.session.snapshot().command.history.length, before.command.history.length, "prepare failure preserves history");
  } finally {
    await disposeHarness(harness);
  }
});

await test("post-commit projection failure remains a truthful degraded commit", async () => {
  const harness = await createHarness();
  try {
    const beforeRuntime = harness.projection.runtime(harness.instance.instanceId);
    harness.projection.failNextActivation();
    const result = await harness.session.executeCommand(
      ProjectCommandType.SET_REPRESENTATION_LAYER_VISIBILITY,
      { instanceId: harness.instance.instanceId, layer: "surface", visible: true },
      { source: "validation" },
    );
    equal(result.status, "committed_with_projection_degraded", "degraded projection status");
    equal(harness.representationState.require(harness.instance.instanceId).filter.surfaceVisible, true, "authority remains committed");
    equal(harness.session.canUndo, true, "degraded commit remains undoable");
    equal(harness.session.dirty, true, "degraded commit remains Dirty");
    equal(harness.projection.runtime(harness.instance.instanceId), beforeRuntime, "failed activation preserves previous runtime");
    assert(result.issues.length === 1, "degraded commit reports one bounded issue");
  } finally {
    await disposeHarness(harness);
  }
});

await test("whole-structure manipulation previews without mutating coordinates and commits once on release", async () => {
  const harness = await createHarness();
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const before = model.coordinates.snapshot();
    const manipulation = harness.manipulation.begin({
      target: structureTarget(harness),
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.direct_grab",
    });
    harness.manipulation.updateFromInputPose(manipulation.sessionId, {
      translation: [8, -3, 4],
      rotation: [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)],
    });
    equal(model.coordinateRevision, before.revision, "preview coordinate revision");
    equal(harness.session.dirty, false, "preview does not dirty project");
    equal(harness.session.snapshot().command.history.length, 0, "preview does not enter history");
    assert(harness.projection.preview(model.modelId) != null, "preview must be projected");

    const result = await harness.manipulation.release(manipulation.sessionId);
    equal(result.status, "committed", "release command status");
    equal(model.coordinateRevision, before.revision + 1, "release coordinate revision");
    equal(harness.session.snapshot().command.history.length, 1, "one grab enters one history record");
    equal(harness.projection.coordinateCommitCount(), 1, "one coordinate projection commit");
    equal(harness.projection.preview(model.modelId), null, "preview cleared after release");

    await harness.session.undo();
    const undone = model.coordinates.snapshot();
    const beforeCoordinates = before.coordinates;
    const undoneCoordinates = undone.coordinates;
    equal(undoneCoordinates.length, beforeCoordinates.length, "undo coordinate length");
    for (let index = 0; index < beforeCoordinates.length; index += 1) {
      equal(undoneCoordinates[index], beforeCoordinates[index], `undo coordinate ${index}`);
    }
    equal(harness.session.dirty, false, "undo returns to saved state");

    await harness.session.redo();
    equal(model.coordinateRevision, before.revision + 3, "redo uses monotonic coordinate revision");
  } finally {
    await disposeHarness(harness);
  }
});

await test("cancelled whole-structure manipulation leaves project and coordinates unchanged", async () => {
  const harness = await createHarness();
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const before = model.coordinates.snapshot();
    const manipulation = harness.manipulation.begin({
      target: structureTarget(harness),
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.cancel",
    });
    harness.manipulation.updateTransform(manipulation.sessionId, { translation: [12, 0, 0], rotation: [0, 0, 0, 1] });
    harness.manipulation.cancel(manipulation.sessionId);
    equal(model.coordinateRevision, before.revision, "cancel coordinate revision");
    equal(harness.session.snapshot().command.history.length, 0, "cancel history length");
    equal(harness.session.dirty, false, "cancel dirty state");
  } finally {
    await disposeHarness(harness);
  }
});

await test("pending project work prevents a manipulation from starting", async () => {
  const harness = await createHarness();
  try {
    const pending = harness.session.executeCommand(
      ProjectCommandType.SET_INSTANCE_VISIBILITY,
      { instanceId: harness.instance.instanceId, visible: false },
      { source: "validation.pending_gate" },
    );
    let error = null;
    try {
      harness.manipulation.begin({
        target: structureTarget(harness),
        inputPose: RigidTransform3D.identity().toJSON(),
        source: "validation.pending_gate",
      });
    } catch (caught) { error = caught; }
    equal(error?.code, ProjectErrorCode.TRANSIENT_OPERATION_UNAVAILABLE, "pending operation gate error");
    await pending;
    equal(harness.instance.visible, false, "pending command still commits deterministically");
  } finally {
    await disposeHarness(harness);
  }
});

await test("active manipulation reserves the project mutation boundary", async () => {
  const harness = await createHarness();
  try {
    const manipulation = harness.manipulation.begin({
      target: structureTarget(harness),
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.gate",
    });
    let error = null;
    try {
      await harness.session.executeCommand(
        ProjectCommandType.SET_INSTANCE_VISIBILITY,
        { instanceId: harness.instance.instanceId, visible: false },
        { source: "validation" },
      );
    } catch (caught) { error = caught; }
    equal(error?.code, ProjectErrorCode.TRANSIENT_OPERATION_ACTIVE, "active manipulation gate error");
    equal(harness.instance.visible, true, "blocked command preserves instance state");
    harness.manipulation.cancel(manipulation.sessionId);
    equal(harness.session.snapshot().transientOperation.kind, null, "cancel releases transient operation gate");
  } finally {
    await disposeHarness(harness);
  }
});

await test("stale whole-structure release cancels preview without overwriting newer coordinates", async () => {
  const harness = await createHarness();
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const manipulation = harness.manipulation.begin({
      target: structureTarget(harness),
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.stale",
    });
    harness.manipulation.updateTransform(manipulation.sessionId, { translation: [5, 0, 0] });
    const atom = model.coordinates.get(0);
    model.commitCoordinatePatch(model.createCoordinatePatch(
      [0],
      [atom.x + 0.25, atom.y, atom.z],
      model.coordinateRevision,
    ));
    const authoritativeAfterConcurrentChange = model.coordinates.snapshot();
    let error = null;
    try { await harness.manipulation.release(manipulation.sessionId); } catch (caught) { error = caught; }
    equal(error?.code, ProjectErrorCode.MANIPULATION_STALE, "stale manipulation error code");
    equal(harness.projection.preview(model.modelId), null, "stale manipulation clears preview");
    equal(harness.session.snapshot().transientOperation.kind, null, "stale manipulation releases transient gate");
    equal(harness.session.snapshot().command.history.length, 0, "stale manipulation does not enter history");
    const after = model.coordinates.snapshot().coordinates;
    const expected = authoritativeAfterConcurrentChange.coordinates;
    for (let index = 0; index < expected.length; index += 1) equal(after[index], expected[index], `stale coordinate ${index}`);
  } finally {
    await disposeHarness(harness);
  }
});

await test("no-motion release is a no-op without Dirty or history", async () => {
  const harness = await createHarness();
  try {
    const manipulation = harness.manipulation.begin({
      target: structureTarget(harness),
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.no_motion",
    });
    const result = await harness.manipulation.release(manipulation.sessionId);
    equal(result.status, "no_change", "no-motion release status");
    equal(harness.session.dirty, false, "no-motion release dirty state");
    equal(harness.session.snapshot().command.history.length, 0, "no-motion release history");
  } finally {
    await disposeHarness(harness);
  }
});

await test("chain manipulation uses the shared target pipeline and changes only the selected chain", async () => {
  const harness = await createHarness();
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const chain = model.topology.listChains()[0];
    assert(chain != null, "fixture must contain a chain");
    const descriptor = chainTarget(harness, chain.chainId);
    const resolved = new MolecularCoordinateTargetResolver({ workspace: harness.workspace }).resolve(descriptor);
    const selected = new Set(resolved.atomIndexes);
    const before = model.coordinates.snapshot().coordinates;
    const manipulation = harness.manipulation.begin({
      target: descriptor,
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.chain_grab",
    });
    const transform = RigidTransform3D.from({
      translation: [3, 2, -1],
      rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)],
    });
    harness.manipulation.updateTransform(manipulation.sessionId, transform.toJSON());
    equal(model.coordinateRevision, 0, "chain preview does not commit coordinates");
    const result = await harness.manipulation.release(manipulation.sessionId);
    equal(result.status, "committed", "chain release status");
    const affectedTarget = result.affectedTargets.find((item) => item.kind === "molecular_target");
    equal(affectedTarget?.targetKind, "chain", "chain command target kind");
    equal(affectedTarget?.atomCount, resolved.atomCount, "chain command target atom count");
    equal(affectedTarget?.boundaryBondCount, resolved.boundaryBondIds.length, "chain command boundary bond count");
    equal(harness.session.snapshot().command.history.length, 1, "chain grab creates one history entry");
    const after = model.coordinates.snapshot().coordinates;
    const beforeSelected = new Float64Array(resolved.atomCount * 3);
    resolved.atomIndexes.forEach((atomIndex, selectedIndex) => {
      const sourceOffset = atomIndex * 3;
      const targetOffset = selectedIndex * 3;
      beforeSelected[targetOffset] = before[sourceOffset];
      beforeSelected[targetOffset + 1] = before[sourceOffset + 1];
      beforeSelected[targetOffset + 2] = before[sourceOffset + 2];
    });
    const expectedAfter = transform.applyToCoordinates(beforeSelected);
    let selectedOffset = 0;
    for (let atomIndex = 0; atomIndex < model.coordinates.atomCount; atomIndex += 1) {
      const offset = atomIndex * 3;
      if (selected.has(atomIndex)) {
        approximately(after[offset], expectedAfter[selectedOffset], 1e-9, `selected chain x ${atomIndex}`);
        approximately(after[offset + 1], expectedAfter[selectedOffset + 1], 1e-9, `selected chain y ${atomIndex}`);
        approximately(after[offset + 2], expectedAfter[selectedOffset + 2], 1e-9, `selected chain z ${atomIndex}`);
        selectedOffset += 3;
      } else {
        equal(after[offset], before[offset], `unselected x ${atomIndex}`);
        equal(after[offset + 1], before[offset + 1], `unselected y ${atomIndex}`);
        equal(after[offset + 2], before[offset + 2], `unselected z ${atomIndex}`);
      }
    }
    const beforeDistance = Math.hypot(
      beforeSelected[3] - beforeSelected[0],
      beforeSelected[4] - beforeSelected[1],
      beforeSelected[5] - beforeSelected[2],
    );
    const afterDistance = Math.hypot(
      expectedAfter[3] - expectedAfter[0],
      expectedAfter[4] - expectedAfter[1],
      expectedAfter[5] - expectedAfter[2],
    );
    approximately(afterDistance, beforeDistance, 1e-9, "chain rigid transform preserves internal distance");
    await harness.session.undo();
    const undone = model.coordinates.snapshot().coordinates;
    for (let index = 0; index < before.length; index += 1) equal(undone[index], before[index], `chain undo ${index}`);
  } finally {
    await disposeHarness(harness);
  }
});

function firstEditableLoopResidue(model) {
  const proteinTypes = new Set([ComponentType.STANDARD_AMINO_ACID, ComponentType.MODIFIED_AMINO_ACID]);
  for (const chain of model.topology.proteinChains) {
    const components = chain.componentIds.map((componentId) => model.topology.requireComponent(componentId));
    for (let index = 1; index + 1 < components.length; index += 1) {
      const component = components[index];
      if (
        proteinTypes.has(component.componentType)
        && component.secondaryStructure === SecondaryStructureType.LOOP
        && components[index - 1].atomIds.length > 0
        && components[index + 1].atomIds.length > 0
      ) return component;
    }
  }
  return null;
}

await test("loop residue manipulation uses the shared policy pipeline and commits one local coordinate change", async () => {
  const harness = await createHarness({ fixturePath: "pdb/high_fidelity_cartoon.pdb" });
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const residue = firstEditableLoopResidue(model);
    assert(residue != null, "fixture must contain an editable loop residue");
    const descriptor = residueTarget(harness, residue.componentId);
    const before = model.coordinates.snapshot().coordinates;
    const manipulation = harness.manipulation.begin({
      target: descriptor,
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.loop_residue",
    });
    equal(manipulation.policyType, "loop_conformation", "loop residue policy type");
    assert(manipulation.preview.previewDescriptor.movableRegion.residueCount <= 12, "loop preview uses a bounded residue region");
    const loopUpdated = harness.manipulation.updateTransform(manipulation.sessionId, { translation: [1.4, 0.6, -0.2], rotation: [0, 0, 0, 1] });
    equal(model.coordinateRevision, 0, "loop preview does not mutate coordinates");
    assert(loopUpdated.preview.previewDescriptor.covalentGeometry?.valid === true, "loop preview satisfies the shared covalent-geometry contract");
    assert(loopUpdated.preview.previewDescriptor.covalentGeometry.maximumDeviationAngstrom <= loopUpdated.preview.previewDescriptor.covalentGeometry.worstBondAllowedDeviationAngstrom + 1e-6, "loop preview cannot tear covalent bonds");
    assert(harness.projection.coordinatePreview(model.modelId) != null, "loop preview uses coordinate candidate projection");
    const result = await harness.manipulation.release(manipulation.sessionId);
    equal(result.status, "committed", "loop release status");
    const affectedTarget = result.affectedTargets.find((item) => item.kind === "molecular_target");
    equal(affectedTarget?.targetKind, "residue", "loop command target kind");
    equal(affectedTarget?.strategy, "loop_conformation", "loop command strategy");
    assert(affectedTarget?.changedAtomCount >= residue.atomIds.length, "loop command records the real affected atom set");
    assert(affectedTarget?.conformation?.validation?.covalentGeometry?.valid === true, "loop command revalidates covalent geometry authoritatively");
    equal(harness.session.snapshot().command.history.length, 1, "loop manipulation creates one history entry");
    equal(harness.projection.preview(model.modelId), null, "loop preview clears after commit");
    const after = model.coordinates.snapshot().coordinates;
    let changed = 0;
    for (let index = 0; index < before.length; index += 1) if (after[index] !== before[index]) changed += 1;
    assert(changed > 0, "loop manipulation changes coordinates after release");
    await harness.session.undo();
    const undone = model.coordinates.snapshot().coordinates;
    for (let index = 0; index < before.length; index += 1) equal(undone[index], before[index], `loop undo ${index}`);
  } finally {
    await disposeHarness(harness);
  }
});

function firstResidueBySecondaryStructure(model, secondaryStructure) {
  const proteinTypes = new Set([ComponentType.STANDARD_AMINO_ACID, ComponentType.MODIFIED_AMINO_ACID]);
  return model.topology.listComponents().find((component) => (
    component.atomIds.length > 0
    && proteinTypes.has(component.componentType)
    && component.secondaryStructure === secondaryStructure
  )) ?? null;
}

async function validateSecondaryStructureElementMove(secondaryStructure) {
  const harness = await createHarness({ fixturePath: "pdb/high_fidelity_cartoon.pdb" });
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const residue = firstResidueBySecondaryStructure(model, secondaryStructure);
    assert(residue != null, `fixture must contain a ${secondaryStructure} residue`);
    const descriptor = residueTarget(harness, residue.componentId);
    const context = new SecondaryStructureElementResolver().resolve(model, descriptor);
    equal(context.status, "ready", `${secondaryStructure} element context status`);
    equal(context.element.type, secondaryStructure, `${secondaryStructure} element type`);
    assert(context.connectors.every((connector) => connector.residueCount <= 12), `${secondaryStructure} connectors are bounded`);

    const before = model.coordinates.snapshot().coordinates;
    const affected = new Set(context.atomIndexes);
    const unaffectedAtomIndex = Array.from({ length: model.coordinates.atomCount }, (_, index) => index)
      .find((atomIndex) => !affected.has(atomIndex));
    assert(Number.isInteger(unaffectedAtomIndex), `${secondaryStructure} fixture must retain an unaffected atom`);
    const manipulation = harness.manipulation.begin({
      target: descriptor,
      inputPose: RigidTransform3D.identity().toJSON(),
      source: `validation.${secondaryStructure}_element_move`,
      intent: MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT,
    });
    equal(manipulation.policyType, "secondary_structure_element_move", `${secondaryStructure} shared policy type`);
    equal(manipulation.intent, MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT, `${secondaryStructure} explicit intent`);
    equal(manipulation.preview.previewDescriptor.element.type, secondaryStructure, `${secondaryStructure} preview element type`);

    const requested = RigidTransform3D.from({
      translation: [0.12, 0.05, -0.03],
      rotation: [0, 0, Math.sin(Math.PI / 180), Math.cos(Math.PI / 180)],
    });
    const updated = harness.manipulation.updateTransform(manipulation.sessionId, requested.toJSON());
    equal(model.coordinateRevision, 0, `${secondaryStructure} preview does not mutate coordinates`);
    assert(harness.projection.coordinatePreview(model.modelId) != null, `${secondaryStructure} uses coordinate-candidate preview`);
    assert(updated.preview.previewDescriptor.elementReachRatio > 0, `${secondaryStructure} movement retains a reachable transform`);
    assert(updated.preview.previewDescriptor.covalentGeometry?.valid === true, `${secondaryStructure} candidate satisfies covalent geometry`);
    assert(updated.preview.previewDescriptor.covalentGeometry.maximumDeviationAngstrom <= updated.preview.previewDescriptor.covalentGeometry.worstBondAllowedDeviationAngstrom + 1e-6, `${secondaryStructure} candidate cannot tear covalent bonds`);

    const result = await harness.manipulation.release(manipulation.sessionId);
    equal(result.status, "committed", `${secondaryStructure} release status`);
    equal(harness.session.snapshot().command.history.length, 1, `${secondaryStructure} creates one history entry`);
    const affectedTarget = result.affectedTargets.find((item) => item.kind === "molecular_target");
    equal(affectedTarget?.targetKind, "residue", `${secondaryStructure} command target kind`);
    equal(affectedTarget?.strategy, "secondary_structure_element_move", `${secondaryStructure} command strategy`);
    equal(affectedTarget?.conformation?.validation?.elementType, secondaryStructure, `${secondaryStructure} authoritative validation type`);
    equal(affectedTarget?.conformation?.validation?.connectorCount, context.connectors.length, `${secondaryStructure} authoritative connector count`);
    assert(affectedTarget?.conformation?.validation?.covalentGeometry?.valid === true, `${secondaryStructure} command revalidates covalent geometry authoritatively`);
    equal(harness.projection.preview(model.modelId), null, `${secondaryStructure} preview clears after commit`);

    const after = model.coordinates.snapshot().coordinates;
    let changedAffectedValues = 0;
    for (const atomIndex of context.atomIndexes) {
      const offset = atomIndex * 3;
      for (let axis = 0; axis < 3; axis += 1) if (after[offset + axis] !== before[offset + axis]) changedAffectedValues += 1;
    }
    assert(changedAffectedValues > 0, `${secondaryStructure} movement changes its resolved target region`);
    const unaffectedOffset = unaffectedAtomIndex * 3;
    equal(after[unaffectedOffset], before[unaffectedOffset], `${secondaryStructure} leaves unrelated atom x unchanged`);
    equal(after[unaffectedOffset + 1], before[unaffectedOffset + 1], `${secondaryStructure} leaves unrelated atom y unchanged`);
    equal(after[unaffectedOffset + 2], before[unaffectedOffset + 2], `${secondaryStructure} leaves unrelated atom z unchanged`);

    assert(context.coreAtomIndexes.length >= 2, `${secondaryStructure} must have at least two core atoms`);
    const firstCore = context.coreAtomIndexes[0] * 3;
    const secondCore = context.coreAtomIndexes[1] * 3;
    const beforeCoreDistance = Math.hypot(
      before[secondCore] - before[firstCore],
      before[secondCore + 1] - before[firstCore + 1],
      before[secondCore + 2] - before[firstCore + 2],
    );
    const afterCoreDistance = Math.hypot(
      after[secondCore] - after[firstCore],
      after[secondCore + 1] - after[firstCore + 1],
      after[secondCore + 2] - after[firstCore + 2],
    );
    approximately(afterCoreDistance, beforeCoreDistance, 1e-8, `${secondaryStructure} core remains rigid`);

    await harness.session.undo();
    const undone = model.coordinates.snapshot().coordinates;
    for (let index = 0; index < before.length; index += 1) equal(undone[index], before[index], `${secondaryStructure} undo ${index}`);
    await harness.session.redo();
    const redone = model.coordinates.snapshot().coordinates;
    for (let index = 0; index < after.length; index += 1) equal(redone[index], after[index], `${secondaryStructure} redo ${index}`);
  } finally {
    await disposeHarness(harness);
  }
}

await test("helix and sheet residue intents are explicit while future target kinds remain gated", async () => {
  const harness = await createHarness({ fixturePath: "pdb/high_fidelity_cartoon.pdb" });
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const helixResidue = firstResidueBySecondaryStructure(model, SecondaryStructureType.HELIX);
    assert(helixResidue != null, "fixture must contain a helix residue");
    const atom = model.topology.requireAtom(helixResidue.atomIds[0]);
    const futureTargets = [
      ["component", componentTarget(harness, helixResidue.componentId), helixResidue.atomIds.length],
      ["atom", atomTarget(harness, atom.atomId), 1],
    ];
    const resolver = new MolecularCoordinateTargetResolver({ workspace: harness.workspace });
    for (const [kind, target, expectedAtomCount] of futureTargets) {
      const resolved = resolver.resolve(target, { requireManipulationEnabled: false });
      equal(resolved.atomCount, expectedAtomCount, `${kind} future target resolves authoritative atom membership`);
      let error = null;
      try { harness.manipulation.begin({ target, inputPose: RigidTransform3D.identity().toJSON(), source: `validation.${kind}_future_boundary` }); } catch (caught) { error = caught; }
      equal(error?.code, ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED, `${kind} capability gate`);
    }

    const target = residueTarget(harness, helixResidue.componentId);
    let missingIntentError = null;
    try { harness.manipulation.begin({ target, inputPose: RigidTransform3D.identity().toJSON(), source: "validation.helix_missing_intent" }); } catch (caught) { missingIntentError = caught; }
    equal(missingIntentError?.code, ProjectErrorCode.MANIPULATION_INTENT_REQUIRED, "helix/sheet residue requires explicit intent");

    let reshapeError = null;
    try {
      harness.manipulation.begin({
        target,
        inputPose: RigidTransform3D.identity().toJSON(),
        source: "validation.helix_reshape_boundary",
        intent: MolecularManipulationIntent.RESHAPE_SECONDARY_STRUCTURE_ELEMENT,
      });
    } catch (caught) { reshapeError = caught; }
    equal(reshapeError?.code, ProjectErrorCode.MANIPULATION_INTENT_UNSUPPORTED, "helix/sheet reshape remains explicitly gated");
  } finally {
    await disposeHarness(harness);
  }
});

await test("helix movement uses one shared secondary-structure policy and one coordinate transaction", async () => {
  await validateSecondaryStructureElementMove(SecondaryStructureType.HELIX);
});

await test("sheet movement uses the same secondary-structure policy and one coordinate transaction", async () => {
  await validateSecondaryStructureElementMove(SecondaryStructureType.SHEET);
});

await test("secondary-structure movement clamps unreachable drag instead of tearing Loop connectors", async () => {
  const harness = await createHarness({ fixturePath: "pdb/high_fidelity_cartoon.pdb" });
  try {
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const residue = firstResidueBySecondaryStructure(model, SecondaryStructureType.HELIX);
    assert(residue != null, "fixture must contain a helix residue");
    const before = model.coordinates.snapshot();
    const manipulation = harness.manipulation.begin({
      target: residueTarget(harness, residue.componentId),
      inputPose: RigidTransform3D.identity().toJSON(),
      source: "validation.secondary_structure_reach_limit",
      intent: MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT,
    });
    const updated = harness.manipulation.updateTransform(manipulation.sessionId, {
      translation: [100, 0, 0],
      rotation: [0, 0, 0, 1],
    });
    const ratio = updated.preview.previewDescriptor.elementReachRatio;
    assert(Number.isFinite(ratio) && ratio >= 0 && ratio < 1, "unreachable request must be clamped to a bounded reach ratio");
    assert(updated.preview.previewDescriptor.covalentGeometry?.valid === true, "clamped preview remains covalently valid");
    assert(updated.preview.previewDescriptor.covalentGeometry.maximumDeviationAngstrom <= updated.preview.previewDescriptor.covalentGeometry.worstBondAllowedDeviationAngstrom + 1e-6, "clamped preview cannot tear connector bonds");
    equal(model.coordinateRevision, before.revision, "clamped preview remains non-authoritative");
    harness.manipulation.cancel(manipulation.sessionId, { reason: "validation_complete" });
    const after = model.coordinates.snapshot();
    equal(after.revision, before.revision, "cancelled clamped preview keeps coordinate revision");
    for (let index = 0; index < before.coordinates.length; index += 1) {
      equal(after.coordinates[index], before.coordinates[index], `clamped preview cancel coordinate ${index}`);
    }
  } finally {
    await disposeHarness(harness);
  }
});

await test("Molecular Stage changes observation state without changing ProjectSession", async () => {
  const harness = await createHarness();
  try {
    const projectBefore = harness.session.snapshot();
    const model = harness.workspace.requireModel(harness.instance.modelId);
    const coordinatesBefore = model.coordinates.snapshot();
    const stage = harness.stage.setTransform({
      translation: [1, 2, 3],
      rotation: [0, Math.sin(Math.PI / 6), 0, Math.cos(Math.PI / 6)],
      scale: 3.5,
    }, { source: "validation.stage" });
    equal(stage.scale, 3.5, "stage scale");
    const scaledOnly = harness.stage.setTransform({ scale: 4.25 }, { source: "validation.stage_scale" });
    equal(scaledOnly.translation[0], 1, "stage partial update preserves translation");
    equal(scaledOnly.translation[1], 2, "stage partial update preserves translation y");
    equal(scaledOnly.scale, 4.25, "stage partial update changes only scale");
    const workspacePose = RigidTransform3D.from({
      translation: [6, -2, 9],
      rotation: [0, 0, Math.sin(Math.PI / 10), Math.cos(Math.PI / 10)],
    });
    const observationPose = harness.stage.workspaceToObservationPose(workspacePose);
    const roundTrip = harness.stage.observationToWorkspacePose(observationPose);
    assert(roundTrip.approximatelyEquals(workspacePose, 1e-9), "stage pose conversion must round-trip");
    equal(model.coordinateRevision, coordinatesBefore.revision, "stage coordinate revision");
    equal(harness.session.projectRevision, projectBefore.projectRevision, "stage project revision");
    equal(harness.session.dirty, projectBefore.dirty, "stage dirty state");
    assert(harness.stageSnapshots.length > 0, "stage must project view state");
  } finally {
    await disposeHarness(harness);
  }
});

const failed = results.filter((item) => item.status === "failed");
const payload = Object.freeze({
  status: failed.length ? "failed" : "passed",
  passed: results.length - failed.length,
  failed: failed.length,
  results,
});
globalThis.__PROVR_PROJECT_TEST_RESULT__ = payload;
resultElement.dataset.status = payload.status;
resultElement.textContent = JSON.stringify(payload, null, 2);
