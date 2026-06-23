import { ProjectError, ProjectErrorCode } from "../domain/ProjectErrors.js";
import { createOpaqueId, immutableJson, normalizeNonEmptyString } from "../shared/ImmutableJson.js";

/** One explicit transient interaction may reserve the project mutation boundary at a time. */
export class ProjectTransientOperationGate {
  #active = null;
  #disposed = false;

  get active() { return this.#active != null; }

  begin({ kind, source = "interaction", targets = [] }) {
    this.#assertActive();
    if (this.#active) {
      throw new ProjectError(
        ProjectErrorCode.TRANSIENT_OPERATION_ACTIVE,
        `Transient project operation is already active: ${this.#active.kind}`,
        { activeKind: this.#active.kind, requestedKind: String(kind) },
      );
    }
    const operation = Object.freeze({
      token: createOpaqueId("transient-operation"),
      kind: normalizeNonEmptyString(kind, "transient operation kind", { maxLength: 96 }),
      source: normalizeNonEmptyString(source, "transient operation source", { maxLength: 96 }),
      targets: immutableJson(targets, "transient operation targets"),
      startedAt: new Date().toISOString(),
    });
    this.#active = operation;
    return operation;
  }

  assertAllowed(token, operation) {
    this.#assertActive();
    if (!this.#active) return;
    if (token && String(token) === this.#active.token) return;
    throw new ProjectError(
      ProjectErrorCode.TRANSIENT_OPERATION_ACTIVE,
      `Project operation ${operation} is unavailable while ${this.#active.kind} is active`,
      { operation, active: this.snapshot() },
    );
  }

  end(token) {
    this.#assertActive();
    if (!this.#active) return false;
    if (String(token ?? "") !== this.#active.token) {
      throw new ProjectError(
        ProjectErrorCode.TRANSIENT_OPERATION_TOKEN_MISMATCH,
        "Transient operation token does not match the active operation",
        { activeKind: this.#active.kind },
      );
    }
    this.#active = null;
    return true;
  }

  snapshot() {
    return this.#active
      ? Object.freeze({
        kind: this.#active.kind,
        source: this.#active.source,
        targets: this.#active.targets,
        startedAt: this.#active.startedAt,
      })
      : Object.freeze({ kind: null, source: null, targets: Object.freeze([]), startedAt: null });
  }

  dispose() {
    this.#active = null;
    this.#disposed = true;
  }

  #assertActive() {
    if (this.#disposed) throw new ProjectError(ProjectErrorCode.DISPOSED, "Transient operation gate is disposed");
  }
}
