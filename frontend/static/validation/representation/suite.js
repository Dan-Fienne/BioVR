import * as THREE from "three";
import { ProductIntent } from "../../app/ProductIntent.js";
import { ProductIntentController } from "../../app/ProductIntentController.js";
import {
  MolecularCoordinateTargetResolver,
  MolecularTargetDescriptor,
  MolecularWorkspace,
  RigidTransform3D,
  SourceRecordType,
  StructureImporter,
} from "../../domain/molecular/index.js";
import { CanvasPickController } from "../../representation/picking/CanvasPickController.js";
import { MolecularCanvas } from "../../representation/canvas/MolecularCanvas.js";
import { PickRegistry } from "../../representation/picking/PickRegistry.js";
import { PickTarget } from "../../representation/picking/PickTarget.js";
import { RepresentationInstance } from "../../representation/RepresentationInstance.js";
import { RepresentationManager } from "../../representation/RepresentationManager.js";
import { RepresentationPolicy } from "../../representation/RepresentationPolicy.js";
import { RepresentationSpec } from "../../representation/RepresentationSpec.js";
import { StructureOpenService } from "../../features/molecular-canvas/StructureOpenService.js";
import { ElementVisualPolicy } from "../../representation/style/ElementVisualPolicy.js";
import { IntentVisualPolicy } from "../../representation/style/IntentVisualPolicy.js";
import { MolecularColorSystem, MolecularVisualToken } from "../../representation/high-fidelity/color/MolecularColorSystem.js";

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
    throw new Error(`${message}: expected ${expected}±${tolerance}, received ${actual}`);
  }
}
async function fixture(path) {
  const injected = globalThis.__PROVR_REPRESENTATION_FIXTURES__?.[path];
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
    results.push({ name, status: "failed", error: { name: error.name, message: error.message, stack: error.stack } });
  }
}
function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}
function findObject(root, suffix) {
  let found = null;
  root.traverse((object) => {
    if (!found && object.name?.endsWith(suffix)) found = object;
  });
  return found;
}
function findObjectContaining(root, fragment) {
  let found = null;
  root.traverse((object) => {
    if (!found && object.name?.includes(fragment)) found = object;
  });
  return found;
}
function atomProjectionForAtom(root, atomId) {
  let result = null;
  root.updateWorldMatrix(true, true);
  root.traverse((object) => {
    if (result || !object.isInstancedMesh) return;
    const interaction = object.userData?.provrInteractionInstances;
    if (interaction?.kind !== "atom") return;
    const atomIds = interaction.atomIds;
    if (!Array.isArray(atomIds)) return;
    const instanceIndex = atomIds.findIndex((ids) => ids?.includes(atomId));
    if (instanceIndex < 0) return;
    const instanceMatrix = new THREE.Matrix4();
    object.getMatrixAt(instanceIndex, instanceMatrix);
    result = Object.freeze({
      position: new THREE.Vector3().setFromMatrixPosition(instanceMatrix),
      objectMatrix: object.matrix.clone(),
    });
  });
  return result;
}
function pixelCoverage(canvas) {
  const gl = canvas.renderer.getContext();
  canvas.renderer.render(canvas.scene, canvas.camera);
  const width = canvas.renderer.domElement.width;
  const height = canvas.renderer.domElement.height;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let nonBackground = 0;
  const corner = [pixels[0], pixels[1], pixels[2]];
  for (let index = 0; index < pixels.length; index += 4) {
    if (
      Math.abs(pixels[index] - corner[0]) > 5
      || Math.abs(pixels[index + 1] - corner[1]) > 5
      || Math.abs(pixels[index + 2] - corner[2]) > 5
    ) nonBackground += 1;
  }
  return nonBackground / (width * height);
}

const host = document.querySelector("#canvas-host");
const importer = new StructureImporter();
const workspace = new MolecularWorkspace();
const intentController = new ProductIntentController();
const canvas = new MolecularCanvas({ hostElement: host });
canvas.start();
const pickRegistry = new PickRegistry();
const representationPolicy = new RepresentationPolicy();
const manager = new RepresentationManager({ workspace, canvas, pickRegistry });
function defaultSpec(instance) {
  return representationPolicy.createDefaultSpec(
    instance,
    workspace.requireModel(instance.modelId),
    intentController.intent,
  );
}
async function attachRuntime(instance) {
  return manager.attachInstance(instance.instanceId, defaultSpec(instance), {
    intent: intentController.intent,
  });
}
async function replaceRuntimeSpec(instanceId, changes, intent = intentController.intent) {
  const current = manager.requireForInstance(instanceId);
  const nextSpec = current.spec.withChanges(changes);
  const prepared = await manager.prepareReplacement(instanceId, nextSpec, { intent });
  return manager.activatePreparedReplacement(prepared);
}
async function setRuntimeLayer(instanceId, layer, visible) {
  const current = manager.requireForInstance(instanceId);
  return replaceRuntimeSpec(instanceId, {
    filter: { ...current.spec.filter, [`${layer}Visible`]: Boolean(visible) },
  });
}
async function setRuntimeQuality(instanceId, quality) {
  return replaceRuntimeSpec(instanceId, { quality });
}
async function projectIntent(intent) {
  for (const runtime of [...manager.list()]) {
    const prepared = await manager.prepareReplacement(runtime.instance.instanceId, runtime.spec, { intent });
    await manager.activatePreparedReplacement(prepared);
  }
}

let primaryImport;
let primaryInstance;
let primaryRuntime;

await test("Three.js r184 is loaded from the approved browser-native vendor", () => {
  equal(THREE.REVISION, "184", "Three.js revision");
});

