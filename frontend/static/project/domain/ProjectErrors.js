import { immutableJson } from "../shared/ImmutableJson.js";

export const ProjectErrorCode = Object.freeze({
  INVALID_IDENTITY: "PROJECT_INVALID_IDENTITY",
  INVALID_LIFECYCLE: "PROJECT_INVALID_LIFECYCLE",
  DISPOSED: "PROJECT_DISPOSED",
  OPERATION_FAILED: "PROJECT_OPERATION_FAILED",
  ATOMICITY_BROKEN: "PROJECT_ATOMICITY_BROKEN",
  PROJECTION_UNAVAILABLE: "PROJECT_PROJECTION_UNAVAILABLE",
  PROJECTION_FAILED: "PROJECT_PROJECTION_FAILED",
  COMMAND_UNKNOWN_TYPE: "COMMAND_UNKNOWN_TYPE",
  COMMAND_SCHEMA_UNSUPPORTED: "COMMAND_SCHEMA_UNSUPPORTED",
  COMMAND_INVALID: "COMMAND_INVALID",
  COMMAND_REVISION_CONFLICT: "COMMAND_REVISION_CONFLICT",
  COMMAND_PREPARE_FAILED: "COMMAND_PREPARE_FAILED",
  COMMAND_EXECUTION_FAILED: "COMMAND_EXECUTION_FAILED",
  COMMAND_NO_CHANGE: "COMMAND_NO_CHANGE",
  HISTORY_UNDO_EMPTY: "HISTORY_UNDO_EMPTY",
  HISTORY_REDO_EMPTY: "HISTORY_REDO_EMPTY",
  HISTORY_STATE_MISMATCH: "HISTORY_STATE_MISMATCH",
  HISTORY_BUDGET_EXCEEDED: "HISTORY_BUDGET_EXCEEDED",
  TRANSIENT_OPERATION_ACTIVE: "PROJECT_TRANSIENT_OPERATION_ACTIVE",
  TRANSIENT_OPERATION_UNAVAILABLE: "PROJECT_TRANSIENT_OPERATION_UNAVAILABLE",
  TRANSIENT_OPERATION_TOKEN_MISMATCH: "PROJECT_TRANSIENT_OPERATION_TOKEN_MISMATCH",
  MANIPULATION_ALREADY_ACTIVE: "MANIPULATION_ALREADY_ACTIVE",
  MANIPULATION_NOT_ACTIVE: "MANIPULATION_NOT_ACTIVE",
  MANIPULATION_TARGET_UNAVAILABLE: "MANIPULATION_TARGET_UNAVAILABLE",
  MANIPULATION_TARGET_UNSUPPORTED: "MANIPULATION_TARGET_UNSUPPORTED",
  MANIPULATION_TARGET_LOCKED: "MANIPULATION_TARGET_LOCKED",
  MANIPULATION_INTENT_REQUIRED: "MANIPULATION_INTENT_REQUIRED",
  MANIPULATION_INTENT_UNSUPPORTED: "MANIPULATION_INTENT_UNSUPPORTED",
  MANIPULATION_STALE: "MANIPULATION_STALE",
});

export class ProjectError extends Error {
  constructor(code, message, details = {}, options = {}) {
    super(String(message || code), options);
    this.name = this.constructor.name;
    this.code = String(code);
    this.details = immutableJson(details, "error details");
  }
}

export class ProjectLifecycleError extends ProjectError {
  constructor(state, operation) {
    super(
      ProjectErrorCode.INVALID_LIFECYCLE,
      `Project operation ${operation} is unavailable while lifecycle state is ${state}`,
      { state, operation },
    );
  }
}

export class CommandContractError extends ProjectError {}
export class CommandRevisionConflictError extends CommandContractError {
  constructor(resourceId, expectedRevision, actualRevision) {
    super(
      ProjectErrorCode.COMMAND_REVISION_CONFLICT,
      `Revision conflict for ${resourceId}: expected ${expectedRevision}, received ${actualRevision}`,
      { resourceId, expectedRevision, actualRevision },
    );
  }
}

export class ProjectAtomicityError extends ProjectError {
  constructor(operation, rollbackFailures, options = {}) {
    super(
      ProjectErrorCode.ATOMICITY_BROKEN,
      `Project operation ${operation} failed and rollback was incomplete`,
      { operation, rollbackFailures: rollbackFailures.map((error) => error?.code ?? error?.name ?? "Error") },
      options,
    );
  }
}
