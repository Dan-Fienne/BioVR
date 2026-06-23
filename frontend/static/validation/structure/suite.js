import {
  ComponentType,
  CoordinatePatch,
  MolecularWorkspace,
  PolymerType,
  RigidTransform3D,
  RevisionConflictError,
  StructureImporter,
  StructureImportLimits,
  StructureDocument,
  StructureImportError,
  StructureImportResult,
  classifyComponent,
  sha256Hex,
} from "../../domain/molecular/index.js";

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
  const injected = globalThis.__PROVR_STRUCTURE_FIXTURES__?.[path];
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

await test("classification preserves protein, DNA, water, ion and ligand semantics", () => {
  equal(classifyComponent({ residueName: "ALA", sourceRecordType: "pdb_atom" }).polymerType, PolymerType.PROTEIN, "ALA polymer type");
  equal(classifyComponent({ residueName: "DA", sourceRecordType: "pdb_atom" }).polymerType, PolymerType.DNA, "DA polymer type");
  equal(classifyComponent({ residueName: "HOH", sourceRecordType: "pdb_hetatm" }).componentType, ComponentType.WATER, "HOH component type");
  equal(classifyComponent({ residueName: "ZN", sourceRecordType: "pdb_hetatm" }).componentType, ComponentType.ION, "ZN component type");
  equal(classifyComponent({ residueName: "LIG", sourceRecordType: "pdb_hetatm" }).componentType, ComponentType.LIGAND, "unknown HETATM fallback");
});


await test("SHA-256 integrity fingerprint is standards-compatible", () => {
  equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "SHA-256 known vector",
  );
});


await test("document identity is derived from the full SHA-256 digest", async () => {
  const source = await fixture("pdb/mixed_complex.pdb");
  const first = new StructureImporter().importText({ text: source, sourceName: "mixed_complex.pdb" });
  const second = new StructureImporter().importText({ text: source, sourceName: "mixed_complex.pdb" });
  const changed = new StructureImporter().importText({ text: `${source}\nREMARK changed`, sourceName: "mixed_complex.pdb" });
  equal(first.document.documentId, second.document.documentId, "same content document identity");
  assert(first.document.documentId.endsWith(first.document.checksum.replace("sha256:", ":sha256:")), "document ID must embed full SHA-256 digest");
  assert(first.document.documentId !== changed.document.documentId, "different content must produce a different document identity");
});

await test("classification includes RNA, modified residues and saccharides", () => {
  equal(classifyComponent({ residueName: "U", sourceRecordType: "pdb_atom" }).polymerType, PolymerType.RNA, "RNA polymer type");
  equal(classifyComponent({ residueName: "MSE", sourceRecordType: "pdb_hetatm", recordType: "HETATM" }).componentType, ComponentType.MODIFIED_AMINO_ACID, "modified amino acid type");
  equal(classifyComponent({ residueName: "NAG", sourceRecordType: "pdb_hetatm", recordType: "HETATM" }).componentType, ComponentType.SACCHARIDE, "saccharide type");
});

let pdbResult;
await test("PDB import retains complete mixed molecular structure", async () => {
  const importer = new StructureImporter();
  pdbResult = importer.importText({
    text: await fixture("pdb/mixed_complex.pdb"),
    sourceName: "mixed_complex.pdb",
  });
  equal(pdbResult.models.length, 1, "PDB model count");
  const model = pdbResult.models[0];
  assert(model.topology.atomCount >= 20, "PDB atom count must include protein, DNA, HETATM, ion and water");
  equal(model.topology.proteinChains.length, 1, "protein chain count");
  equal(model.topology.dnaChains.length, 1, "DNA chain count");
  equal(model.topology.waters.length, 1, "water count");
  equal(model.topology.ions.length, 1, "ion count");
  equal(model.topology.ligands.length, 1, "ligand count");
  assert(model.topology.bondCount > 0, "bond topology must be available before representation");
  assert(model.topology.secondaryStructureCount >= 1, "PDB HELIX must be retained");
  assert(model.topology.listComponents().some((component) => component.secondaryStructure === "helix"), "protein components must expose resolved secondary structure");
  assert(pdbResult.document.checksum.startsWith("sha256:"), "document checksum must use SHA-256");
  equal(pdbResult.document.checksum.length, 71, "SHA-256 checksum envelope length");
  assert(pdbResult.diagnostics.some((item) => item.code === "STRUCTURE_ALTLOC_SELECTED"), "altLoc decision must be diagnostic");
  assert(Object.isFrozen(model.topology.listAtoms()), "topology atom collection must be read-only");
});