await test("authoritative visual token registry resolves every representation material token", () => {
  const colors = new MolecularColorSystem();
  const names = Object.values(MolecularVisualToken);
  equal(new Set(names).size, names.length, "visual token names must be unique");
  for (const name of names) {
    const value = colors.materialToken(name);
    assert(Number.isFinite(value), `visual token ${name} must be finite`);
  }
  for (const name of [
    MolecularVisualToken.CARTOON_ROUGHNESS,
    MolecularVisualToken.NUCLEIC_BACKBONE_ROUGHNESS,
    MolecularVisualToken.NUCLEIC_BASE_ROUGHNESS,
    MolecularVisualToken.ATOM_ROUGHNESS,
    MolecularVisualToken.HETEROGEN_ATOM_ROUGHNESS,
    MolecularVisualToken.BOND_ROUGHNESS,
    MolecularVisualToken.SURFACE_ROUGHNESS,
    MolecularVisualToken.SURFACE_OPACITY,
  ]) {
    const value = colors.materialToken(name);
    assert(value >= 0 && value <= 1, `visual token ${name} must be in [0, 1]`);
  }
  assert(colors.materialToken(MolecularVisualToken.EXPOSURE) > 0, "exposure must be positive");
});

await test("PDB import builds a visible complete molecular projection", async () => {
  primaryImport = importer.importText({
    text: await fixture("pdb/mixed_complex.pdb"),
    sourceName: "mixed_complex.pdb",
  });
  const commit = workspace.addImportResult(primaryImport);
  primaryInstance = commit.instances[0];
  primaryRuntime = await attachRuntime(primaryInstance);
  canvas.fitAll();
  await nextFrame();
  const defaultDiagnostics = primaryRuntime.diagnostics();
  equal(defaultDiagnostics.atoms, 0, "protein default must hide atoms");
  equal(defaultDiagnostics.bonds, 0, "protein default must hide bonds");
  equal(defaultDiagnostics.nucleicBackbones, 0, "protein-containing default must remain cartoon-only");
  assert(defaultDiagnostics.cartoonSegments > 0, "protein cartoon must render");
  equal(canvas.structureNodeCount, 1, "structure root count");

  primaryRuntime = await replaceRuntimeSpec(primaryInstance.instanceId, {
    filter: {
      ...primaryRuntime.spec.filter,
      atomsVisible: true,
      bondsVisible: true,
      heterogenVisible: true,
      nucleicVisible: true,
    },
  });
});

await test("high-fidelity cartoon distinguishes helix, sheet and loop", async () => {
  const result = importer.importText({
    text: await fixture("pdb/high_fidelity_cartoon.pdb"),
    sourceName: "high_fidelity_cartoon.pdb",
  });
  const commit = workspace.addImportResult(result);
  const instance = commit.instances[0];
  const runtime = await attachRuntime(instance);
  const diagnostics = runtime.diagnostics();
  assert(diagnostics.cartoonSegments >= 3, "cartoon must contain semantic secondary-structure segments");
  assert(diagnostics.cartoonByType.helix >= 1, "helix geometry must exist");
  assert(diagnostics.cartoonByType.sheet >= 1, "sheet arrow geometry must exist");
  assert(diagnostics.cartoonByType.loop >= 1, "loop tube geometry must exist");
  equal(
    diagnostics.cartoonVisualStyle,
    "provr_legacy_cartoon_hardened_v2",
    "cartoon visual language",
  );
  assert(diagnostics.cartoonSampledFrames > 60, "cartoon must use a smooth sampled backbone");
  assert((diagnostics.cartoonByType.helix ?? 0) >= 1, "legacy ellipse helix geometry must exist");
  assert((diagnostics.cartoonByType.sheet ?? 0) >= 1, "legacy fixed sheet arrow geometry must exist");
  assert((diagnostics.cartoonByType.loop ?? 0) >= 1, "legacy endpoint-aware loop tube geometry must exist");
  assert(diagnostics.cartoonLegacyGeometryPort === true, "legacy ProVR geometry port must be active");
  equal(diagnostics.cartoonVisualLineage, "provr_legacy_cartoon_direct_port_v1", "cartoon visual lineage");
  assert(diagnostics.cartoonSingleProductionPath === true, "only one production cartoon path may be active");
  await manager.removeInstance(instance.instanceId);
  workspace.removeDocument(result.document.documentId);
});

await test("classic cartoon frame hardening preserves shape and residue semantics", async () => {
  const result = importer.importText({
    text: await fixture("pdb/cartoon_frame_hardening.pdb"),
    sourceName: "cartoon_frame_hardening.pdb",
  });
  const commit = workspace.addImportResult(result);
  const instance = commit.instances[0];
  const runtime = await attachRuntime(instance);
  const diagnostics = runtime.diagnostics();
  assert(diagnostics.cartoonNaturalNormalFrames > 0, "carbonyl C-to-O orientation must drive frames");
  assert(diagnostics.cartoonTransportedNormalFrames > 0, "missing carbonyl orientation must use parallel transport");
  assert(diagnostics.cartoonNormalTurnovers > 0, "opposed deposited normals must be sign-corrected");
  assert(Number.isFinite(diagnostics.cartoonMaxAdjacentNormalAngleRadians), "normal-angle diagnostic must be finite");
  assert(diagnostics.cartoonMaxAdjacentNormalAngleRadians < Math.PI, "adjacent cartoon normals must not flip 180 degrees");
  equal(diagnostics.cartoonResidueOwnedTriangles, diagnostics.cartoonTriangles, "every cartoon triangle must have a residue owner");
  assert(diagnostics.cartoonVertices > 0 && diagnostics.cartoonTriangles > 0, "cartoon geometry budget must be reported");
  assert((diagnostics.cartoonByType.loop ?? 0) >= 1, "single-residue loop must remain visible");

  const root = canvas.requireStructureNode(instance.instanceId).root;
  const cartoonMeshes = [];
  root.traverse((object) => {
    if (object.isMesh && object.geometry?.userData?.provrCartoon) cartoonMeshes.push(object);
  });
  assert(cartoonMeshes.length > 0, "cartoon meshes must be discoverable");
  for (const mesh of cartoonMeshes) {
    const position = mesh.geometry.getAttribute("position");
    const normal = mesh.geometry.getAttribute("normal");
    assert(position && normal && position.count === normal.count, "cartoon positions and explicit normals must align");
    for (let index = 0; index < normal.count; index += 1) {
      assert(Number.isFinite(normal.getX(index)) && Number.isFinite(normal.getY(index)) && Number.isFinite(normal.getZ(index)), "cartoon normals must be finite");
    }
    const triangleCount = mesh.geometry.index ? mesh.geometry.index.count / 3 : position.count / 3;
    equal(mesh.geometry.userData.provrCartoonOwners.triangleOwnerIndices.length, triangleCount, "triangle owner table length");
  }
  const ownedMesh = cartoonMeshes.find((mesh) => mesh.geometry.userData.provrCartoonOwners?.componentIds?.some(Boolean));
  const target = pickRegistry.resolve({ object: ownedMesh, faceIndex: 0 });
  equal(target.kind, "component", "cartoon face target kind");
  equal(target.componentIds.length, 1, "cartoon face resolves one residue");
  equal(target.instanceId, instance.instanceId, "cartoon residue pick instance identity");

  await manager.removeInstance(instance.instanceId);
  workspace.removeDocument(result.document.documentId);
});

