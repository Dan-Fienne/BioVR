import {
  DiagnosticSeverity,
  ImportDiagnosticCode,
  SourceRecordType,
  StructureFormat,
} from "../MolecularConstants.js";
import { StructureImportError } from "../MolecularErrors.js";

const PERIODIC_TABLE = new Set([
  "H", "HE", "LI", "BE", "B", "C", "N", "O", "F", "NE", "NA", "MG", "AL",
  "SI", "P", "S", "CL", "AR", "K", "CA", "SC", "TI", "V", "CR", "MN", "FE",
  "CO", "NI", "CU", "ZN", "GA", "GE", "AS", "SE", "BR", "KR", "RB", "SR", "Y",
  "ZR", "NB", "MO", "TC", "RU", "RH", "PD", "AG", "CD", "IN", "SN", "SB", "TE",
  "I", "XE", "CS", "BA", "LA", "CE", "PR", "ND", "PM", "SM", "EU", "GD", "TB",
  "DY", "HO", "ER", "TM", "YB", "LU", "HF", "TA", "W", "RE", "OS", "IR", "PT",
  "AU", "HG", "TL", "PB", "BI", "PO", "AT", "RN", "FR", "RA", "AC", "TH", "PA",
  "U", "NP", "PU", "AM", "CM", "BK", "CF", "ES", "FM", "MD", "NO", "LR",
]);

export function encodedByteLength(text) {
  return new TextEncoder().encode(text).byteLength;
}

export function validateImportInput(text, limits, diagnostics) {
  if (typeof text !== "string") throw new TypeError("Structure input must be a string");
  if (text.trim() === "") {
    diagnostics.fatal(ImportDiagnosticCode.EMPTY_INPUT, "Structure input is empty");
    throw new StructureImportError(
      ImportDiagnosticCode.EMPTY_INPUT,
      "Structure input is empty",
      diagnostics.list(),
    );
  }
  const byteLength = encodedByteLength(text);
  if (byteLength > limits.maximumInputBytes) {
    diagnostics.fatal(ImportDiagnosticCode.INPUT_TOO_LARGE, "Structure input exceeds the configured byte limit", {
      details: { byteLength, maximumInputBytes: limits.maximumInputBytes },
    });
    throw new StructureImportError(
      ImportDiagnosticCode.INPUT_TOO_LARGE,
      "Structure input exceeds the configured byte limit",
      diagnostics.list(),
      { byteLength, maximumInputBytes: limits.maximumInputBytes },
    );
  }
  return byteLength;
}

export function detectStructureFormat({ sourceName = "", text, requestedFormat = "" }) {
  const requested = String(requestedFormat || "").toLowerCase();
  if (Object.values(StructureFormat).includes(requested)) return requested;
  const lowerName = String(sourceName).toLowerCase();
  if (lowerName.endsWith(".cif") || lowerName.endsWith(".mmcif")) return StructureFormat.MMCIF;
  if (lowerName.endsWith(".pdb") || lowerName.endsWith(".ent")) return StructureFormat.PDB;
  const trimmed = text.trimStart();
  if (/^data_[^\s]+/i.test(trimmed) || /\n_atom_site\./i.test(`\n${trimmed}`)) {
    return StructureFormat.MMCIF;
  }
  return StructureFormat.PDB;
}

export function parseInteger(value) {
  const normalized = String(value ?? "").trim();
  if (!/^[+-]?\d+$/.test(normalized)) return null;
  const parsed = Number.parseInt(normalized, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function parseFiniteFloat(value) {
  const normalized = String(value ?? "").trim().replace(/\([0-9]+\)$/, "");
  if (normalized === "" || normalized === "." || normalized === "?") return null;
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function cleanValue(value, fallback = "") {
  const normalized = String(value ?? "").trim();
  return normalized === "" || normalized === "." || normalized === "?" ? fallback : normalized;
}

export function normalizeAltLocation(value) {
  return cleanValue(value, "").toUpperCase();
}

export function normalizeElement(value) {
  const raw = cleanValue(value, "").replace(/[^A-Za-z]/g, "").toUpperCase();
  if (!raw) return "";
  const candidate = raw.length === 1 ? raw : `${raw[0]}${raw.slice(1).toLowerCase()}`.toUpperCase();
  return PERIODIC_TABLE.has(candidate) ? candidate : "";
}

export function inferElement({ explicitElement, atomName, sourceRecordType, recordType = "", residueName, diagnostics, location }) {
  const explicit = normalizeElement(explicitElement);
  if (explicit) return explicit;
  const rawName = String(atomName ?? "").trim();
  const letters = rawName.replace(/[^A-Za-z]/g, "").toUpperCase();
  let candidate = "";
  const sourceRecord = String(recordType || "").toUpperCase();
  if ((sourceRecordType === SourceRecordType.PDB_ATOM || sourceRecord === "ATOM") && /^[A-Z][A-Z0-9'"*]{0,3}$/.test(rawName)) {
    candidate = normalizeElement(letters.slice(0, 1));
  } else {
    candidate = normalizeElement(letters.slice(0, 2)) || normalizeElement(letters.slice(0, 1));
  }
  if (candidate) {
    diagnostics.warning(ImportDiagnosticCode.ELEMENT_INFERRED, "Element was inferred from atom identity", {
      ...location,
      field: "element",
      details: { atomName: rawName, residueName, inferredElement: candidate },
    });
    return candidate;
  }
  diagnostics.warning(ImportDiagnosticCode.ELEMENT_UNKNOWN, "Element could not be determined", {
    ...location,
    field: "element",
    details: { atomName: rawName, residueName },
  });
  return "X";
}

export function selectAlternateLocations(candidates, diagnostics) {
  const grouped = new Map();
  for (const candidate of candidates) {
    const key = candidate.altGroupKey;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(candidate);
  }
  const selected = [];
  for (const group of grouped.values()) {
    if (group.length === 1) {
      selected.push(group[0]);
      continue;
    }
    const ordered = [...group].sort((left, right) => {
      const leftBlank = left.altLoc === "" ? 1 : 0;
      const rightBlank = right.altLoc === "" ? 1 : 0;
      if (leftBlank !== rightBlank) return rightBlank - leftBlank;
      if (left.occupancy !== right.occupancy) return right.occupancy - left.occupancy;
      const leftA = left.altLoc === "A" ? 1 : 0;
      const rightA = right.altLoc === "A" ? 1 : 0;
      if (leftA !== rightA) return rightA - leftA;
      const altCompare = left.altLoc.localeCompare(right.altLoc);
      return altCompare !== 0 ? altCompare : left.sourceOrdinal - right.sourceOrdinal;
    });
    const winner = ordered[0];
    selected.push(winner);
    diagnostics.info(ImportDiagnosticCode.ALTLOC_SELECTED, "Alternate location was selected deterministically", {
      lineNumber: winner.lineNumber,
      recordType: winner.recordType,
      modelOrdinal: winner.modelOrdinal,
      details: {
        selectedAltLoc: winner.altLoc || "blank",
        candidates: ordered.map((item) => ({ altLoc: item.altLoc || "blank", occupancy: item.occupancy })),
      },
    });
  }
  return selected.sort((left, right) => left.sourceOrdinal - right.sourceOrdinal);
}

export function diagnosticHasFatal(diagnostics) {
  return diagnostics.list().some((item) => item.severity === DiagnosticSeverity.FATAL);
}
