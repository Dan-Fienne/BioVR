import { CommandEnvelope } from "./CommandEnvelope.js";
import { CommandHistoryEntry } from "./CommandHistoryEntry.js";
import { CommandResult } from "./CommandResult.js";
import { CommandExecutionStatus } from "./CommandTypes.js";
import { estimateJsonBytes } from "../shared/ImmutableJson.js";
import {
  ProjectAtomicityError,
  ProjectError,
  ProjectErrorCode,
} from "../domain/ProjectErrors.js";

function errorIssue(error, fallbackCode) {
  return Object.freeze({
    code: String(error?.code ?? fallbackCode),
    message: String(error?.message ?? "Unknown project operation failure").slice(0, 512),
  });
}

/**
 * The single serialized mutation gateway for project commands and project-scoped operations.
 * Validation and history allocation complete before authoritative state is changed.
 */
export class CommandManager {
  #projectId;
  #registry;
  #history;
  #auditTrail;
  #context;
  #statePort;
  #tail = Promise.resolve();
  #pendingOperations = 0;
  #disposed = false;

  constructor({ projectId, registry, history, auditTrail, context, statePort }) {
    this.#projectId = String(projectId);
    this.#registry = registry;
    this.#history = history;
    this.#auditTrail = auditTrail;
    this.#context = Object.freeze({ ...context });
    this.#statePort = statePort;
  }