await test("coordinate mutation is atomic, revision checked and reversible", () => {
  const model = pdbResult.models[0];
  const before = model.coordinates.get(0);
  const patch = model.createCoordinatePatch([0, 1], [
    before.x + 1, before.y + 2, before.z + 3,
    10, 11, 12,
  ]);
  assert(patch instanceof CoordinatePatch, "createCoordinatePatch must return CoordinatePatch");
  const mutation = model.commitCoordinatePatch(patch);
  equal(mutation.previousRevision, 0, "previous coordinate revision");
  equal(mutation.committedRevision, 1, "committed coordinate revision");
  approximately(model.coordinates.get(0).x, before.x + 1, 1e-12, "coordinate commit");
  let conflict = false;
  try {
    model.commitCoordinatePatch(patch);
  } catch (error) {
    conflict = error instanceof RevisionConflictError;
  }
  assert(conflict, "stale coordinate patch must be rejected");
  const restored = model.restoreCoordinateMutation(mutation);
  equal(restored.committedRevision, 2, "restore coordinate revision");
  approximately(model.coordinates.get(0).x, before.x, 1e-12, "coordinate restore");
  assert(model.coordinates.toFloat32Array() instanceof Float32Array, "render buffer must be Float32Array");
  const bounds = model.coordinates.computeBounds();
  const centroid = model.coordinates.computeCentroid();
  assert(bounds && bounds.max.x > bounds.min.x, "coordinate bounds must be available");
  assert(centroid && Number.isFinite(centroid.x), "coordinate centroid must be finite");
});


await test("molecular classification is renderer-neutral", () => {
  const classification = classifyComponent({ residueName: "ALA", sourceRecordType: "pdb_atom" });
  assert(!Object.hasOwn(classification, "displayIntent"), "domain classification must not prescribe a renderer");
  assert(!Object.hasOwn(pdbResult.models[0].topology.listComponents()[0], "displayIntent"), "topology components must remain renderer-neutral");
});

await test("coordinate mutations and rigid transforms are truly immutable", () => {
  const model = pdbResult.models[0];
  const position = model.coordinates.get(0);
  const patch = model.createCoordinatePatch([0], [position.x + 0.5, position.y, position.z]);
  const patchIndexes = patch.atomIndexes;
  const patchAfter = patch.afterCoordinates;
  patchIndexes[0] = 999999;
  patchAfter[0] = 999999;
  equal(patch.atomIndexes[0], 0, "patch atom index defensive copy");
  approximately(patch.afterCoordinates[0], position.x + 0.5, 1e-12, "patch coordinate defensive copy");

  const mutation = model.commitCoordinatePatch(patch);
  const mutationBefore = mutation.beforeCoordinates;
  const mutationAfter = mutation.afterCoordinates;
  mutationBefore[0] = 999999;
  mutationAfter[0] = 999999;
  approximately(mutation.beforeCoordinates[0], position.x, 1e-12, "mutation before coordinate defensive copy");
  approximately(mutation.afterCoordinates[0], position.x + 0.5, 1e-12, "mutation after coordinate defensive copy");
  model.restoreCoordinateMutation(mutation);

  const transform = RigidTransform3D.from({
    translation: [4, -2, 7],
    rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)],
  });
  const translation = transform.translation;
  const rotation = transform.rotation;
  translation[0] = 999;
  rotation[3] = 0;
  equal(transform.translation[0], 4, "rigid translation defensive copy");
  approximately(transform.rotation[3], Math.cos(Math.PI / 8), 1e-12, "rigid rotation defensive copy");
  const matrix = transform.toMatrix4();
  const roundTrip = RigidTransform3D.fromMatrix4(matrix);
  assert(roundTrip.approximatelyEquals(transform, 1e-10), "rigid matrix round-trip");
  matrix[12] = 999;
  equal(transform.toMatrix4()[12], 4, "rigid matrix defensive copy");
  let scaleRejected = false;
  try {
    RigidTransform3D.fromMatrix4([
      2, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
  } catch { scaleRejected = true; }
  assert(scaleRejected, "rigid transform must reject scale");
});