await test("cartoon infers helix and sheet when source annotations are absent", async () => {
  const result = importer.importText({
    text: await fixture("pdb/secondary_inference.pdb"),
    sourceName: "secondary_inference.pdb",
  });
  const commit = workspace.addImportResult(result);
  const instance = commit.instances[0];
  const runtime = await attachRuntime(instance);
  const diagnostics = runtime.diagnostics();
  equal(diagnostics.cartoonAssignmentSource, "backbone_torsion_inference", "cartoon inference source");
  assert(diagnostics.cartoonInferredResidueCount >= 3, "inferred secondary residues must exist");
  assert((diagnostics.cartoonByType.helix ?? 0) + (diagnostics.cartoonByType.sheet ?? 0) >= 1, "inferred semantic cartoon geometry must exist");
  await manager.removeInstance(instance.instanceId);
  workspace.removeDocument(result.document.documentId);
});

await test("nucleic representation includes deposited base-ring geometry", () => {
  const diagnostics = primaryRuntime.diagnostics();
  assert(diagnostics.nucleicBases >= 2, "nucleic bases must be represented");
  const root = canvas.requireStructureNode(primaryInstance.instanceId).root;
  const bases = findObjectContaining(root, ":nucleic-bases:");
  assert(bases?.isMesh, "nucleic bases must be merged into a chain-owned mesh");
  equal(bases.geometry.userData.provrNucleic?.depiction, "deposited_ring_plane_beveled_base", "nucleic base depiction");
});

await test("Luminous spatial studio and nucleic architecture are authoritative defaults", () => {
  equal(canvas.scene.background.getHex(), 0xf2f6fa, "luminous studio canvas background");
  const root = canvas.requireStructureNode(primaryInstance.instanceId).root;
  const bases = findObjectContaining(root, ":nucleic-bases:");
  assert(bases?.isMesh && !bases.isInstancedMesh, "nucleic bases must use merged deposited geometry");
  equal(bases.geometry.userData.provrNucleic?.implementation, "provr_nucleic_architecture_v2", "nucleic implementation");
  assert(bases.geometry.getAttribute("normal")?.count > 0, "nucleic base geometry requires explicit normals");
  const backbone = findObjectContaining(root, ":nucleic-backbone:");
  equal(backbone.geometry.userData.provrNucleic?.depiction, "parallel_transport_sugar_phosphate_rail", "nucleic backbone depiction");
  assert(backbone.geometry.type === "BufferGeometry", "nucleic backbone must not depend on TubeGeometry/Frenet frames");
  assert(backbone.material.roughness >= 0.4 && backbone.material.roughness <= 0.58, "nucleic backbone must use soft satin material");
});

await test("B-DNA visual fixture preserves rails, base planes and residue ownership", async () => {
  const result = importer.importText({
    text: await fixture("pdb/nucleic_cartoon.pdb"),
    sourceName: "nucleic_cartoon.pdb",
  });
  const commit = workspace.addImportResult(result);
  const instance = commit.instances[0];
  const runtime = await attachRuntime(instance);
  const diagnostics = runtime.diagnostics();
  equal(diagnostics.nucleicChains, 2, "B-DNA chain count");
  equal(diagnostics.nucleicBases, 24, "B-DNA base count");
  assert(diagnostics.nucleicBackbones >= 2, "both sugar-phosphate rails must render");
  equal(diagnostics.nucleicDepiction, "provr_nucleic_architecture_v2", "nucleic visual signature");
  equal(diagnostics.nucleicScientificBasis, "deposited_sugar_phosphate_and_base_ring_planes", "nucleic scientific basis");
  equal(diagnostics.nucleicPairingInference, false, "base pairing must not be fabricated");
  assert(diagnostics.nucleicBackboneVertices > 0 && diagnostics.nucleicBaseVertices > 0, "nucleic geometry budgets must be reported");
  assert(diagnostics.nucleicBaseTriangles > diagnostics.nucleicBases * 8, "beveled base plates must have real surface geometry");

  const root = canvas.requireStructureNode(instance.instanceId).root;
  const backbone = findObjectContaining(root, ":nucleic-backbone:");
  const bases = findObjectContaining(root, ":nucleic-bases:");
  for (const mesh of [backbone, bases]) {
    assert(mesh?.isMesh, "nucleic mesh must exist");
    const position = mesh.geometry.getAttribute("position");
    const normal = mesh.geometry.getAttribute("normal");
    assert(position?.count > 0 && normal?.count === position.count, "nucleic positions and normals must align");
    for (let index = 0; index < position.count; index += 1) {
      for (const value of [position.getX(index), position.getY(index), position.getZ(index), normal.getX(index), normal.getY(index), normal.getZ(index)]) {
        assert(Number.isFinite(value), "nucleic geometry must contain only finite values");
      }
    }
    const owners = mesh.geometry.userData.provrNucleicOwners;
    const triangleCount = mesh.geometry.index.count / 3;
    equal(owners.triangleOwnerIndices.length, triangleCount, "nucleic triangle ownership table");
    const target = pickRegistry.resolve({ object: mesh, faceIndex: 0 });
    equal(target.kind, "component", "nucleic face target kind");
    equal(target.componentIds.length, 1, "nucleic face resolves one nucleotide");
  }

  await manager.removeInstance(instance.instanceId);
  workspace.removeDocument(result.document.documentId);
});

