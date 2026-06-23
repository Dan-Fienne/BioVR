import * as THREE from "three";
import { ProductIntentController } from "../../app/ProductIntentController.js";
import { DirectVrLaunchCoordinator } from "../../home/DirectVrLaunchCoordinator.js";
import { MolecularCoordinateTargetKind, MolecularWorkspace, StructureImporter } from "../../domain/molecular/index.js";
import { InteractionAppearancePolicy } from "../../interaction/appearance/InteractionAppearancePolicy.js";
import { MolecularFocusOverlay } from "../../interaction/appearance/MolecularFocusOverlay.js";
import { InteractionCoordinator } from "../../interaction/InteractionCoordinator.js";
import { MolecularManipulationTargetFactory } from "../../interaction/manipulation/MolecularManipulationTargetFactory.js";
import { MolecularStageGestureSession } from "../../interaction/stage/MolecularStageGestureSession.js";
import { frameMolecularStageForViewer } from "../../interaction/stage/MolecularStageFramingPolicy.js";
import { resolveVisibleMolecularBounds } from "../../interaction/stage/MolecularWorkspaceBounds.js";
import { SelectionManager } from "../../interaction/selection/SelectionManager.js";
import { SelectionProjection } from "../../interaction/selection/SelectionProjection.js";
import { ScopeRingPresenter } from "../../interaction/spatial-ui/ScopeRingPresenter.js";
import { SpatialAnchorResolver } from "../../interaction/spatial-ui/SpatialAnchorResolver.js";
import { SpatialTooltipPresenter } from "../../interaction/spatial-ui/SpatialTooltipPresenter.js";
import { MolecularTargetResolver } from "../../interaction/targeting/MolecularTargetResolver.js";
import { ScopeHierarchyResolver } from "../../interaction/targeting/ScopeHierarchyResolver.js";
import { WholeStructureTargetMode, WholeStructureTargetResolver } from "../../interaction/targeting/WholeStructureTargetResolver.js";
import { ImmersiveVrEnvironment } from "../../interaction/xr/ImmersiveVrEnvironment.js";
import { MolecularCanvas } from "../../representation/canvas/MolecularCanvas.js";
import { PickRegistry } from "../../representation/picking/PickRegistry.js";
import { RepresentationManager } from "../../representation/RepresentationManager.js";
import { RepresentationPolicy } from "../../representation/RepresentationPolicy.js";
import { DiagnosticsLogger } from "../../services/DiagnosticsLogger.js";

const results = [];
const host = document.querySelector("#canvas-host");