await test("multi-model PDB imports all models", async () => {
  const result = new StructureImporter().importText({
    text: await fixture("pdb/multiple_models.pdb"),
    sourceName: "multiple_models.pdb",
  });
  equal(result.models.length, 2, "PDB MODEL count");
  equal(result.models[0].topology.atomCount, 2, "first PDB model atom count");
  equal(result.models[1].topology.atomCount, 2, "second PDB model atom count");
});


await test("PDB LINK, SSBOND, ANISOU and TER records retain structural meaning", async () => {
  const result = new StructureImporter({ inferConservativeBonds: false }).importText({
    text: await fixture("pdb/connectivity_records.pdb"),
    sourceName: "connectivity_records.pdb",
  });
  const topology = result.models[0].topology;
  equal(topology.chainCount, 3, "TER-separated same source chain plus ligand chain count");
  const provenances = new Set(topology.listBonds().map((bond) => bond.provenance));
  assert(provenances.has("pdb_ssbond"), "SSBOND provenance must be retained");
  assert(provenances.has("pdb_link"), "LINK provenance must be retained");
  const anisouAtom = topology.listAtoms().find((atom) => atom.sourceIdentifiers.serial === 1);
  assert(anisouAtom?.anisotropicDisplacement, "ANISOU tensor must be attached to the atom");
  approximately(anisouAtom.anisotropicDisplacement.u11, 0.1, 1e-12, "ANISOU scaling");
});

await test("PDB insertion codes produce distinct stable components", async () => {
  const result = new StructureImporter().importText({
    text: await fixture("pdb/insertion_codes.pdb"),
    sourceName: "insertion_codes.pdb",
  });
  const components = result.models[0].topology.listComponents();
  equal(components.length, 2, "insertion-code component count");
  assert(components[0].componentId !== components[1].componentId, "42 and 42A must not collide");
  equal(components[1].sourceIdentifiers.insertionCode, "A", "insertion code retention");
});

await test("mmCIF RNA, ion and multiline metadata are retained", async () => {
  const result = new StructureImporter().importText({
    text: await fixture("mmcif/rna_and_ion.cif"),
    sourceName: "rna_and_ion.cif",
  });
  equal(result.models[0].topology.rnaChains.length, 1, "RNA chain count");
  equal(result.models[0].topology.ions.length, 1, "magnesium ion count");
  assert(result.document.metadata.title.includes("multiline title"), "semicolon multiline title retention");
});

let cifResult;
await test("mmCIF import retains auth/label identifiers and mixed molecular categories", async () => {
  cifResult = new StructureImporter().importText({
    text: await fixture("mmcif/mixed_complex.cif"),
    sourceName: "mixed_complex.cif",
  });
  equal(cifResult.models.length, 1, "mmCIF model count");
  const topology = cifResult.models[0].topology;
  assert(topology.atomCount >= 11, "mmCIF atom count");
  equal(topology.proteinChains.length, 1, "mmCIF protein chain count");
  equal(topology.dnaChains.length, 1, "mmCIF DNA chain count");
  equal(topology.waters.length, 1, "mmCIF water count");
  equal(topology.ligands.length, 1, "mmCIF ligand count");
  const atom = topology.listAtoms().find((item) => item.sourceIdentifiers.authAtomId === "CA");
  assert(atom, "auth atom identifier must be retained");
  assert(atom.sourceIdentifiers.labelAtomId === "CA", "label atom identifier must be retained");
  assert(cifResult.diagnostics.some((item) => item.code === "STRUCTURE_ALTLOC_SELECTED"), "mmCIF altLoc diagnostic");
  assert(cifResult.diagnostics.some((item) => item.code === "STRUCTURE_DUPLICATE_BOND"), "chem_comp_bond and struct_conn duplicate must be deduplicated diagnostically");
});