await test("visual render produces non-background molecular pixels", () => {
  const coverage = pixelCoverage(canvas);
  assert(coverage > 0.0005, `molecular pixel coverage must be positive, received ${coverage}`);
  assert(coverage < 0.8, `molecular pixel coverage must remain bounded, received ${coverage}`);
});

await test("water is preserved but hidden by the default policy", () => {
  const model = primaryImport.models[0];
  const waterAtoms = new Set(model.topology.waters.flatMap((component) => component.atomIds));
  const diagnostics = primaryRuntime.diagnostics();
  equal(diagnostics.atoms, model.topology.atomCount - waterAtoms.size, "default visible atom count");
  assert(waterAtoms.size > 0, "fixture must retain water");
});

await test("water can be shown without changing molecular topology", async () => {
  const model = primaryImport.models[0];
  const topologyBefore = JSON.stringify(model.topology.statistics());
  primaryRuntime = await setRuntimeLayer(primaryInstance.instanceId, "water", true);
  equal(primaryRuntime.diagnostics().atoms, model.topology.atomCount, "water-visible atom count");
  equal(JSON.stringify(model.topology.statistics()), topologyBefore, "topology remains unchanged");
  primaryRuntime = await setRuntimeLayer(primaryInstance.instanceId, "water", false);
});

await test("HETATM and non-polymer components have a dedicated visible ball-and-stick layer", async () => {
  const model = primaryImport.models[0];
  const componentById = new Map(model.topology.listComponents().map((component) => [component.componentId, component]));
  const expectedHetatmAtoms = model.topology.listAtoms().filter((atom) => (
    atom.sourceRecordType === SourceRecordType.PDB_HETATM
    && componentById.get(atom.componentId)?.componentType !== "water"
  ));
  const diagnostics = primaryRuntime.diagnostics();
  equal(diagnostics.heterogenAtoms, expectedHetatmAtoms.length, "visible HETATM atom count");
  assert(diagnostics.heterogenBonds >= 1, "HETATM bonds must be visible");
  const root = canvas.requireStructureNode(primaryInstance.instanceId).root;
  const heterogenMesh = findObject(root, ":heterogen-atoms");
  assert(heterogenMesh && heterogenMesh.count === expectedHetatmAtoms.length, "dedicated HETATM mesh must exist");
  const target = pickRegistry.resolve({ object: heterogenMesh, instanceId: 0 });
  equal(target.kind, "atom", "HETATM pick target kind");
  primaryRuntime = await setRuntimeLayer(primaryInstance.instanceId, "heterogen", false);
  equal(primaryRuntime.diagnostics().heterogenAtoms ?? 0, 0, "hidden HETATM layer count");
  primaryRuntime = await setRuntimeLayer(primaryInstance.instanceId, "heterogen", true);
  equal(primaryRuntime.diagnostics().heterogenAtoms, expectedHetatmAtoms.length, "restored HETATM layer count");
});

await test("PickRegistry resolves atom, bond and polymer semantic targets", () => {
  const root = canvas.requireStructureNode(primaryInstance.instanceId).root;
  const atomMesh = findObject(root, ":atoms");
  const bondMesh = findObject(root, ":bonds");
  const cartoon = findObjectContaining(root, ":cartoon:");
  const atomTarget = pickRegistry.resolve({ object: atomMesh, instanceId: 0 });
  const bondTarget = pickRegistry.resolve({ object: bondMesh, instanceId: 0 });
  const componentTarget = pickRegistry.resolve({ object: cartoon, faceIndex: 0 });
  equal(atomTarget.kind, "atom", "atom target kind");
  equal(bondTarget.kind, "bond", "bond target kind");
  equal(componentTarget.kind, "component", "cartoon target kind");
  equal(componentTarget.componentIds.length, 1, "cartoon target residue cardinality");
  equal(atomTarget.instanceId, primaryInstance.instanceId, "pick instance identity");
});

await test("desktop raycast uses the same semantic PickRegistry", () => {
  const root = canvas.requireStructureNode(primaryInstance.instanceId).root;
  const atomMesh = findObject(root, ":atoms");
  const matrix = new THREE.Matrix4();
  atomMesh.getMatrixAt(0, matrix);
  const world = new THREE.Vector3().setFromMatrixPosition(matrix).applyMatrix4(root.matrixWorld);
  const projected = world.clone().project(canvas.camera);
  const rect = canvas.renderer.domElement.getBoundingClientRect();
  const x = rect.left + ((projected.x + 1) / 2) * rect.width;
  const y = rect.top + ((1 - projected.y) / 2) * rect.height;
  const controller = new CanvasPickController({
    canvasElement: canvas.renderer.domElement,
    camera: canvas.camera,
    scene: canvas.scene,
    pickRegistry,
  });
  const hit = controller.pickAt(x, y);
  controller.dispose();
  assert(hit?.target, "desktop raycast must resolve a semantic target");
  equal(hit.target.instanceId, primaryInstance.instanceId, "desktop raycast instance identity");
});