  get pendingOperations() { return this.#pendingOperations; }
  get canUndo() { return this.#history.canUndo; }
  get canRedo() { return this.#history.canRedo; }

  executeRequest({ commandType, payload, source = "user", expectedRevisions = null }) {
    return this.runExclusive("command.execute", async () => {
      const handler = this.#registry.require(commandType);
      const envelope = new CommandEnvelope({
        commandType,
        projectId: this.#projectId,
        source,
        productIntent: this.#context.intentController.intent,
        targets: handler.targets(payload),
        expectedRevisions: expectedRevisions ?? handler.expectedRevisions(this.#context, payload),
        payload,
      });
      return this.#executeEnvelopeNow(envelope, handler);
    });
  }

  executeEnvelope(envelope) {
    return this.runExclusive("command.execute_envelope", async () => {
      const normalized = envelope instanceof CommandEnvelope ? envelope : new CommandEnvelope(envelope);
      const handler = this.#registry.require(normalized.commandType);
      return this.#executeEnvelopeNow(normalized, handler);
    });
  }

  undo() {
    return this.runExclusive("command.undo", () => this.#replayNow("undo"));
  }

  redo() {
    return this.runExclusive("command.redo", () => this.#replayNow("redo"));
  }

  runExclusive(operationKind, operation) {
    this.#assertActive();
    if (typeof operation !== "function") throw new TypeError("operation must be a function");
    this.#pendingOperations += 1;
    const execute = async () => operation();
    const next = this.#tail.catch(() => undefined).then(execute);
    this.#tail = next.finally(() => { this.#pendingOperations -= 1; });
    return next;
  }

  resetHistory(stateId, { source = "system", reason = "non_historical_project_mutation" } = {}) {
    this.#assertActive();
    this.#history.reset(stateId);
    return this.#auditTrail.append({
      type: "project.history_reset",
      source,
      details: { stateId, reason },
    });
  }

  diagnostics() {
    this.#assertActive();
    return Object.freeze({
      pendingOperations: this.#pendingOperations,
      registeredCommandTypes: this.#registry.listTypes(),
      history: this.#history.snapshot(),
    });
  }

  async dispose() {
    if (this.#disposed) return;
    try { await this.#tail; } catch { /* failure was already returned to the caller */ }
    this.#disposed = true;
  }

  async #executeEnvelopeNow(envelope, handler) {
    this.#assertProject(envelope);
    const before = this.#statePort.snapshot();
    handler.validate(this.#context, envelope).assertValid(envelope.commandType);
    const prepared = await this.#prepare(handler, envelope);

    if (prepared?.noChange) {
      await handler.discard(this.#context, prepared);
      const audit = this.#auditTrail.append({
        type: "project.command_no_change",
        status: "no_change",
        source: envelope.source,
        details: { commandId: envelope.commandId, commandType: envelope.commandType },
      });
      return new CommandResult({
        status: CommandExecutionStatus.NO_CHANGE,
        commandId: envelope.commandId,
        commandType: envelope.commandType,
        changed: false,
        projectRevisionBefore: before.projectRevision,
        projectRevisionAfter: before.projectRevision,
        stateIdBefore: before.currentStateId,
        stateIdAfter: before.currentStateId,
        affectedTargets: envelope.targets,
        auditEventIds: [audit.eventId],
      });
    }

    let change;
    let nextStateId;
    let entry;
    try {
      change = handler.describe(envelope, prepared);
      nextStateId = this.#statePort.createStateId();
      entry = new CommandHistoryEntry({
        envelope,
        beforeStateId: before.currentStateId,
        afterStateId: nextStateId,
        undoPayload: change.undoPayload,
        redoPayload: change.redoPayload,
        affectedTargets: change.affectedTargets,
        revisionsBefore: change.revisionsBefore,
        revisionsAfter: change.revisionsAfter,
        historyArtifacts: change.historyArtifacts ?? {},
      });
      this.#history.assertCanAccept(Math.max(entry.byteLength, estimateJsonBytes(envelope.toJSON())));
    } catch (error) {
      try { await handler.discard(this.#context, prepared); } catch { /* preserve planning failure */ }
      const audit = this.#auditTrail.append({
        type: "project.command_failed",
        status: "planning_failed",
        source: envelope.source,
        details: {
          commandId: envelope.commandId,
          commandType: envelope.commandType,
          issue: errorIssue(error, ProjectErrorCode.COMMAND_INVALID),
        },
      });
      if (error instanceof ProjectError) throw error;
      throw new ProjectError(
        ProjectErrorCode.COMMAND_INVALID,
        `Command commit planning failed: ${envelope.commandType}`,
        { commandId: envelope.commandId, auditEventId: audit.eventId },
        { cause: error },
      );
    }

    let transition = null;
    try {
      handler.apply(this.#context, envelope, prepared);
      transition = this.#statePort.commitState(nextStateId, "command.execute");
      this.#history.push(entry);
    } catch (error) {
      await this.#rollbackFailedCommit(handler, prepared, before, transition, error, envelope);
    }

    const audit = this.#auditTrail.append({
      type: "project.command_committed",
      source: envelope.source,
      details: {
        commandId: envelope.commandId,
        commandType: envelope.commandType,
        historyEntryId: entry.historyEntryId,
        stateIdBefore: transition.stateIdBefore,
        stateIdAfter: transition.stateIdAfter,
        projectRevision: transition.projectRevisionAfter,
        affectedTargets: change.affectedTargets,
      },
    });

    const projection = await this.#project(handler, envelope, prepared, {
      commandId: envelope.commandId,
      commandType: envelope.commandType,
      historyEntryId: entry.historyEntryId,
      source: envelope.source,
    });

    return new CommandResult({
      status: projection.status,
      commandId: envelope.commandId,
      commandType: envelope.commandType,
      historyEntryId: entry.historyEntryId,
      changed: true,
      projectRevisionBefore: transition.projectRevisionBefore,
      projectRevisionAfter: transition.projectRevisionAfter,
      stateIdBefore: transition.stateIdBefore,
      stateIdAfter: transition.stateIdAfter,
      affectedTargets: change.affectedTargets,
      auditEventIds: [audit.eventId, ...projection.auditEventIds],
      issues: projection.issues,
    });
  }

  async #replayNow(direction) {
    const isUndo = direction === "undo";
    const entry = isUndo ? this.#history.peekUndo() : this.#history.peekRedo();
    if (!entry) {
      throw new ProjectError(
        isUndo ? ProjectErrorCode.HISTORY_UNDO_EMPTY : ProjectErrorCode.HISTORY_REDO_EMPTY,
        isUndo ? "There is no command to undo" : "There is no command to redo",
      );
    }
    const before = this.#statePort.snapshot();
    const expectedStateId = isUndo ? entry.afterStateId : entry.beforeStateId;
    if (before.currentStateId !== expectedStateId) {
      throw new ProjectError(
        ProjectErrorCode.HISTORY_STATE_MISMATCH,
        `History ${direction} state does not match the current project state`,
        { expectedStateId, actualStateId: before.currentStateId, historyEntryId: entry.historyEntryId },
      );
    }

    const handler = this.#registry.require(entry.commandType);
    const payload = isUndo ? entry.undoPayload : entry.redoPayload;
    const replayContext = typeof handler.createReplayContext === "function"
      ? handler.createReplayContext(this.#context, entry, direction, payload)
      : null;
    const envelope = new CommandEnvelope({
      commandType: entry.commandType,
      projectId: this.#projectId,
      transactionId: entry.transactionId,
      source: `history.${direction}`,
      productIntent: this.#context.intentController.intent,
      targets: handler.targets(payload),
      expectedRevisions: handler.expectedRevisions(this.#context, payload),
      payload,
    });
    handler.validate(this.#context, envelope).assertValid(envelope.commandType);
    const prepared = await this.#prepare(handler, envelope, replayContext);
    if (prepared?.noChange) {
      await handler.discard(this.#context, prepared);
      throw new ProjectError(
        ProjectErrorCode.HISTORY_STATE_MISMATCH,
        `History ${direction} found no authoritative state change`,
        { historyEntryId: entry.historyEntryId },
      );
    }

    let transition = null;
    try {
      handler.apply(this.#context, envelope, prepared);
      const targetStateId = isUndo ? entry.beforeStateId : entry.afterStateId;
      transition = this.#statePort.restoreState(targetStateId, `command.${direction}`);
      if (isUndo) this.#history.commitUndo(); else this.#history.commitRedo();
    } catch (error) {
      await this.#rollbackFailedCommit(handler, prepared, before, transition, error, envelope);
    }

    const audit = this.#auditTrail.append({
      type: isUndo ? "project.command_undone" : "project.command_redone",
      source: envelope.source,
      details: {
        commandId: entry.commandId,
        replayCommandId: envelope.commandId,
        commandType: entry.commandType,
        historyEntryId: entry.historyEntryId,
        stateIdBefore: transition.stateIdBefore,
        stateIdAfter: transition.stateIdAfter,
        projectRevision: transition.projectRevisionAfter,
      },
    });

    const projection = await this.#project(handler, envelope, prepared, {
      commandId: envelope.commandId,
      commandType: entry.commandType,
      historyEntryId: entry.historyEntryId,
      source: envelope.source,
      direction,
    });
    const nominalStatus = isUndo ? CommandExecutionStatus.UNDONE : CommandExecutionStatus.REDONE;

    return new CommandResult({
      status: projection.degraded ? CommandExecutionStatus.COMMITTED_WITH_PROJECTION_DEGRADED : nominalStatus,
      commandId: envelope.commandId,
      commandType: entry.commandType,
      historyEntryId: entry.historyEntryId,
      changed: true,
      projectRevisionBefore: transition.projectRevisionBefore,
      projectRevisionAfter: transition.projectRevisionAfter,
      stateIdBefore: transition.stateIdBefore,
      stateIdAfter: transition.stateIdAfter,
      affectedTargets: entry.affectedTargets,
      auditEventIds: [audit.eventId, ...projection.auditEventIds],
      issues: projection.issues,
    });
  }

  async #prepare(handler, envelope, replayContext = null) {
    try {
      return await handler.prepare(this.#context, envelope, replayContext);
    } catch (error) {
      const audit = this.#auditTrail.append({
        type: "project.command_failed",
        status: "prepare_failed",
        source: envelope.source,
        details: {
          commandId: envelope.commandId,
          commandType: envelope.commandType,
          issue: errorIssue(error, ProjectErrorCode.COMMAND_PREPARE_FAILED),
        },
      });
      throw new ProjectError(
        ProjectErrorCode.COMMAND_PREPARE_FAILED,
        `Command preparation failed: ${envelope.commandType}`,
        { commandId: envelope.commandId, auditEventId: audit.eventId },
        { cause: error },
      );
    }
  }

