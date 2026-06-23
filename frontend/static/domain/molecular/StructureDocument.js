const SHA256_ENVELOPE = /^sha256:[a-f0-9]{64}$/;

function assertUniqueStrings(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new TypeError(`${label} entries must be non-empty strings`);
    }
    if (seen.has(value)) throw new RangeError(`${label} contains duplicate identifier: ${value}`);
    seen.add(value);
  }
}

function assertModelSequence(document, models) {
  const modelIds = models.map((model) => model.modelId);
  if (document.modelIds.length !== modelIds.length) {
    throw new RangeError("StructureDocument modelIds must exactly match imported models");
  }
  for (let index = 0; index < modelIds.length; index += 1) {
    if (document.modelIds[index] !== modelIds[index]) {
      throw new RangeError("StructureDocument modelIds must preserve imported model order");
    }
  }

  const seenModelIds = new Set();
  const seenOrdinals = new Set();
  models.forEach((model, index) => {
    if (!model || typeof model !== "object") throw new TypeError("Imported models must be objects");
    if (model.documentId !== document.documentId) {
      throw new RangeError("All imported models must belong to the imported document");
    }
    if (seenModelIds.has(model.modelId)) throw new RangeError(`Duplicate imported model ID: ${model.modelId}`);
    seenModelIds.add(model.modelId);
    if (!Number.isInteger(model.modelOrdinal) || model.modelOrdinal !== index + 1) {
      throw new RangeError("Imported model ordinals must be deterministic, contiguous, and one-based");
    }
    if (seenOrdinals.has(model.modelOrdinal)) {
      throw new RangeError(`Duplicate imported model ordinal: ${model.modelOrdinal}`);
    }
    seenOrdinals.add(model.modelOrdinal);
    if (model.disposed) throw new RangeError(`Imported model is already disposed: ${model.modelId}`);
    if (typeof model.assertIntegrity !== "function" || model.assertIntegrity() !== true) {
      throw new TypeError(`Imported model does not satisfy the StructureModel integrity contract: ${model.modelId}`);
    }
  });
}

function assertStatistics(statistics, models) {
  if (!statistics || typeof statistics !== "object") {
    throw new TypeError("StructureImportResult requires statistics");
  }
  if (statistics.modelCount !== models.length) {
    throw new RangeError("Import statistics modelCount does not match imported models");
  }
  const atomCount = models.reduce((total, model) => total + model.topology.atomCount, 0);
  const componentCount = models.reduce((total, model) => total + model.topology.componentCount, 0);
  const chainCount = models.reduce((total, model) => total + model.topology.chainCount, 0);
  const bondCount = models.reduce((total, model) => total + model.topology.bondCount, 0);
  const expected = { atomCount, componentCount, chainCount, bondCount };
  for (const [field, value] of Object.entries(expected)) {
    if (statistics[field] !== value) {
      throw new RangeError(`Import statistics ${field} does not match imported models`);
    }
  }
}

export class StructureDocument {
  constructor({
    documentId,
    format,
    sourceName,
    sourceId = "",
    checksum,
    byteLength,
    metadata = {},
    diagnostics = [],
    modelIds = [],
    provenance = {},
  }) {
    if (!documentId || !format) throw new TypeError("StructureDocument requires documentId and format");
    if (!SHA256_ENVELOPE.test(String(checksum ?? ""))) {
      throw new TypeError("StructureDocument checksum must use sha256:<64 lowercase hex characters>");
    }
    if (!String(documentId).endsWith(String(checksum).replace("sha256:", ":sha256:"))) {
      throw new RangeError("StructureDocument ID must be derived from its SHA-256 checksum");
    }
    if (!Number.isInteger(byteLength) || byteLength < 0) {
      throw new RangeError("byteLength must be a non-negative integer");
    }
    if (!Array.isArray(diagnostics)) throw new TypeError("diagnostics must be an array");
    if (!Array.isArray(modelIds) || modelIds.length === 0) {
      throw new RangeError("StructureDocument requires at least one modelId");
    }
    assertUniqueStrings(modelIds, "modelIds");
    this.documentId = documentId;
    this.format = format;
    this.sourceName = String(sourceName || documentId);
    this.sourceId = String(sourceId || "");
    this.checksum = checksum;
    this.byteLength = byteLength;
    this.metadata = Object.freeze({ ...metadata });
    this.diagnostics = Object.freeze([...diagnostics]);
    this.modelIds = Object.freeze([...modelIds]);
    this.provenance = Object.freeze({ ...provenance });
    Object.freeze(this);
  }
}

export class StructureImportResult {
  constructor({ document, models, diagnostics, statistics, provenance = {} }) {
    if (!(document instanceof StructureDocument)) {
      throw new TypeError("StructureImportResult requires a StructureDocument");
    }
    if (!Array.isArray(models) || models.length === 0) {
      throw new RangeError("StructureImportResult requires at least one model");
    }
    if (!Array.isArray(diagnostics)) throw new TypeError("diagnostics must be an array");
    assertModelSequence(document, models);
    assertStatistics(statistics, models);
    this.document = document;
    this.models = Object.freeze([...models]);
    this.diagnostics = Object.freeze([...diagnostics]);
    this.statistics = Object.freeze({ ...statistics });
    this.provenance = Object.freeze({ ...provenance });
    Object.freeze(this);
  }

  /** Revalidate dynamic resource state immediately before a workspace transaction. */
  assertIntegrity() {
    assertModelSequence(this.document, this.models);
    assertStatistics(this.statistics, this.models);
    return true;
  }
}