await test("mmCIF and multiple structures coexist in one Molecular Canvas", async () => {
  const result = importer.importText({
    text: await fixture("mmcif/rna_and_ion.cif"),
    sourceName: "rna_and_ion.cif",
  });
  const commit = workspace.addImportResult(result);
  const instance = commit.instances[0];
  await attachRuntime(instance);
  canvas.fitAll();
  await nextFrame();
  equal(workspace.documentCount, 2, "document count");
  equal(workspace.instanceCount, 2, "instance count");
  equal(canvas.structureNodeCount, 2, "scene root count");
  assert(result.models[0].topology.rnaChains.length === 1, "RNA chain must be retained");
  assert(result.models[0].topology.ions.length === 1, "ion must be retained");
});

await test("one model may have multiple linked scene projections with independent resources", async () => {
  const duplicate = workspace.createInstance(primaryInstance.modelId);
  await attachRuntime(duplicate);
  equal(workspace.instanceCount, 3, "workspace instance count");
  equal(canvas.structureNodeCount, 3, "scene instance count");
  equal(duplicate.modelId, primaryInstance.modelId, "linked projections share one coordinate authority");
  assert(
    canvas.requireStructureNode(primaryInstance.instanceId).root !== canvas.requireStructureNode(duplicate.instanceId).root,
    "linked projections own independent scene nodes",
  );
});

await test("coordinate revision updates geometry without rebuilding topology", () => {
  const model = workspace.requireModel(primaryInstance.modelId);
  const atom = model.topology.listAtoms()[0];
  const before = model.coordinates.get(atom.atomIndex);
  const patch = model.createCoordinatePatch([atom.atomIndex], [before.x + 1.25, before.y, before.z]);
  model.commitCoordinatePatch(patch);
  const outcomes = manager.syncCoordinates(model.modelId);
  assert(outcomes.every((outcome) => outcome.updated), "all model instances must update coordinates");
  const root = canvas.requireStructureNode(primaryInstance.instanceId).root;
  const atomMesh = findObject(root, ":atoms");
  const matrix = new THREE.Matrix4();
  atomMesh.getMatrixAt(0, matrix);
  const rendered = new THREE.Vector3().setFromMatrixPosition(matrix);
  assert(Math.abs(rendered.x - (before.x + 1.25)) < 1e-5, "rendered atom coordinate must follow authoritative revision");
});

await test("prepared runtime replacements preserve the final RepresentationSpec", async () => {
  for (const [layer, visible] of [
    ["line", true],
    ["heterogen", false],
    ["heterogen", true],
    ["atoms", false],
    ["atoms", true],
  ]) {
    await setRuntimeLayer(primaryInstance.instanceId, layer, visible);
  }
  primaryRuntime = manager.requireForInstance(primaryInstance.instanceId);
  equal(primaryRuntime.spec.filter.lineVisible, true, "final line visibility");
  equal(primaryRuntime.spec.filter.heterogenVisible, true, "final HETATM visibility");
  equal(primaryRuntime.spec.filter.atomsVisible, true, "final polymer atom visibility");
  equal(manager.diagnostics().pendingInstanceOperations, 0, "representation operation queue drained");
});

await test("Design, Refinement and Docking share one workspace and canvas", async () => {
  const documentIds = workspace.listDocuments().map((item) => item.documentId).join("|");
  const instanceIds = workspace.listInstances().map((item) => item.instanceId).join("|");
  const workspaceRevision = workspace.revision;
  for (const intent of [ProductIntent.REFINEMENT, ProductIntent.DOCKING, ProductIntent.DESIGN]) {
    intentController.setIntent(intent, { source: "test" });
    await projectIntent(intent);
  }
  equal(workspace.listDocuments().map((item) => item.documentId).join("|"), documentIds, "documents preserved across lenses");
  equal(workspace.listInstances().map((item) => item.instanceId).join("|"), instanceIds, "instances preserved across lenses");
  equal(workspace.revision, workspaceRevision, "workspace revision preserved across lens transitions");
  equal(canvas.structureNodeCount, workspace.instanceCount, "one shared canvas root set");
});

await test("stale representation build is rejected after a coordinate revision changes", async () => {
  const model = workspace.requireModel(primaryInstance.modelId);
  const instance = primaryInstance;
  const sceneNode = canvas.requireStructureNode(instance.instanceId);
  const spec = new RepresentationPolicy().createDefaultSpec(instance, model, intentController.intent)
    .withChanges({ representationId: `representation:${instance.instanceId}:stale-test` });
  const runtime = new RepresentationInstance({
    spec,
    model,
    instance,
    sceneNode,
    pickRegistry,
    visualPolicy: new ElementVisualPolicy(),
    intentProfile: new IntentVisualPolicy().profileFor(intentController.intent),
  });
  const pending = runtime.build({ attach: false });
  const atom = model.topology.listAtoms()[1];
  const current = model.coordinates.get(atom.atomIndex);
  model.commitCoordinatePatch(model.createCoordinatePatch([atom.atomIndex], [current.x, current.y + 0.25, current.z]));
  let stale = false;
  try { await pending; } catch (error) { stale = error.code === "REPRESENTATION_STALE_BUILD"; }
  assert(stale, "stale build must be rejected");
  await runtime.dispose();
  manager.syncCoordinates(model.modelId);
});