function assert(condition, message) { if (!condition) throw new Error(message); }
function equal(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}: expected ${expected}, received ${actual}`);
}
async function test(name, callback) {
  try { await callback(); results.push({ name, status: "passed" }); }
  catch (error) { results.push({ name, status: "failed", error: { name: error.name, message: error.message, stack: error.stack } }); }
}
function nextFrame() { return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); }
function approximatelyEqual(actual, expected, tolerance = 1e-8, message = "values") {
  equal(actual.length, expected.length, `${message} length`);
  actual.forEach((value, index) => {
    assert(Math.abs(value - expected[index]) <= tolerance, `${message}[${index}]: expected ${expected[index]}, received ${value}`);
  });
}
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function fixture(path) {
  const response = await fetch(`../../fixtures/molecular/${path}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Fixture request failed: ${path}`);
  return response.text();
}
function findObject(root, predicate) {
  let found = null;
  root.traverse((object) => { if (!found && predicate(object)) found = object; });
  return found;
}
function atomHit(root, registry, instanceIndex = 0) {
  const mesh = findObject(root, (object) => object.isInstancedMesh && object.name.endsWith(":atoms"));
  assert(mesh, "atom mesh must exist");
  assert(instanceIndex >= 0 && instanceIndex < mesh.count, "atom instance index must be in range");
  const local = new THREE.Matrix4();
  mesh.getMatrixAt(instanceIndex, local);
  const point = new THREE.Vector3().setFromMatrixPosition(local).applyMatrix4(root.matrixWorld);
  const target = registry.resolve({ object: mesh, instanceId: instanceIndex, point });
  return Object.freeze({ target, intersection: Object.freeze({ object: mesh, instanceId: instanceIndex, point }) });
}
function nonResidueComponentHit(root, registry, resolver) {
  const meshes = [];
  root.traverse((object) => {
    if (object.isInstancedMesh && object.userData?.provrInteractionInstances) meshes.push(object);
  });
  for (const mesh of meshes) {
    const local = new THREE.Matrix4();
    for (let index = 0; index < mesh.count; index += 1) {
      mesh.getMatrixAt(index, local);
      const point = new THREE.Vector3().setFromMatrixPosition(local).applyMatrix4(root.matrixWorld);
      const pick = registry.resolve({ object: mesh, instanceId: index, point });
      if (!pick) continue;
      const hit = Object.freeze({ target: pick, intersection: Object.freeze({ object: mesh, instanceId: index, point }) });
      const target = resolver.resolveHit(hit);
      if (target?.kind === "component") return hit;
    }
  }
  return null;
}

function nucleicHit(root, registry) {
  const mesh = findObject(root, (object) => object.isMesh && object.name.includes(":nucleic-bases:"));
  assert(mesh, "nucleic base mesh must exist");
  mesh.updateWorldMatrix(true, false);
  const local = new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute("position"), 0);
  const point = local.applyMatrix4(mesh.matrixWorld);
  const target = registry.resolve({ object: mesh, faceIndex: 0, point });
  return Object.freeze({ target, intersection: Object.freeze({ object: mesh, faceIndex: 0, point }) });
}

const noop = () => {};
const logger = new DiagnosticsLogger("provr.interaction-test", { debug: noop, info: noop, warn: noop, error: noop, log: noop });
const importer = new StructureImporter();
const workspace = new MolecularWorkspace();
const intent = new ProductIntentController();
const canvas = new MolecularCanvas({ hostElement: host });
canvas.start();
const registry = new PickRegistry();
const representationPolicy = new RepresentationPolicy();
const manager = new RepresentationManager({ workspace, canvas, pickRegistry: registry });
function defaultSpec(instance) {
  return representationPolicy.createDefaultSpec(instance, workspace.requireModel(instance.modelId), intent.intent);
}
function interactionValidationSpec(instance) {
  const spec = defaultSpec(instance);
  return spec.withChanges({
    filter: {
      ...spec.filter,
      atomsVisible: true,
      bondsVisible: true,
      heterogenVisible: true,
      nucleicVisible: true,
    },
  });
}
async function attachRuntime(instance) {
  return manager.attachInstance(instance.instanceId, interactionValidationSpec(instance), { intent: intent.intent });
}
async function replaceRuntimeSpec(instanceId, changes) {
  const current = manager.requireForInstance(instanceId);
  const nextSpec = current.spec.withChanges(changes);
  const prepared = await manager.prepareReplacement(instanceId, nextSpec, { intent: intent.intent });
  return manager.activatePreparedReplacement(prepared);
}
const scopeResolver = new ScopeHierarchyResolver({ workspace });
const targetResolver = new MolecularTargetResolver({ workspace, canvas });
const selection = new SelectionManager({ targetResolver, scopeResolver });
const coordinator = new InteractionCoordinator({
  targetResolver,
  selectionManager: selection,
  activateInstance: (instanceId) => workspace.setActiveInstance(instanceId),
  logger,
  acquireDelayMs: 8,
  switchDelayMs: 12,
  leaveDelayMs: 20,
});
const appearance = new InteractionAppearancePolicy();
const overlay = new MolecularFocusOverlay({ workspace, canvas, policy: appearance });
canvas.molecularStageLayer.add(overlay.root);
const anchorResolver = new SpatialAnchorResolver({ workspace, canvas });
const tooltip = new SpatialTooltipPresenter({ hostElement: host, canvas });
const scopeRing = new ScopeRingPresenter({
  hostElement: host,
  canvas,
  policy: appearance,
  onPreview: (scope) => scope ? coordinator.handleScopeHover(scope) : coordinator.clearScopeHover(),
  onActivate: (scope) => coordinator.handleScopeActivate(scope),
});
const projection = new SelectionProjection({
  selectionManager: selection,
  interactionCoordinator: coordinator,
  anchorResolver,
  overlay,
  tooltip,
  scopeRing,
  canvas,
  logger,
});

const imported = importer.importText({ text: await fixture("pdb/mixed_complex.pdb"), sourceName: "mixed_complex.pdb" });
const commit = workspace.addImportResult(imported);
const primary = commit.instances[0];
await attachRuntime(primary);
canvas.fitAll();
await nextFrame();
const primaryRoot = canvas.requireStructureNode(primary.instanceId).root;
primaryRoot.updateWorldMatrix(true, true);
const proteinHit = atomHit(primaryRoot, registry);
let proteinTarget = null;
let componentTarget = null;

await test("whole-structure ray acquisition resolves exact visible geometry", () => {
  const root = new THREE.Group();
  const geometry = new THREE.SphereGeometry(0.25, 24, 16);
  const material = new THREE.MeshBasicMaterial();
  const target = new THREE.Mesh(geometry, material);
  target.position.set(0, 0, -1);
  root.add(target);
  const resolver = new WholeStructureTargetResolver({ targetRoot: root });
  const acquisition = resolver.resolve({
    rayPose: { translation: [0, 0, 0], rotation: [0, 0, 0, 1] },
    gripPose: null,
    sphere: { center: [0, 0, -1], radius: 0.25 },
  });
  assert(acquisition.targeted, "ray must acquire visible molecular geometry");
  equal(acquisition.mode, WholeStructureTargetMode.RAY, "target mode");
  assert(Math.abs(acquisition.rayDistance - 0.75) < 0.03, "ray endpoint must stop at target surface");
  geometry.dispose();
  material.dispose();
});

await test("whole-structure target resolver keeps near acquisition in the same formal result", () => {
  const root = new THREE.Group();
  const resolver = new WholeStructureTargetResolver({ targetRoot: root });
  const acquisition = resolver.resolve({
    gripPose: { translation: [0, 0, -0.72], rotation: [0, 0, 0, 1] },
    rayPose: null,
    sphere: { center: [0, 0, -1], radius: 0.25 },
  });
  assert(acquisition.targeted, "near grip must acquire the whole structure");
  equal(acquisition.mode, WholeStructureTargetMode.NEAR, "near target mode");
});

await test("immersive environment is one continuous backdrop without floor or grid", () => {
  const scene = new THREE.Scene();
  const environment = new ImmersiveVrEnvironment({ scene });
  let backdrop = null;
  let floorLike = false;
  scene.traverse((object) => {
    if (object.name === "provr:immersive-continuous-backdrop") backdrop = object;
    if (/floor|grid|platform/i.test(object.name ?? "")) floorLike = true;
  });
  assert(backdrop?.isMesh, "continuous immersive backdrop must exist");
  assert(!floorLike, "immersive environment must not expose floor or grid geometry");
  environment.dispose();
});

await test("semantic pick resolves residue-first stable identity", () => {
  proteinTarget = targetResolver.resolveHit(proteinHit);
  equal(proteinTarget.kind, "residue", "default target kind");
  assert(proteinTarget.componentId, "residue target must have component identity");
  assert(proteinTarget.chainId, "residue target must have chain identity");
  equal(proteinTarget.label, "A:ALA1", "minimal residue label");
  assert(!("object" in proteinTarget), "target must not retain Three.js object identity");
});

await test("semantic selection maps through one manipulation target factory", () => {
  const factory = new MolecularManipulationTargetFactory();
  const chain = factory.fromInteractionTarget(proteinTarget, { kind: MolecularCoordinateTargetKind.CHAIN });
  equal(chain.kind, MolecularCoordinateTargetKind.CHAIN, "chain manipulation target kind");
  equal(chain.entityId, proteinTarget.chainId, "chain manipulation target identity");
  const residue = factory.fromInteractionTarget(proteinTarget);
  equal(residue.kind, MolecularCoordinateTargetKind.RESIDUE, "default manipulation target kind follows selection");
  equal(residue.entityId, proteinTarget.componentId, "residue manipulation target identity");
  const atom = factory.fromInteractionTarget(proteinTarget, { kind: MolecularCoordinateTargetKind.ATOM });
  equal(atom.kind, MolecularCoordinateTargetKind.ATOM, "explicit atom manipulation target kind");
  equal(atom.entityId, proteinTarget.atomId, "atom manipulation target identity");
});

await test("focus acquisition is visible before hover commits", async () => {
  coordinator.handleHoverHit(proteinHit);
  equal(coordinator.focusTarget.identityKey, proteinTarget.identityKey, "focus target identity");
  equal(selection.hoverTarget, null, "focus must not commit hover immediately");
  projection.refresh();
  assert(projection.diagnostics().overlay.focus.cache.active, "focus projection must be active");
  await delay(12);
  equal(selection.hoverTarget.identityKey, proteinTarget.identityKey, "hover commits after acquisition delay");
});

await test("hover highlights the real residue projection rather than hidden atom markers", async () => {
  projection.refresh();
  await nextFrame();
  const diagnostics = projection.diagnostics().overlay.hover;
  assert(diagnostics.cache.active, "hover projection cache entry must be active");
  assert(diagnostics.lastBuild && (
    diagnostics.lastBuild.meshes > 0
    || diagnostics.lastBuild.instances > 0
    || diagnostics.lastBuild.lines > 0
  ), "hover must project representation-owned residue geometry");
});

await test("selection commits independently and opens residue-centered scope ring", async () => {
  coordinator.handleActivateHit(proteinHit);
  equal(selection.activeSelection.identityKey, proteinTarget.identityKey, "active selection identity");
  equal(selection.selectionScope, "residue", "default selection scope");
  await nextFrame();
  const ring = scopeRing.diagnostics();
  assert(ring.visible, "scope ring must be visible after selection");
  equal(ring.activeScope, "residue", "scope ring active scope");
  assert(ring.availableScopes.includes("protein") && ring.availableScopes.includes("chain") && ring.availableScopes.includes("residue"), "scope hierarchy");
  equal(scopeRing.root.parent, canvas.spatialUiLayer, "scope ring parent layer");
});

await test("non-residue components do not open a residue-centered Scope Ring", async () => {
  const hit = nonResidueComponentHit(primaryRoot, registry, targetResolver);
  assert(hit, "fixture must provide a non-residue component");
  componentTarget = coordinator.handleActivateHit(hit);
  equal(componentTarget.kind, "component", "non-residue target kind");
  await nextFrame();
  assert(!scopeRing.diagnostics().visible, "component selection must not open a residue-centered ring");
  coordinator.handleActivateHit(proteinHit);
  await nextFrame();
});

await test("non-residue components keep distinct future manipulation identity", () => {
  const factory = new MolecularManipulationTargetFactory();
  const descriptor = factory.fromInteractionTarget(componentTarget);
  equal(descriptor.kind, MolecularCoordinateTargetKind.COMPONENT, "component manipulation target kind");
  equal(descriptor.entityId, componentTarget.componentId, "component manipulation target identity");
});

await test("scope ring spatial nodes are ray-pickable without entering molecular picking", async () => {
  await delay(230);
  canvas.scheduleRender();
  await nextFrame();
  const node = findObject(scopeRing.root, (object) => object.name === "provr:scope-node:chain");
  assert(node && node.visible, "chain scope node must be visible");
  node.updateWorldMatrix(true, false);
  const world = new THREE.Vector3();
  node.getWorldPosition(world);
  const projected = world.clone().project(canvas.camera);
  const rect = canvas.renderer.domElement.getBoundingClientRect();
  const clientX = rect.left + (projected.x * 0.5 + 0.5) * rect.width;
  const clientY = rect.top + (-projected.y * 0.5 + 0.5) * rect.height;
  const hit = scopeRing.pickAt(clientX, clientY, canvas.camera, canvas.renderer.domElement);
  equal(hit?.scope, "chain", "scope ring hit result");
});

await test("selected tooltip is visually and semantically distinct from hover", async () => {
  const element = host.querySelector('[data-spatial-ui="residue-tooltip"]');
  assert(element && !element.hidden, "tooltip must be visible");
  equal(element.textContent, "A:ALA1", "tooltip content stays minimal");
  equal(element.dataset.interactionState, "selected", "selected tooltip state");
  assert(element.getAttribute("aria-label").includes("selected"), "selected tooltip accessibility state");
  await nextFrame();
  assert(element.style.transform.includes("translate3d"), "tooltip projects from a world anchor");
});

await test("scope preview is authoritative, reversible, and representation-aware", async () => {
  coordinator.handleScopeHover("chain");
  equal(selection.scopePreview, "chain", "scope preview state");
  await nextFrame();
  equal(scopeRing.diagnostics().previewScope, "chain", "scope ring preview");
  assert(projection.diagnostics().overlay.scope.cache.active, "chain scope projection must be active");
  coordinator.clearScopeHover();
  equal(selection.scopePreview, null, "scope preview clears");
});

await test("scope activation commits scope without changing selected residue identity", async () => {
  const identity = selection.activeSelection.identityKey;
  coordinator.handleScopeActivate("protein");
  equal(selection.selectionScope, "protein", "committed protein scope");
  equal(selection.activeSelection.identityKey, identity, "selected residue identity remains stable");
  coordinator.handleScopeActivate("residue");
  equal(selection.selectionScope, "residue", "scope returns to residue");
  await nextFrame();
});

await test("hover leave hysteresis clears hover while preserving selection and ring", async () => {
  coordinator.handleHoverHit(null);
  assert(selection.hoverTarget, "hover remains during leave grace period");
  await delay(28);
  equal(selection.hoverTarget, null, "hover clears after grace period");
  assert(selection.activeSelection, "selection remains committed");
  assert(scopeRing.diagnostics().visible, "scope ring remains visible");
});

await test("hidden instances suppress all projection without discarding committed selection", async () => {
  primary.setVisibility(false, primary.revision);
  manager.syncInstance(primary.instanceId);
  coordinator.clearHoverForInstances([primary.instanceId]);
  projection.refresh();
  await nextFrame();
  assert(selection.activeSelection, "committed selection remains stable while hidden");
  const element = host.querySelector('[data-spatial-ui="residue-tooltip"]');
  assert(element.hidden, "hidden structure cannot project a tooltip");
  assert(!scopeRing.diagnostics().visible, "hidden structure cannot project scope ring");
  equal(projection.diagnostics().overlay.hover.cache.active, null, "hidden hover projection");
  equal(projection.diagnostics().overlay.selected.cache.active, null, "hidden selected projection");
  primary.setVisibility(true, primary.revision);
  manager.syncInstance(primary.instanceId);
  projection.refresh();
  await nextFrame();
  assert(!element.hidden, "selection projection returns when structure becomes visible");
});

await test("selection survives representation rebuild through stable IDs", async () => {
  const before = selection.activeSelection.identityKey;
  await replaceRuntimeSpec(primary.instanceId, { quality: "interactive" });
  assert(selection.reconcile({ source: "quality-test" }) === false, "valid selection must not be invalidated");
  equal(selection.activeSelection.identityKey, before, "selection identity after rebuild");
  projection.refresh();
  await nextFrame();
  assert(projection.diagnostics().overlay.selected.cache.active, "selected projection rebuilds from current representation geometry");
});

await test("DNA base pick resolves to nucleotide residue and uses the same focus language", async () => {
  const hit = nucleicHit(primaryRoot, registry);
  const target = targetResolver.resolveHit(hit);
  equal(target.kind, "residue", "nucleotide target kind");
  assert(target.label.startsWith("D:"), "nucleotide label uses strand identity");
  coordinator.handleHoverHit(hit);
  await delay(14);
  equal(selection.hoverTarget.identityKey, target.identityKey, "nucleotide hover identity");
  projection.refresh();
  assert(projection.diagnostics().overlay.hover.cache.active, "nucleotide projection active");
});

await test("spatial UI follows molecular transforms without inheriting Workspace Scale", async () => {
  coordinator.handleActivateHit(proteinHit);
  await nextFrame();
  const element = host.querySelector('[data-spatial-ui="residue-tooltip"]');
  const marker = findObject(scopeRing.root, (object) => object.name === "provr:selected-residue-anchor");
  assert(marker, "selected residue anchor marker must exist");
  const beforeFont = getComputedStyle(element).fontSize;
  const beforeTooltipTransform = element.style.transform;
  const beforeMarkerX = marker.position.x;

  canvas.molecularStageLayer.scale.setScalar(2.5);
  canvas.molecularStageLayer.position.x += 1.75;
  canvas.molecularStageLayer.updateWorldMatrix(true, true);
  canvas.scheduleRender();
  await nextFrame();

  equal(getComputedStyle(element).fontSize, beforeFont, "tooltip font size after workspace transform");
  assert(Math.abs(marker.position.x - beforeMarkerX) > 0.5, "scope ring anchor follows current molecular world position");
  assert(element.style.transform !== beforeTooltipTransform, "tooltip follows current molecular world position");
  equal(scopeRing.diagnostics().inheritsWorkspaceScale, false, "scope ring scale contract");
  equal(scopeRing.diagnostics().lastAnchorError, null, "scope ring dynamic anchor error");
  equal(tooltip.diagnostics().lastAnchorError, null, "tooltip dynamic anchor error");

  canvas.molecularStageLayer.scale.setScalar(1);
  canvas.molecularStageLayer.position.x -= 1.75;
  canvas.molecularStageLayer.updateWorldMatrix(true, true);
  canvas.scheduleRender();
  await nextFrame();
});

await test("multi-instance selection is isolated and removal invalidates matching state", async () => {
  const duplicate = workspace.createInstance(primary.modelId);
  await attachRuntime(duplicate);
  const root = canvas.requireStructureNode(duplicate.instanceId).root;
  root.updateWorldMatrix(true, true);
  const hit = atomHit(root, registry);
  const selected = coordinator.handleActivateHit(hit);
  equal(selected.instanceId, duplicate.instanceId, "duplicate instance selection");
  equal(workspace.activeInstanceId, duplicate.instanceId, "selection activation focuses instance");
  coordinator.clearForInstances([duplicate.instanceId]);
  equal(selection.activeSelection, null, "removed instance selection clears");
  await manager.removeInstance(duplicate.instanceId);
  workspace.removeInstance(duplicate.instanceId);
});

await test("focus and scope resources are bounded, owned, and disposed", () => {
  const diagnostics = projection.diagnostics();
  equal(diagnostics.tooltip.inheritsWorkspaceScale, false, "tooltip scale contract");
  equal(diagnostics.overlay.inheritsWorkspaceScale, true, "molecular highlight scale contract");
  equal(overlay.root.parent, canvas.molecularStageLayer, "focus overlay parent layer");
  equal(scopeRing.root.parent, canvas.spatialUiLayer, "scope ring parent layer");
  assert(diagnostics.overlay.hover.cache.entries <= 18, "hover cache bound");
  assert(diagnostics.overlay.selected.cache.entries <= 18, "selection cache bound");
  equal(canvas.scene.children.filter((child) => child.name === "provr:molecular-stage-layer").length, 1, "one molecular stage layer");
  equal(canvas.scene.children.filter((child) => child.name === "provr:spatial-ui-layer").length, 1, "one spatial UI layer");
});


await test("Home Open in VR requests the immersive session before workspace preparation", async () => {
  const runtime = document.createElement("section");
  const button = document.createElement("button");
  const otherButton = document.createElement("button");
  for (const candidate of [button, otherButton]) {
    candidate.dataset.openInVr = "";
    const label = document.createElement("span");
    label.dataset.openInVrLabel = "";
    label.textContent = "Open in VR";
    candidate.append(label);
  }
  const sequence = [];
  let sessionEndCallback = null;
  let applicationDisposed = false;
  const directDocument = {
    querySelector: (selector) => selector === "[data-home-vr-runtime]" ? runtime : null,
    querySelectorAll: (selector) => selector === "[data-open-in-vr], [data-open-snapshot]" ? [button, otherButton] : [],
  };
  const session = Object.freeze({ end: async () => {} });
  const launcher = new DirectVrLaunchCoordinator({
    documentObject: directDocument,
    windowObject: { isSecureContext: true },
    navigatorObject: {
      xr: {
        requestSession: (mode) => {
          sequence.push(`request:${mode}`);
          return Promise.resolve(session);
        },
      },
    },
    structuresApi: {
      readText: async (id) => {
        sequence.push(`structure:${id}`);
        return Object.freeze({ text: "HEADER TEST\nEND\n", sourceName: "test.pdb" });
      },
    },
    applicationFactory: (options) => {
      sequence.push("application");
      sessionEndCallback = options.onImmersiveSessionEnded;
      return Object.freeze({
        start: async () => {
          equal(await options.initialImmersiveSessionPromise, session, "requested session handoff");
        },
        dispose: async () => { applicationDisposed = true; },
      });
    },
  });
  await launcher.launch({ id: "server-structure" }, button);
  equal(sequence[0], "request:immersive-vr", "first direct-launch operation");
  equal(sequence[1], "structure:server-structure", "structure preparation follows session request");
  equal(button.querySelector("[data-open-in-vr-label]").textContent, "In VR", "active action state");
  assert(button.disabled && otherButton.disabled, "Home launch actions lock during the immersive session");
  assert(typeof sessionEndCallback === "function", "session end callback must be owned by direct launch");
  sessionEndCallback();
  await delay(0);
  assert(applicationDisposed, "direct launch application must be disposed after session end");
  assert(!button.disabled && !otherButton.disabled, "Home launch actions restore after session end");
  equal(button.querySelector("[data-open-in-vr-label]").textContent, "Open in VR", "Home action label restores");
});

await test("visible molecular bounds derive from authoritative coordinates", () => {
  const bounds = resolveVisibleMolecularBounds(workspace, { padding: 0 });
  assert(bounds && bounds.atomCount > 0, "visible coordinate bounds must contain atoms");
  assert(bounds.maxExtent > 0 && bounds.radius > 0, "visible coordinate bounds must be spatially valid");
  equal(bounds.coordinateUnit, "angstrom", "coordinate unit contract");
});

await test("VR framing maps Ångström coordinates into a comfortable viewer-relative stage", () => {
  const bounds = resolveVisibleMolecularBounds(workspace, { padding: 0 });
  const frame = frameMolecularStageForViewer({
    bounds,
    viewerPose: { translation: [0, 1.6, 0], rotation: [0, 0, 0, 1] },
  });
  const worldCenter = bounds.center.map((value, index) => (
    value * frame.transform.scale + frame.transform.translation[index]
  ));
  approximatelyEqual(worldCenter, [0, 1.48, -0.88], 1e-7, "viewer-relative molecular center");
  assert(frame.scaleRange.minimum < frame.transform.scale, "framed scale must exceed minimum view scale");
  assert(frame.scaleRange.maximum > frame.transform.scale, "framed scale must remain below maximum view scale");
});

await test("one-hand whole-stage grip preserves relative pose without snap", () => {
  const gesture = new MolecularStageGestureSession({ minimumScale: 0.001, maximumScale: 0.1 });
  const stage = { translation: [0.2, 0.3, -0.8], rotation: [0, 0, 0, 1], scale: 0.01 };
  gesture.begin("left", { translation: [0, 1, -0.4], rotation: [0, 0, 0, 1] }, stage);
  const unchanged = gesture.update([["left", { translation: [0, 1, -0.4], rotation: [0, 0, 0, 1] }]]);
  approximatelyEqual(unchanged.translation, stage.translation, 1e-9, "unchanged one-hand translation");
  approximatelyEqual(unchanged.rotation, stage.rotation, 1e-9, "unchanged one-hand rotation");
  equal(unchanged.scale, stage.scale, "one-hand scale");
});

await test("two-hand whole-stage grip changes View Scale and rebases without jump", () => {
  const gesture = new MolecularStageGestureSession({ minimumScale: 0.001, maximumScale: 0.1 });
  const stage = { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 0.01 };
  gesture.begin("left", { translation: [-0.5, 0, 0], rotation: [0, 0, 0, 1] }, stage);
  gesture.begin("right", { translation: [0.5, 0, 0], rotation: [0, 0, 0, 1] }, stage);
  const scaled = gesture.update([
    ["left", { translation: [-1, 0, 0], rotation: [0, 0, 0, 1] }],
    ["right", { translation: [1, 0, 0], rotation: [0, 0, 0, 1] }],
  ]);
  assert(Math.abs(scaled.scale - 0.02) < 1e-9, "two-hand separation must double View Scale");
  gesture.end("right", scaled);
  const rebased = gesture.update([["left", { translation: [-1, 0, 0], rotation: [0, 0, 0, 1] }]]);
  approximatelyEqual(rebased.translation, scaled.translation, 1e-9, "two-to-one hand translation continuity");
  approximatelyEqual(rebased.rotation, scaled.rotation, 1e-9, "two-to-one hand rotation continuity");
  equal(rebased.scale, scaled.scale, "two-to-one hand scale continuity");
});

projection.dispose();
scopeRing.dispose();
tooltip.dispose();
overlay.dispose();
coordinator.dispose();
selection.dispose();
await manager.dispose();
registry.dispose();
canvas.dispose();
intent.dispose();
workspace.dispose();

const failed = results.filter((entry) => entry.status === "failed");
const payload = { status: failed.length === 0 ? "passed" : "failed", passed: results.length - failed.length, failed: failed.length, results };
window.__PROVR_INTERACTION_TEST_RESULT__ = payload;
document.querySelector("#result").textContent = JSON.stringify(payload, null, 2);