  async #rollbackFailedCommit(handler, prepared, before, transition, originalError, envelope) {
    const rollbackFailures = [];
    try { await handler.rollback(this.#context, prepared); } catch (error) { rollbackFailures.push(error); }
    try { await handler.discard(this.#context, prepared); } catch (error) { rollbackFailures.push(error); }
    if (transition) {
      try { this.#statePort.restoreState(before.currentStateId, "command.rollback"); } catch (error) { rollbackFailures.push(error); }
    }
    const audit = this.#auditTrail.append({
      type: "project.command_failed",
      status: rollbackFailures.length ? "atomicity_broken" : "execution_failed",
      source: envelope.source,
      details: {
        commandId: envelope.commandId,
        commandType: envelope.commandType,
        issue: errorIssue(originalError, ProjectErrorCode.COMMAND_EXECUTION_FAILED),
        rollbackFailureCount: rollbackFailures.length,
      },
    });
    if (rollbackFailures.length) {
      throw new ProjectAtomicityError("command.commit", rollbackFailures, { cause: originalError });
    }
    if (originalError instanceof ProjectError) throw originalError;
    throw new ProjectError(
      ProjectErrorCode.COMMAND_EXECUTION_FAILED,
      `Command execution failed: ${envelope.commandType}`,
      { commandId: envelope.commandId, auditEventId: audit.eventId },
      { cause: originalError },
    );
  }

  async #project(handler, envelope, prepared, details) {
    try {
      await handler.project(this.#context, envelope, prepared);
      return Object.freeze({
        status: CommandExecutionStatus.COMMITTED,
        degraded: false,
        auditEventIds: Object.freeze([]),
        issues: Object.freeze([]),
      });
    } catch (error) {
      const issue = errorIssue(error, ProjectErrorCode.PROJECTION_FAILED);
      try { await handler.discard(this.#context, prepared); } catch { /* keep the original projection issue */ }
      const audit = this.#auditTrail.append({
        type: "project.projection_failed",
        status: "degraded",
        source: details.source,
        details: { ...details, issue },
      });
      return Object.freeze({
        status: CommandExecutionStatus.COMMITTED_WITH_PROJECTION_DEGRADED,
        degraded: true,
        auditEventIds: Object.freeze([audit.eventId]),
        issues: Object.freeze([issue]),
      });
    }
  }

  #assertProject(envelope) {
    if (envelope.projectId !== this.#projectId) {
      throw new ProjectError(
        ProjectErrorCode.COMMAND_INVALID,
        "Command project identity does not match the active ProjectSession",
        { commandProjectId: envelope.projectId, activeProjectId: this.#projectId },
      );
    }
  }

  #assertActive() {
    if (this.#disposed) throw new ProjectError(ProjectErrorCode.DISPOSED, "CommandManager is disposed");
  }
}