await test("unknown components receive atom-based visual fallback", async () => {
  const source = "HETATM    1  C1  ZZZ Z   1       0.000   0.000   0.000  1.00 10.00           C  \nEND\n";
  const result = importer.importText({ text: source, sourceName: "unknown.pdb" });
  const commit = workspace.addImportResult(result);
  const runtime = await attachRuntime(commit.instances[0]);
  equal(runtime.diagnostics().atoms, 1, "unknown atom fallback count");
});

await test("RepresentationSpec and PickTarget are immutable renderer contracts", () => {
  const spec = new RepresentationSpec({ representationId: "spec:test", instanceId: primaryInstance.instanceId });
  assert(Object.isFrozen(spec), "RepresentationSpec must be frozen");
  assert(Object.isFrozen(spec.filter), "RepresentationSpec filter must be frozen");
  const target = new PickTarget({
    documentId: primaryImport.document.documentId,
    modelId: primaryInstance.modelId,
    instanceId: primaryInstance.instanceId,
    representationId: primaryRuntime.representationId,
    kind: "structure",
    topologyRevision: primaryImport.models[0].topologyRevision,
  });
  assert(Object.isFrozen(target), "PickTarget must be frozen");
  assert(Object.isFrozen(target.atomIds), "PickTarget identifiers must be frozen");
});

await test("rigid coordinate preview is transient and commit keeps linked projections visually continuous", async () => {
  const model = workspace.requireModel(primaryInstance.modelId);
  const before = model.coordinates.get(0);
  const beforeRevision = model.coordinateRevision;
  const transform = RigidTransform3D.from({ translation: [7, 2, -3] });
  const previewId = "representation:test:rigid-preview";

  const target = new MolecularCoordinateTargetResolver({ workspace }).resolve(
    MolecularTargetDescriptor.structure({ instanceId: primaryInstance.instanceId, modelId: model.modelId }),
  );
  manager.beginTargetRigidPreview(target.toProjectionTarget(), previewId);
  manager.updateTargetRigidPreview(target.toProjectionTarget(), previewId, transform);
  equal(model.coordinateRevision, beforeRevision, "preview does not mutate coordinate revision");
  for (const instance of workspace.listInstances().filter((item) => item.modelId === model.modelId)) {
    const node = canvas.requireStructureNode(instance.instanceId);
    equal(node.root.matrix.elements[12], 7, "preview scene-node x transform");
    equal(node.root.matrix.elements[13], 2, "preview scene-node y transform");
    equal(node.root.matrix.elements[14], -3, "preview scene-node z transform");
  }

  const atomIndexes = Array.from({ length: model.coordinates.atomCount }, (_, index) => index);
  const afterCoordinates = transform.applyToCoordinates(model.coordinates.snapshot().coordinates);
  model.commitCoordinatePatch(model.createCoordinatePatch(atomIndexes, afterCoordinates, beforeRevision));
  await manager.commitTargetCoordinateChange(target.toProjectionTarget(), {
    previewId,
    transform,
    coordinateRevision: model.coordinateRevision,
  });
  approximately(model.coordinates.get(0).x, before.x + 7, 1e-9, "committed x coordinate");
  approximately(model.coordinates.get(0).y, before.y + 2, 1e-9, "committed y coordinate");
  approximately(model.coordinates.get(0).z, before.z - 3, 1e-9, "committed z coordinate");
  for (const instance of workspace.listInstances().filter((item) => item.modelId === model.modelId)) {
    const node = canvas.requireStructureNode(instance.instanceId);
    equal(node.root.matrix.elements[12], 0, "preview root clears after coordinate commit");
  }
});

await test("chain rigid preview uses target projection without moving the whole structure root", async () => {
  const model = workspace.requireModel(primaryInstance.modelId);
  const chain = model.topology.listChains()[0];
  const descriptor = MolecularTargetDescriptor.chain({
    instanceId: primaryInstance.instanceId,
    modelId: model.modelId,
    chainId: chain.chainId,
  });
  const target = new MolecularCoordinateTargetResolver({ workspace }).resolve(descriptor);
  const previewId = "representation:test:chain-preview";
  const transform = RigidTransform3D.from({ translation: [2, 1, -0.5] });
  const beforeRevision = model.coordinateRevision;
  const beforeTarget = model.coordinates.getMany(target.atomIndexes);

  manager.beginTargetRigidPreview(target.toProjectionTarget(), previewId);
  manager.updateTargetRigidPreview(target.toProjectionTarget(), previewId, transform);
  const node = canvas.requireStructureNode(primaryInstance.instanceId);
  equal(node.root.matrix.elements[12], 0, "chain preview does not translate whole structure root");
  equal(model.coordinateRevision, beforeRevision, "chain preview remains transient");
  const expectedPreview = transform.applyToPoint([beforeTarget[0], beforeTarget[1], beforeTarget[2]]);
  const atomProjection = atomProjectionForAtom(node.root, target.atomIds[0]);
  assert(atomProjection, "target atom projection must exist during chain preview");
  approximately(atomProjection.position.x, expectedPreview.x, 1e-6, "chain preview local x after prior whole-Structure commit");
  approximately(atomProjection.position.y, expectedPreview.y, 1e-6, "chain preview local y after prior whole-Structure commit");
  approximately(atomProjection.position.z, expectedPreview.z, 1e-6, "chain preview local z after prior whole-Structure commit");
  approximately(atomProjection.objectMatrix.elements[12], 0, 1e-9, "atom projection root has no retained whole-Structure x transform");
  approximately(atomProjection.objectMatrix.elements[13], 0, 1e-9, "atom projection root has no retained whole-Structure y transform");
  approximately(atomProjection.objectMatrix.elements[14], 0, 1e-9, "atom projection root has no retained whole-Structure z transform");

  model.commitCoordinatePatch(model.createCoordinatePatch(
    target.atomIndexes,
    transform.applyToCoordinates(beforeTarget),
    beforeRevision,
  ));
  await manager.commitTargetCoordinateChange(target.toProjectionTarget(), {
    previewId,
    transform,
    coordinateRevision: model.coordinateRevision,
  });
  equal(manager.requireForInstance(primaryInstance.instanceId).sourceCoordinateRevision, model.coordinateRevision, "chain projection revision");
  approximately(model.coordinates.get(target.atomIndexes[0]).x, beforeTarget[0] + 2, 1e-9, "chain coordinate x");
});

