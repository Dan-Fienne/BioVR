import { ImportDiagnosticCode, StructureFormat } from "../MolecularConstants.js";
import { StructureImportError } from "../MolecularErrors.js";
import { DiagnosticCollector } from "../StructureDiagnostics.js";
import { StructureDocument, StructureImportResult } from "../StructureDocument.js";
import { createDocumentId } from "../StructureIdentifiers.js";
import { sha256Hex } from "../Sha256.js";
import { MmcifStructureParser } from "./MmcifStructureParser.js";
import { PdbStructureParser } from "./PdbStructureParser.js";
import { StructureImportLimits } from "./StructureImportLimits.js";
import {
  detectStructureFormat,
  diagnosticHasFatal,
  validateImportInput,
} from "./ImportUtilities.js";

/** Unified, side-effect-free PDB/mmCIF import boundary. */
export class StructureImporter {
  constructor({ limits = new StructureImportLimits(), inferConservativeBonds = true } = {}) {
    if (!(limits instanceof StructureImportLimits)) {
      throw new TypeError("limits must be a StructureImportLimits instance");
    }
    this.limits = limits;
    this.inferConservativeBonds = Boolean(inferConservativeBonds);
    this.parsers = Object.freeze({
      [StructureFormat.PDB]: new PdbStructureParser(),
      [StructureFormat.MMCIF]: new MmcifStructureParser(),
    });
  }

  importText({ text, sourceName = "structure", sourceId = "", format = "" }) {
    const diagnostics = new DiagnosticCollector(this.limits.maximumDiagnostics);
    const byteLength = validateImportInput(text, this.limits, diagnostics);
    const resolvedFormat = detectStructureFormat({ sourceName, text, requestedFormat: format });
    const parser = this.parsers[resolvedFormat];
    if (!parser) throw new StructureImportError("STRUCTURE_UNSUPPORTED_FORMAT", `Unsupported structure format: ${resolvedFormat}`);
    const checksum = `sha256:${sha256Hex(text)}`;
    const documentId = createDocumentId({ sourceName, sourceId, checksum });
    const startedAt = performance.now();
    const parsed = parser.parse(text, {
      documentId,
      diagnostics,
      limits: this.limits,
      sourceName,
      byteLength,
      inferConservativeBonds: this.inferConservativeBonds,
    });
    if (diagnosticHasFatal(diagnostics)) {
      throw new StructureImportError(
        ImportDiagnosticCode.RESOURCE_LIMIT_EXCEEDED,
        "Structure import terminated because of a fatal diagnostic",
        diagnostics.list(),
      );
    }
    const models = parsed.assembler.buildModels();
    const durationMilliseconds = performance.now() - startedAt;
    const modelIds = models.map((model) => model.modelId);
    const modelStatistics = models.map((model) => Object.freeze({
      modelId: model.modelId,
      modelOrdinal: model.modelOrdinal,
      ...model.topology.statistics(),
      coordinateBytes: model.coordinates.byteLength,
    }));
    const statistics = Object.freeze({
      byteLength,
      modelCount: models.length,
      atomCount: modelStatistics.reduce((total, item) => total + item.atoms, 0),
      componentCount: modelStatistics.reduce((total, item) => total + item.components, 0),
      chainCount: modelStatistics.reduce((total, item) => total + item.chains, 0),
      bondCount: modelStatistics.reduce((total, item) => total + item.bonds, 0),
      durationMilliseconds,
      diagnostics: diagnostics.summary(),
      models: Object.freeze(modelStatistics),
    });
    const provenance = Object.freeze({
      importer: "provr-structure-import-v1",
      checksumAlgorithm: "sha256",
      sourceId,
      sourceName,
      format: resolvedFormat,
    });
    const document = new StructureDocument({
      documentId,
      format: resolvedFormat,
      sourceName,
      sourceId,
      checksum,
      byteLength,
      metadata: parsed.metadata,
      diagnostics: diagnostics.list(),
      modelIds,
      provenance,
    });
    return new StructureImportResult({
      document,
      models,
      diagnostics: diagnostics.list(),
      statistics,
      provenance,
    });
  }
}
