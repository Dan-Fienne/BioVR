import { DiagnosticSeverity } from "./MolecularConstants.js";

function sanitizeExcerpt(value, maximumLength = 160) {
  const singleLine = String(value ?? "").replace(/[\r\n\t]+/g, " ").trim();
  return singleLine.length <= maximumLength
    ? singleLine
    : `${singleLine.slice(0, maximumLength - 1)}…`;
}

export class StructureDiagnostic {
  constructor({
    severity,
    code,
    message,
    lineNumber = null,
    recordType = "",
    field = "",
    sourceExcerpt = "",
    modelOrdinal = null,
    recoverable = true,
    details = {},
  }) {
    if (!Object.values(DiagnosticSeverity).includes(severity)) {
      throw new TypeError(`Unsupported diagnostic severity: ${severity}`);
    }
    if (typeof code !== "string" || code.trim() === "") {
      throw new TypeError("Diagnostic code must be a non-empty string");
    }
    this.severity = severity;
    this.code = code;
    this.message = String(message);
    this.lineNumber = lineNumber == null ? null : Number(lineNumber);
    this.recordType = String(recordType ?? "");
    this.field = String(field ?? "");
    this.sourceExcerpt = sanitizeExcerpt(sourceExcerpt);
    this.modelOrdinal = modelOrdinal == null ? null : Number(modelOrdinal);
    this.recoverable = Boolean(recoverable);
    this.details = Object.freeze({ ...details });
    Object.freeze(this);
  }
}

export class DiagnosticCollector {
  #items = [];
  #truncated = false;

  constructor(maximumDiagnostics = 500) {
    if (!Number.isInteger(maximumDiagnostics) || maximumDiagnostics < 1) {
      throw new RangeError("maximumDiagnostics must be a positive integer");
    }
    this.maximumDiagnostics = maximumDiagnostics;
  }

  get size() {
    return this.#items.length;
  }

  get truncated() {
    return this.#truncated;
  }

  add(input) {
    if (this.#items.length >= this.maximumDiagnostics) {
      this.#truncated = true;
      return null;
    }
    const diagnostic = input instanceof StructureDiagnostic
      ? input
      : new StructureDiagnostic(input);
    this.#items.push(diagnostic);
    return diagnostic;
  }

  info(code, message, details = {}) {
    return this.add({ severity: DiagnosticSeverity.INFO, code, message, ...details });
  }

  warning(code, message, details = {}) {
    return this.add({ severity: DiagnosticSeverity.WARNING, code, message, ...details });
  }

  error(code, message, details = {}) {
    return this.add({ severity: DiagnosticSeverity.ERROR, code, message, ...details });
  }

  fatal(code, message, details = {}) {
    return this.add({
      severity: DiagnosticSeverity.FATAL,
      code,
      message,
      recoverable: false,
      ...details,
    });
  }

  hasSeverity(severity) {
    return this.#items.some((item) => item.severity === severity);
  }

  list() {
    return Object.freeze([...this.#items]);
  }

  summary() {
    const counts = Object.fromEntries(
      Object.values(DiagnosticSeverity).map((severity) => [severity, 0]),
    );
    for (const item of this.#items) counts[item.severity] += 1;
    return Object.freeze({ ...counts, total: this.#items.length, truncated: this.#truncated });
  }
}
