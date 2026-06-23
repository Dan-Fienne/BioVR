import {
  BondProvenance,
  ImportDiagnosticCode,
  SecondaryStructureType,
  SourceRecordType,
} from "../MolecularConstants.js";
import { StructureImportError } from "../MolecularErrors.js";
import { StructureAssembler } from "./StructureAssembler.js";
import {
  inferElement,
  normalizeAltLocation,
  parseFiniteFloat,
  parseInteger,
} from "./ImportUtilities.js";

function column(line, start, end) {
  return line.slice(start - 1, end).trim();
}

function appendMetadata(metadata, key, value, maximumCharacters) {
  const clean = String(value ?? "").trim();
  if (!clean) return;
  const current = metadata[key] ?? "";
  const joined = current ? `${current} ${clean}` : clean;
  metadata[key] = joined.slice(0, maximumCharacters);
}

function modelComponentKey(modelOrdinal, chainId, sequence, insertionCode, residueName) {
  return `${modelOrdinal}|${chainId || "blank"}|${sequence}|${insertionCode || ""}|${residueName}`;
}

/** Independent fixed-column PDB reader. It never mutates a live workspace. */
export class PdbStructureParser {
  parse(text, { documentId, diagnostics, limits, sourceName, byteLength, inferConservativeBonds = true }) {
    const metadata = {
      title: "",
      classification: "",
      pdbId: "",
      compound: "",
      source: "",
      keywords: "",
      experimentalMethod: "",
      authors: "",
      crystal: null,
    };
    const assembler = new StructureAssembler({
      documentId,
      metadata,
      diagnostics,
      limits,
      inferConservativeBonds,
      provenance: {
        format: "pdb",
        sourceName,
        parser: "provr-pdb-v1",
        byteLength,
      },
    });
    const lines = text.split(/\r\n|\n|\r/);
    if (lines.length > limits.maximumLines) {
      diagnostics.fatal(ImportDiagnosticCode.TOO_MANY_LINES, "PDB input exceeds the configured line limit", {
        details: { lineCount: lines.length, maximumLines: limits.maximumLines },
      });
      throw new StructureImportError(
        ImportDiagnosticCode.TOO_MANY_LINES,
        "PDB input exceeds the configured line limit",
        diagnostics.list(),
      );
    }

    let currentModelOrdinal = 1;
    let currentSourceModelNumber = 1;
    let explicitModels = false;
    let nextModelOrdinal = 0;
    let atomOrdinal = 0;
    let generatedComponentOrdinal = 0;
    let currentSegmentOrdinal = 1;
    const atomCandidatesByModelAndSerial = new Map();
    const componentOrdinals = new Map();
    const unknownRecords = new Set();

    lines.forEach((line, lineIndex) => {
      const lineNumber = lineIndex + 1;
      if (line.length > limits.maximumLineLength) {
        diagnostics.error(ImportDiagnosticCode.LINE_TOO_LONG, "PDB line exceeds the configured length limit", {
          lineNumber,
          sourceExcerpt: line,
          details: { lineLength: line.length, maximumLineLength: limits.maximumLineLength },
        });
        return;
      }
      const recordType = column(line, 1, 6).toUpperCase();
      if (!recordType) return;

      switch (recordType) {
        case "HEADER": {
          metadata.classification = column(line, 11, 50);
          metadata.pdbId = column(line, 63, 66).toUpperCase();
          return;
        }
        case "TITLE": appendMetadata(metadata, "title", column(line, 11, 80), limits.maximumMetadataCharacters); return;
        case "COMPND": appendMetadata(metadata, "compound", column(line, 11, 80), limits.maximumMetadataCharacters); return;
        case "SOURCE": appendMetadata(metadata, "source", column(line, 11, 80), limits.maximumMetadataCharacters); return;
        case "KEYWDS": appendMetadata(metadata, "keywords", column(line, 11, 80), limits.maximumMetadataCharacters); return;
        case "EXPDTA": appendMetadata(metadata, "experimentalMethod", column(line, 11, 80), limits.maximumMetadataCharacters); return;
        case "AUTHOR": appendMetadata(metadata, "authors", column(line, 11, 80), limits.maximumMetadataCharacters); return;
        case "CRYST1": {
          const values = [
            parseFiniteFloat(column(line, 7, 15)),
            parseFiniteFloat(column(line, 16, 24)),
            parseFiniteFloat(column(line, 25, 33)),
            parseFiniteFloat(column(line, 34, 40)),
            parseFiniteFloat(column(line, 41, 47)),
            parseFiniteFloat(column(line, 48, 54)),
          ];
          metadata.crystal = values.every((value) => value != null)
            ? Object.freeze({ a: values[0], b: values[1], c: values[2], alpha: values[3], beta: values[4], gamma: values[5], spaceGroup: column(line, 56, 66) })
            : null;
          return;
        }
        case "MODEL": {
          explicitModels = true;
          nextModelOrdinal += 1;
          currentModelOrdinal = nextModelOrdinal;
          const sourceModelNumber = parseInteger(column(line, 11, 14));
          currentSourceModelNumber = sourceModelNumber ?? currentModelOrdinal;
          currentSegmentOrdinal = 1;
          if (sourceModelNumber == null) {
            diagnostics.warning(ImportDiagnosticCode.INVALID_MODEL_NUMBER, "PDB MODEL number is invalid; sequential model ordinal was used", {
              lineNumber,
              recordType,
              modelOrdinal: currentModelOrdinal,
              sourceExcerpt: line,
            });
          }
          return;
        }
        case "ENDMDL": return;
        case "ATOM":
        case "HETATM": {
          atomOrdinal += 1;
          const serial = parseInteger(column(line, 7, 11));
          const residueSequence = parseInteger(column(line, 23, 26));
          const x = parseFiniteFloat(column(line, 31, 38));
          const y = parseFiniteFloat(column(line, 39, 46));
          const z = parseFiniteFloat(column(line, 47, 54));
          const modelOrdinal = explicitModels ? currentModelOrdinal : 1;
          if (serial == null) {
            diagnostics.error(ImportDiagnosticCode.INVALID_ATOM_SERIAL, "PDB atom serial is invalid", {
              lineNumber,
              recordType,
              modelOrdinal,
              sourceExcerpt: line,
              field: "serial",
            });
            return;
          }
          if (residueSequence == null) {
            diagnostics.error(ImportDiagnosticCode.INVALID_RESIDUE_SEQUENCE, "PDB residue sequence is invalid", {
              lineNumber,
              recordType,
              modelOrdinal,
              sourceExcerpt: line,
              field: "residueSequence",
            });
            return;
          }
          if ([x, y, z].some((value) => value == null)) {
            diagnostics.error(ImportDiagnosticCode.INVALID_COORDINATE, "PDB atom contains an invalid coordinate", {
              lineNumber,
              recordType,
              modelOrdinal,
              sourceExcerpt: line,
              field: "coordinates",
            });
            return;
          }
          const atomName = column(line, 13, 16) || `X${serial}`;
          const residueName = column(line, 18, 20).toUpperCase() || "UNK";
          const chainId = column(line, 22, 22);
          const insertionCode = column(line, 27, 27);
          const altLoc = normalizeAltLocation(column(line, 17, 17));
          const rawOccupancy = column(line, 55, 60);
          const rawBFactor = column(line, 61, 66);
          const occupancy = parseFiniteFloat(rawOccupancy);
          const bFactor = parseFiniteFloat(rawBFactor);
          if (rawOccupancy && occupancy == null) {
            diagnostics.warning(ImportDiagnosticCode.INVALID_OCCUPANCY, "PDB occupancy is invalid; the default value was used", {
              lineNumber,
              recordType,
              modelOrdinal,
              field: "occupancy",
              sourceExcerpt: line,
            });
          }
          if (rawBFactor && bFactor == null) {
            diagnostics.warning(ImportDiagnosticCode.INVALID_B_FACTOR, "PDB B-factor is invalid; the default value was used", {
              lineNumber,
              recordType,
              modelOrdinal,
              field: "bFactor",
              sourceExcerpt: line,
            });
          }
          const componentKey = modelComponentKey(modelOrdinal, chainId, residueSequence, insertionCode, residueName);
          if (!componentOrdinals.has(componentKey)) {
            generatedComponentOrdinal += 1;
            componentOrdinals.set(componentKey, generatedComponentOrdinal);
          }
          const sourceRecordType = recordType === "ATOM"
            ? SourceRecordType.PDB_ATOM
            : SourceRecordType.PDB_HETATM;
          const location = { lineNumber, recordType, modelOrdinal, sourceExcerpt: line };
          const element = inferElement({
            explicitElement: column(line, 77, 78),
            atomName,
            sourceRecordType,
            recordType,
            residueName,
            diagnostics,
            location,
          });
          const candidate = {
            modelOrdinal,
            sourceModelNumber: currentSourceModelNumber,
            sourceOrdinal: atomOrdinal,
            lineNumber,
            recordType,
            sourceRecordType,
            serial,
            atomName,
            authAtomId: atomName,
            labelAtomId: "",
            altLoc,
            residueName,
            authCompId: residueName,
            labelCompId: "",
            chainId,
            authAsymId: chainId,
            labelAsymId: "",
            authSeqId: residueSequence,
            labelSeqId: null,
            insertionCode,
            componentKey,
            componentOrdinal: componentOrdinals.get(componentKey),
            segmentOrdinal: currentSegmentOrdinal,
            x,
            y,
            z,
            occupancy: occupancy ?? 1,
            bFactor: bFactor ?? 0,
            element,
            formalCharge: column(line, 79, 80),
            entityPolymerType: "",
            altGroupKey: `${modelOrdinal}|${chainId}|${residueSequence}|${insertionCode}|${residueName}|${atomName}`,
          };
          assembler.addAtomCandidate(candidate);
          atomCandidatesByModelAndSerial.set(`${modelOrdinal}|${serial}`, candidate);
          return;
        }
        case "CONECT": {
          const leftSerial = parseInteger(column(line, 7, 11));
          if (leftSerial == null) return;
          const counts = new Map();
          for (const [startColumn, endColumn] of [[12, 16], [17, 21], [22, 26], [27, 31], [32, 36], [37, 41], [42, 46], [47, 51]]) {
            const rightSerial = parseInteger(column(line, startColumn, endColumn));
            if (rightSerial != null) counts.set(rightSerial, (counts.get(rightSerial) ?? 0) + 1);
          }
          for (const [rightSerial, order] of counts) {
            assembler.addBondReference({
              modelOrdinal: null,
              left: { serial: leftSerial },
              right: { serial: rightSerial },
              provenance: BondProvenance.PDB_CONECT,
              order,
              lineNumber,
              recordType,
            });
          }
          return;
        }
        case "LINK": {
          const leftSequence = parseInteger(column(line, 23, 26));
          const rightSequence = parseInteger(column(line, 53, 56));
          if (leftSequence != null && rightSequence != null) {
            assembler.addBondReference({
              modelOrdinal: null,
              left: {
                chainId: column(line, 22, 22),
                sequence: leftSequence,
                insertionCode: column(line, 27, 27),
                atomName: column(line, 13, 16),
              },
              right: {
                chainId: column(line, 52, 52),
                sequence: rightSequence,
                insertionCode: column(line, 57, 57),
                atomName: column(line, 43, 46),
              },
              provenance: BondProvenance.PDB_LINK,
              order: 1,
              lineNumber,
              recordType,
            });
          }
          return;
        }
        case "SSBOND": {
          const leftSequence = parseInteger(column(line, 18, 21));
          const rightSequence = parseInteger(column(line, 32, 35));
          if (leftSequence != null && rightSequence != null) {
            assembler.addBondReference({
              modelOrdinal: null,
              left: {
                chainId: column(line, 16, 16),
                sequence: leftSequence,
                insertionCode: column(line, 22, 22),
                atomName: "SG",
              },
              right: {
                chainId: column(line, 30, 30),
                sequence: rightSequence,
                insertionCode: column(line, 36, 36),
                atomName: "SG",
              },
              provenance: BondProvenance.PDB_SSBOND,
              order: 1,
              lineNumber,
              recordType,
            });
          }
          return;
        }
        case "ANISOU": {
          const serial = parseInteger(column(line, 7, 11));
          const modelOrdinal = explicitModels ? currentModelOrdinal : 1;
          const candidate = serial == null ? null : atomCandidatesByModelAndSerial.get(`${modelOrdinal}|${serial}`);
          const values = [
            parseInteger(column(line, 29, 35)),
            parseInteger(column(line, 36, 42)),
            parseInteger(column(line, 43, 49)),
            parseInteger(column(line, 50, 56)),
            parseInteger(column(line, 57, 63)),
            parseInteger(column(line, 64, 70)),
          ];
          if (candidate && values.every((value) => value != null)) {
            candidate.anisotropicDisplacement = {
              u11: values[0] * 1e-4,
              u22: values[1] * 1e-4,
              u33: values[2] * 1e-4,
              u12: values[3] * 1e-4,
              u13: values[4] * 1e-4,
              u23: values[5] * 1e-4,
            };
          }
          return;
        }
        case "TER": {
          currentSegmentOrdinal += 1;
          return;
        }
        case "HELIX": {
          const startSequence = parseInteger(column(line, 22, 25));
          const endSequence = parseInteger(column(line, 34, 37));
          if (startSequence != null && endSequence != null) {
            assembler.addSecondaryRange({
              modelOrdinal: null,
              type: SecondaryStructureType.HELIX,
              chainId: column(line, 20, 20),
              startSequence,
              startInsertion: column(line, 26, 26),
              endSequence,
              endInsertion: column(line, 38, 38),
              sourceId: column(line, 12, 14),
              lineNumber,
              recordType,
            });
          }
          return;
        }
        case "SHEET": {
          const startSequence = parseInteger(column(line, 23, 26));
          const endSequence = parseInteger(column(line, 34, 37));
          if (startSequence != null && endSequence != null) {
            assembler.addSecondaryRange({
              modelOrdinal: null,
              type: SecondaryStructureType.SHEET,
              chainId: column(line, 22, 22),
              startSequence,
              startInsertion: column(line, 27, 27),
              endSequence,
              endInsertion: column(line, 38, 38),
              sourceId: column(line, 12, 14),
              lineNumber,
              recordType,
            });
          }
          return;
        }
        case "END":
        case "MASTER":
        case "REMARK":
        case "SEQRES":
        case "DBREF":
        return;
        default: {
          if (unknownRecords.size < 50 && !unknownRecords.has(recordType)) {
            unknownRecords.add(recordType);
            diagnostics.info(ImportDiagnosticCode.UNKNOWN_RECORD, "Unsupported PDB record was ignored without affecting structure data", {
              lineNumber,
              recordType,
              sourceExcerpt: line,
            });
          }
        }
      }
    });
    return { metadata, assembler };
  }
}