await test("coordinate-candidate preview is transient and reconciles all target-aware layers from authority", async () => {
  const model = workspace.requireModel(primaryInstance.modelId);
  const residue = model.topology.listComponents().find((component) => component.atomIds.length >= 2);
  assert(residue, "fixture must contain a residue for candidate-coordinate preview");
  const descriptor = MolecularTargetDescriptor.residue({
    instanceId: primaryInstance.instanceId,
    modelId: model.modelId,
    componentId: residue.componentId,
  });
  const target = new MolecularCoordinateTargetResolver({ workspace }).resolve(descriptor, { requireManipulationEnabled: false });
  const beforeRevision = model.coordinateRevision;
  const beforeCoordinates = model.coordinates.getMany(target.atomIndexes);
  const afterCoordinates = new Float64Array(beforeCoordinates);
  for (let offset = 0; offset < afterCoordinates.length; offset += 3) {
    afterCoordinates[offset] += 0.35;
    afterCoordinates[offset + 1] -= 0.15;
    afterCoordinates[offset + 2] += 0.08;
  }
  const preview = Object.freeze({
    kind: "coordinate_candidate",
    policyType: "validation_coordinate_candidate",
    target: target.toProjectionTarget(),
    affectedAtomIndexes: target.atomIndexes,
    afterCoordinates,
    previewDescriptor: Object.freeze({ policyType: "validation_coordinate_candidate" }),
  });
  const previewId = "representation:test:coordinate-candidate";
  manager.beginTargetCoordinatePreview(target.toProjectionTarget(), previewId, preview);
  equal(model.coordinateRevision, beforeRevision, "candidate preview leaves coordinate revision unchanged");
  const node = canvas.requireStructureNode(primaryInstance.instanceId);
  const atomProjection = atomProjectionForAtom(node.root, target.atomIds[0]);
  assert(atomProjection, "candidate target atom projection must exist");
  approximately(atomProjection.position.x, afterCoordinates[0], 1e-6, "candidate atom preview x");
  approximately(atomProjection.position.y, afterCoordinates[1], 1e-6, "candidate atom preview y");
  approximately(atomProjection.position.z, afterCoordinates[2], 1e-6, "candidate atom preview z");

  model.commitCoordinatePatch(model.createCoordinatePatch(target.atomIndexes, afterCoordinates, beforeRevision));
  await manager.commitTargetCoordinateChange(target.toProjectionTarget(), {
    previewId,
    transform: null,
    coordinateRevision: model.coordinateRevision,
    changedAtomIndexes: target.atomIndexes,
    coordinateCandidate: true,
  });
  equal(manager.requireForInstance(primaryInstance.instanceId).sourceCoordinateRevision, model.coordinateRevision, "candidate projection revision");
  const committedProjection = atomProjectionForAtom(node.root, target.atomIds[0]);
  assert(committedProjection, "candidate target atom projection remains after commit");
  approximately(committedProjection.position.x, afterCoordinates[0], 1e-6, "committed candidate atom x");
  approximately(committedProjection.position.y, afterCoordinates[1], 1e-6, "committed candidate atom y");
  approximately(committedProjection.position.z, afterCoordinates[2], 1e-6, "committed candidate atom z");
});

await test("visibility is isolated per StructureInstance", () => {
  const instances = workspace.listInstances();
  const first = instances[0];
  const second = instances[1];
  second.setVisibility(false, second.revision);
  manager.syncInstance(second.instanceId);
  equal(canvas.requireStructureNode(second.instanceId).root.visible, false, "hidden instance root");
  equal(canvas.requireStructureNode(first.instanceId).root.visible, true, "other instance remains visible");
  second.setVisibility(true, second.revision);
  manager.syncInstance(second.instanceId);
});

await test("multi-model documents create independent model representations", async () => {
  const result = importer.importText({
    text: await fixture("pdb/multiple_models.pdb"),
    sourceName: "multiple_models.pdb",
  });
  const commit = workspace.addImportResult(result);
  const instances = [...commit.instances];
  instances.push(workspace.createInstance(commit.models[1].modelId));
  for (const instance of instances) await attachRuntime(instance);
  equal(result.models.length, 2, "source model count");
  assert(instances.every((instance) => manager.requireForInstance(instance.instanceId)), "both models represented");
});

await test("local structure opening enforces extension and byte limits", async () => {
  const service = new StructureOpenService({ maximumBytes: 64 });
  const valid = new File(["ATOM"], "sample.pdb", { type: "chemical/x-pdb" });
  const result = await service.read(valid);
  equal(result.sourceName, "sample.pdb", "local source name");
  let unsupported = false;
  try { await service.read(new File(["x"], "sample.txt")); } catch (error) { unsupported = error instanceof RangeError; }
  assert(unsupported, "unsupported file extension must be rejected");
  let oversized = false;
  try { await service.read(new File(["x".repeat(65)], "large.pdb")); } catch (error) { oversized = error instanceof RangeError; }
  assert(oversized, "oversized local file must be rejected");
});

await test("line representation is a permanent selectable high-density layer", async () => {
  primaryRuntime = await setRuntimeLayer(primaryInstance.instanceId, "line", true);
  const diagnostics = primaryRuntime.diagnostics();
  assert(diagnostics.lineSegments > 0, "line representation must contain bonds");
  const line = findObject(canvas.requireStructureNode(primaryInstance.instanceId).root, ":line");
  assert(line, "line object must be attached to the shared canvas");
});