await test("mmCIF secondary structure survives author-chain collisions and template gaps stay bounded", async () => {
  const result = new StructureImporter().importText({
    text: await fixture("mmcif/secondary_auth_collision.cif"),
    sourceName: "secondary_auth_collision.cif",
  });
  const topology = result.models[0].topology;
  equal(topology.secondaryStructureCount, 1, "secondary structure range count");
  assert(
    topology.listComponents().filter((component) => component.polymerType === PolymerType.PROTEIN)
      .every((component) => component.secondaryStructure === "helix"),
    "author-chain collision must not redirect the helix to a non-polymer chain",
  );
  equal(topology.ligands.length, 1, "colliding author chain ligand retained");
  const partial = result.diagnostics.filter(
    (item) => item.code === "MMCIF_PARTIAL_COMPONENT_BOND_TEMPLATE",
  );
  equal(partial.length, 1, "partial chemical component template summary count");
  assert(
    !result.diagnostics.some(
      (item) => item.code === "STRUCTURE_UNRESOLVED_BOND"
        && item.recordType === "chem_comp_bond",
    ),
    "missing optional template atoms must not flood unresolved-bond warnings",
  );
  assert(result.diagnostics.length <= 8, "fixture diagnostics must remain bounded and actionable");
});

await test("non-sequential mmCIF source model numbers map to stable model ordinals", async () => {
  const result = new StructureImporter().importText({
    text: await fixture("mmcif/multiple_models.cif"),
    sourceName: "multiple_models.cif",
  });
  equal(result.models.length, 2, "mmCIF model count");
  equal(result.models[0].modelOrdinal, 1, "first stable model ordinal");
  equal(result.models[1].modelOrdinal, 2, "second stable model ordinal");
});

await test("invalid coordinates never become silent zero coordinates", async () => {
  let rejected = false;
  try {
    new StructureImporter().importText({
      text: await fixture("pdb/invalid_coordinate.pdb"),
      sourceName: "invalid_coordinate.pdb",
    });
  } catch (error) {
    rejected = error instanceof StructureImportError
      && error.diagnostics.some((item) => item.code === "STRUCTURE_INVALID_COORDINATE");
  }
  assert(rejected, "invalid coordinate input must fail with a stable diagnostic");
});

await test("empty input is rejected with a stable fatal diagnostic", () => {
  let rejected = false;
  try {
    new StructureImporter().importText({ text: "   ", sourceName: "empty.pdb" });
  } catch (error) {
    rejected = error instanceof StructureImportError
      && error.code === "STRUCTURE_EMPTY_INPUT";
  }
  assert(rejected, "empty structure input must be rejected");
});

await test("resource limits reject oversized model before workspace mutation", async () => {
  const importer = new StructureImporter({
    limits: new StructureImportLimits({ maximumAtomsPerModel: 1 }),
  });
  let rejected = false;
  try {
    importer.importText({
      text: await fixture("pdb/multiple_models.pdb"),
      sourceName: "multiple_models.pdb",
    });
  } catch (error) {
    rejected = error instanceof StructureImportError;
  }
  assert(rejected, "atom limit must reject the import");
});


await test("import-result invariants reject model-order mismatches", async () => {
  const result = new StructureImporter().importText({
    text: await fixture("pdb/multiple_models.pdb"),
    sourceName: "multiple_models.pdb",
  });
  const reversedIds = [...result.document.modelIds].reverse();
  const invalidDocument = new StructureDocument({
    documentId: result.document.documentId,
    format: result.document.format,
    sourceName: result.document.sourceName,
    sourceId: result.document.sourceId,
    checksum: result.document.checksum,
    byteLength: result.document.byteLength,
    metadata: result.document.metadata,
    diagnostics: result.document.diagnostics,
    modelIds: reversedIds,
    provenance: result.document.provenance,
  });
  let rejected = false;
  try {
    new StructureImportResult({
      document: invalidDocument,
      models: result.models,
      diagnostics: result.diagnostics,
      statistics: result.statistics,
      provenance: result.provenance,
    });
  } catch { rejected = true; }
  assert(rejected, "model ID order mismatch must be rejected");
  result.models.forEach((model) => model.dispose());
});

