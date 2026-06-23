export class RepresentationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export class InvalidRepresentationSpecError extends RepresentationError {
  constructor(message, details = {}) { super("REPRESENTATION_INVALID_SPEC", message, details); }
}
export class DuplicateRepresentationError extends RepresentationError {
  constructor(id) { super("REPRESENTATION_DUPLICATE", `Representation already exists: ${id}`, { representationId: id }); }
}
export class UnknownRepresentationResourceError extends RepresentationError {
  constructor(kind, id) { super("REPRESENTATION_UNKNOWN_RESOURCE", `Unknown ${kind}: ${id}`, { kind, id }); }
}
export class RepresentationLifecycleError extends RepresentationError {
  constructor(id, state, operation) {
    super("REPRESENTATION_INVALID_LIFECYCLE", `Cannot ${operation} representation ${id} from state ${state}`, { id, state, operation });
  }
}
export class StaleRepresentationBuildError extends RepresentationError {
  constructor(id, expected, actual) {
    super("REPRESENTATION_STALE_BUILD", `Stale representation build was rejected: ${id}`, { id, expected, actual });
  }
}
export class RepresentationDisposedError extends RepresentationError {
  constructor(id) { super("REPRESENTATION_DISPOSED", `Representation is disposed: ${id}`, { id }); }
}

export class InvalidRepresentationGeometryError extends RepresentationError {
  constructor(message, details = {}) {
    super("REPRESENTATION_INVALID_GEOMETRY", message, details);
  }
}

export class NonFiniteRepresentationGeometryError extends RepresentationError {
  constructor(message, details = {}) {
    super("REPRESENTATION_NON_FINITE_GEOMETRY", message, details);
  }
}