await test("surface representation uses the proven legacy ProVR fast volume path", async () => {
  primaryRuntime = await setRuntimeLayer(primaryInstance.instanceId, "surface", true);
  const diagnostics = primaryRuntime.diagnostics();
  equal(diagnostics.surfaceMeshes, 1, "surface mesh count");
  equal(diagnostics.surfaceAlgorithm, "legacy_provr_spatial_distance_field_marching_tetrahedra", "surface algorithm provenance");
  assert(diagnostics.surfaceTriangles > 0, "surface must contain polygonized triangles");
  assert(diagnostics.surfaceVertices > 0, "surface must contain polygonized vertices");
  assert(diagnostics.surfaceLegacyFastPolygonizer === true, "legacy fast polygonizer must be active");
  assert(diagnostics.surfaceSpatialCells > 0, "surface spatial acceleration must be active");
  assert(Number.isFinite(diagnostics.surfaceBuildDurationMs), "surface build duration must be observed");
  assert(diagnostics.surfaceBuildDurationMs < 15000, `legacy surface must build within the bounded browser budget, received ${diagnostics.surfaceBuildDurationMs} ms`);
  equal(diagnostics.surfaceSampled, false, "surface must not drop atoms by sampling");
  const surface = findObject(canvas.requireStructureNode(primaryInstance.instanceId).root, ":molecular-surface");
  assert(surface?.geometry?.userData?.provrSurface, "surface geometry must retain source revisions and algorithm metadata");
  assert(surface.material.vertexColors === false, "legacy full-surface default must use one stable range color");
  assert(["4a9bf6", "62d8c3", "55c7d5", "87a8f5", "75cfa3"].includes(surface.material.color.getHexString()), "luminous full-surface identity color");
  assert(surface.geometry.userData.surfaceOwnerAtomIndices instanceof Uint32Array, "surface must retain per-vertex atom ownership");
  assert(surface.geometry.userData.provrSurface.legacyFastPolygonizer === true, "legacy fast polygonizer metadata");
  const target = pickRegistry.resolve({ object: surface, faceIndex: 0 });
  equal(target.kind, "surface", "surface semantic pick kind");
  equal(target.instanceId, primaryInstance.instanceId, "surface pick instance identity");
});

await test("quality profiles rebuild geometry without changing molecular state", async () => {
  const before = workspace.revision;
  primaryRuntime = await setRuntimeQuality(primaryInstance.instanceId, "interactive");
  equal(primaryRuntime.diagnostics().representationQuality, "interactive", "interactive quality");
  primaryRuntime = await setRuntimeQuality(primaryInstance.instanceId, "presentation");
  equal(primaryRuntime.diagnostics().representationQuality, "presentation", "presentation quality");
  equal(workspace.revision, before, "quality changes must not mutate the molecular workspace");
});

await test("Representation diagnostics reconcile runtime resource ownership", () => {
  const diagnostics = manager.diagnostics();
  equal(diagnostics.representations, manager.count, "representation diagnostic count");
  assert(diagnostics.items.every((item) => item.resources >= 1), "each representation owns resources");
  assert(canvas.diagnostics.snapshot().geometries > 0, "scene ownership reports allocated geometry");
  assert(pickRegistry.diagnostics().registrations > 0, "pick registry reports semantic registrations");
});

await test("repeated temporary instance build and disposal returns resource registries to baseline", async () => {
  const baselineRepresentations = manager.count;
  const baselinePicks = pickRegistry.diagnostics().registrations;
  for (let index = 0; index < 3; index += 1) {
    const temporary = workspace.createInstance(primaryInstance.modelId);
    await attachRuntime(temporary);
    await manager.removeInstance(temporary.instanceId);
    workspace.removeInstance(temporary.instanceId);
  }
  equal(manager.count, baselineRepresentations, "representation count after repeated disposal");
  equal(pickRegistry.diagnostics().registrations, baselinePicks, "pick count after repeated disposal");
});

await test("context loss and restoration are explicit canvas lifecycle states", () => {
  const element = canvas.renderer.domElement;
  element.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  equal(canvas.contextState, "lost", "context lost state");
  element.dispatchEvent(new Event("webglcontextrestored"));
  equal(canvas.contextState, "restored", "context restored state");
});

await test("removing one representation does not affect other structures", async () => {
  const before = manager.count;
  const removable = workspace.listInstances().find((item) => item.instanceId !== primaryInstance.instanceId);
  await manager.removeInstance(removable.instanceId);
  workspace.removeInstance(removable.instanceId);
  equal(manager.count, before - 1, "representation count after independent remove");
  assert(manager.requireForInstance(primaryInstance.instanceId), "primary structure remains available");
});

await test("resource ownership returns scene, picks and representations to baseline", async () => {
  await manager.dispose();
  let disposedBoundary = false;
  try { manager.diagnostics(); } catch { disposedBoundary = true; }
  assert(disposedBoundary, "disposed manager must reject access");
  equal(canvas.structureNodeCount, 0, "all structure scene roots released");
  equal(pickRegistry.diagnostics().registrations, 0, "all pick registrations released");
});

pickRegistry.dispose();
canvas.dispose();
workspace.dispose();
intentController.dispose();

const failed = results.filter((item) => item.status === "failed");
const payload = Object.freeze({
  status: failed.length === 0 ? "passed" : "failed",
  passed: results.length - failed.length,
  failed: failed.length,
  results,
});
resultElement.dataset.status = payload.status;
resultElement.textContent = `PROVR_REPRESENTATION_TEST_RESULT:${JSON.stringify(payload, null, 2)}`;
globalThis.__PROVR_REPRESENTATION_TEST_RESULT__ = payload;