await test("failed instance construction does not consume an ordinal or mutate workspace", async () => {
  const instanceResult = new StructureImporter().importText({
    text: await fixture("mmcif/mixed_complex.cif"),
    sourceName: "transactional_instance.cif",
  });
  const workspace = new MolecularWorkspace();
  const commit = workspace.addImportResult(instanceResult);
  const modelId = commit.models[0].modelId;
  const revisionBefore = workspace.revision;
  let rejected = false;
  try { workspace.createInstance(modelId, { worldTransform: [1, 2, 3] }); } catch { rejected = true; }
  assert(rejected, "invalid instance construction must be rejected");
  equal(workspace.revision, revisionBefore, "failed instance construction must not change workspace revision");
  equal(workspace.instanceCount, 1, "failed instance construction must not add an instance");
  const valid = workspace.createInstance(modelId);
  assert(valid.instanceId.endsWith(":instance:2"), "failed construction must not consume the next ordinal");
  workspace.dispose();
});

await test("workspace rejects import results whose resources became invalid before commit", async () => {
  const result = new StructureImporter().importText({
    text: await fixture("pdb/insertion_codes.pdb"),
    sourceName: "dynamic_integrity.pdb",
  });
  result.models[0].dispose();
  const workspace = new MolecularWorkspace();
  const revisionBefore = workspace.revision;
  let rejected = false;
  try { workspace.addImportResult(result); } catch { rejected = true; }
  assert(rejected, "disposed model must be rejected before workspace commit");
  equal(workspace.revision, revisionBefore, "failed integrity check must preserve workspace revision");
  equal(workspace.documentCount, 0, "failed integrity check must preserve workspace contents");
  workspace.dispose();
});

await test("workspace owns multiple documents and projections while models remain the coordinate authority", async () => {
  const workspace = new MolecularWorkspace();
  const firstCommit = workspace.addImportResult(pdbResult);
  equal(workspace.documentCount, 1, "workspace document count after first commit");
  equal(workspace.modelCount, 1, "workspace model count after first commit");
  equal(workspace.instanceCount, 1, "default instance count");
  const revisionBeforeDuplicate = workspace.revision;
  let duplicateRejected = false;
  try { workspace.addImportResult(pdbResult); } catch { duplicateRejected = true; }
  assert(duplicateRejected, "duplicate document commit must be rejected");
  equal(workspace.revision, revisionBeforeDuplicate, "failed commit must not change workspace revision");
  equal(workspace.documentCount, 1, "failed commit must not mutate workspace");
  const linkedInstance = workspace.createInstance(firstCommit.models[0].modelId, { setActive: true });
  equal(workspace.instanceCount, 2, "same model may have multiple projections");
  equal(linkedInstance.modelId, firstCommit.instances[0].modelId, "linked projections share one model authority");
  const linkedRevision = linkedInstance.revision;
  linkedInstance.setVisibility(false, linkedRevision);
  equal(firstCommit.instances[0].visible, true, "projection visibility remains instance-local");
  let visibilityConflict = false;
  try { linkedInstance.setVisibility(true, linkedRevision); } catch (error) { visibilityConflict = error instanceof RevisionConflictError; }
  assert(visibilityConflict, "stale instance projection state must be rejected");
  const secondCommit = workspace.addImportResult(cifResult);
  equal(workspace.documentCount, 2, "multiple documents");
  equal(workspace.modelCount, 2, "multiple models");
  equal(workspace.instanceCount, 3, "multiple default and linked instances");
  workspace.setActiveInstance(secondCommit.instances[0].instanceId);
  equal(workspace.activeInstanceId, secondCommit.instances[0].instanceId, "active instance is a focus, not the only instance");
  workspace.removeDocument(cifResult.document.documentId);
  equal(workspace.documentCount, 1, "document removal is isolated");
  equal(workspace.modelCount, 1, "removed document models are disposed");
  equal(workspace.instanceCount, 2, "unrelated instances remain");
  workspace.dispose();
  let disposedRejected = false;
  try { workspace.listModels(); } catch { disposedRejected = true; }
  assert(disposedRejected, "disposed workspace must reject access");
});

const failed = results.filter((item) => item.status === "failed");
const payload = { status: failed.length === 0 ? "passed" : "failed", passed: results.length - failed.length, failed: failed.length, results };
resultElement.dataset.status = payload.status;
resultElement.textContent = `PROVR_STRUCTURE_TEST_RESULT:${JSON.stringify(payload)}`;
window.__PROVR_STRUCTURE_TEST_RESULT__ = payload;
