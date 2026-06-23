export class MolecularDomainError extends Error {
  constructor(code, message, details = {}, options = {}) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export class DisposedResourceError extends MolecularDomainError {
  constructor(resourceType, resourceId) {
    super("MOLECULAR_RESOURCE_DISPOSED", `${resourceType} has been disposed`, {
      resourceType,
      resourceId,
    });
  }
}

export class RevisionConflictError extends MolecularDomainError {
  constructor(resourceId, expectedRevision, actualRevision) {
    super("MOLECULAR_REVISION_CONFLICT", "The molecular resource changed before commit", {
      resourceId,
      expectedRevision,
      actualRevision,
    });
  }
}

export class DuplicateIdentifierError extends MolecularDomainError {
  constructor(kind, identifier) {
    super("MOLECULAR_DUPLICATE_IDENTIFIER", `Duplicate ${kind} identifier`, {
      kind,
      identifier,
    });
  }
}

export class StructureImportError extends MolecularDomainError {
  constructor(code, message, diagnostics = [], details = {}) {
    super(code, message, details);
    this.diagnostics = Object.freeze([...diagnostics]);
  }
}
