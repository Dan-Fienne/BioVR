import { normalizeProductIntent } from "../../app/ProductIntent.js";
import { RepresentationPolicy } from "../../representation/RepresentationPolicy.js";
import { ProjectAuditTrail } from "../audit/ProjectAuditTrail.js";
import { CommandHistory } from "../command/CommandHistory.js";
import { CommandManager } from "../command/CommandManager.js";
import { createProjectCommandRegistry } from "../command/createProjectCommandRegistry.js";
import { ProjectIdentity } from "../domain/ProjectIdentity.js";
import { ProjectLifecycle, ProjectLifecycleState } from "../domain/ProjectLifecycle.js";
import { ProjectAtomicityError, ProjectError, ProjectErrorCode } from "../domain/ProjectErrors.js";
import { createOpaqueId } from "../shared/ImmutableJson.js";
import { ProjectWorkspaceOperations } from "./ProjectWorkspaceOperations.js";
import { ProjectTransientOperationGate } from "./ProjectTransientOperationGate.js";

export class ProjectSession {
  #identity;
  #lifecycle = new ProjectLifecycle();
  #workspace;
  #intentController;
  #representationState;
  #projection;
  #auditTrail;
  #history;
  #commandManager;
  #workspaceOperations;
  #transientGate = new ProjectTransientOperationGate();
  #listeners = new Set();
  #projectRevision = 0;
  #currentStateId;
  #savedStateId;
  #disposed = false;

  constructor({
    identity = new ProjectIdentity({ title: "ProVR Molecular Project" }),
    workspace,
    intentController,
    representationState,
    projection,
    representationPolicy = new RepresentationPolicy(),
    historyOptions = {},
    auditCapacity = 500,
  }) {
    if (!(identity instanceof ProjectIdentity)) throw new TypeError("ProjectSession requires ProjectIdentity");
    if (!workspace || !intentController || !representationState || !projection) {
      throw new TypeError("ProjectSession requires workspace, intent, representation state, and projection owners");
    }
    this.#identity = identity;
    this.#workspace = workspace;
    this.#intentController = intentController;
    this.#representationState = representationState;
    this.#projection = projection;
    this.#currentStateId = this.#createStateId();
    this.#savedStateId = this.#currentStateId;
    this.#auditTrail = new ProjectAuditTrail({ projectId: identity.projectId, capacity: auditCapacity });
    this.#history = new CommandHistory({ initialStateId: this.#currentStateId, ...historyOptions });
    const context = Object.freeze({
      workspace,
      intentController,
      representationState,
      projection,
    });
    const statePort = Object.freeze({
      snapshot: () => this.#stateSnapshot(),
      createStateId: () => this.#createStateId(),
      commitState: (stateId, kind) => this.#transitionState(stateId, kind),
      restoreState: (stateId, kind) => this.#transitionState(stateId, kind),
    });
    this.#commandManager = new CommandManager({
      projectId: identity.projectId,
      registry: createProjectCommandRegistry(),
      history: this.#history,
      auditTrail: this.#auditTrail,
      context,
      statePort,
    });
    this.#workspaceOperations = new ProjectWorkspaceOperations({
      workspace,
      representationState,
      projection,
      representationPolicy,
      intentController,
    });
  }

  get projectId() { return this.#identity.projectId; }
  get lifecycleState() { return this.#lifecycle.state; }
  get projectRevision() { return this.#projectRevision; }
  get currentStateId() { return this.#currentStateId; }
  get savedStateId() { return this.#savedStateId; }
  get dirty() { return this.#currentStateId !== this.#savedStateId; }
  get canUndo() { return this.#commandManager.canUndo; }
  get canRedo() { return this.#commandManager.canRedo; }

  start() {
    if (this.#lifecycle.state === ProjectLifecycleState.ACTIVE) return this.snapshot();
    this.#lifecycle.transition(ProjectLifecycleState.STARTING);
    this.#lifecycle.transition(ProjectLifecycleState.ACTIVE);
    const audit = this.#auditTrail.append({
      type: "project.session_started",
      source: "application",
      details: { identity: this.#identity.toJSON(), stateId: this.#currentStateId },
    });
    this.#notify("project.session_started", { auditEventId: audit.eventId });
    return this.snapshot();
  }

  async executeCommand(
    commandType,
    payload,
    { source = "user", expectedRevisions = null, transientOperationToken = null } = {},
  ) {
    this.#assertActive("execute command");
    this.#transientGate.assertAllowed(transientOperationToken, `execute:${commandType}`);
    try {
      const result = await this.#commandManager.executeRequest({ commandType, payload, source, expectedRevisions });
      this.#notify("project.command_completed", { result });
      return result;
    } catch (error) {
      this.#handleAtomicityFailure(error);
      throw error;
    }
  }

  async executeEnvelope(envelope, { transientOperationToken = null } = {}) {
    this.#assertActive("execute command envelope");
    this.#transientGate.assertAllowed(transientOperationToken, "execute_envelope");
    try {
      const result = await this.#commandManager.executeEnvelope(envelope);
      this.#notify("project.command_completed", { result });
      return result;
    } catch (error) {
      this.#handleAtomicityFailure(error);
      throw error;
    }
  }

  async undo() {
    this.#assertActive("undo");
    this.#transientGate.assertAllowed(null, "undo");
    try {
      const result = await this.#commandManager.undo();
      this.#notify("project.history_changed", { direction: "undo", result });
      return result;
    } catch (error) {
      this.#handleAtomicityFailure(error);
      throw error;
    }
  }

  async redo() {
    this.#assertActive("redo");
    this.#transientGate.assertAllowed(null, "redo");
    try {
      const result = await this.#commandManager.redo();
      this.#notify("project.history_changed", { direction: "redo", result });
      return result;
    } catch (error) {
      this.#handleAtomicityFailure(error);
      throw error;
    }
  }

  async importStructure(importResult, { setActive = true, source = "structure-import" } = {}) {
    this.#assertActive("import structure");
    this.#transientGate.assertAllowed(null, "import_structure");
    try {
      const result = await this.#commandManager.runExclusive("workspace.import", async () => {
        const committed = await this.#workspaceOperations.importStructure(importResult, { setActive });
        const transition = this.#commitNonHistoricalMutation("workspace.import");
        const historyAudit = this.#commandManager.resetHistory(transition.stateIdAfter, {
          source,
          reason: "structure_import",
        });
        const audit = this.#auditTrail.append({
          type: "project.structure_imported",
          source,
          details: {
            documentId: committed.commit.document.documentId,
            instanceIds: committed.instanceIds,
            stateIdBefore: transition.stateIdBefore,
            stateIdAfter: transition.stateIdAfter,
            projectRevision: transition.projectRevisionAfter,
            historyResetEventId: historyAudit.eventId,
          },
        });
        return Object.freeze({ ...committed, transition, auditEventId: audit.eventId });
      });
      this.#notify("project.workspace_changed", { operation: "import", result });
      return result;
    } catch (error) {
      this.#handleAtomicityFailure(error);
      throw error;
    }
  }

  async removeDocument(documentId, { source = "structure-remove" } = {}) {
    this.#assertActive("remove structure document");
    this.#transientGate.assertAllowed(null, "remove_document");
    try {
      const result = await this.#commandManager.runExclusive("workspace.remove", async () => {
        const removed = await this.#workspaceOperations.removeDocument(documentId);
        const transition = this.#commitNonHistoricalMutation("workspace.remove");
        const historyAudit = this.#commandManager.resetHistory(transition.stateIdAfter, {
          source,
          reason: "structure_removal",
        });
        const audit = this.#auditTrail.append({
          type: "project.structure_removed",
          source,
          details: {
            documentId: removed.documentId,
            instanceIds: removed.instanceIds,
            stateIdBefore: transition.stateIdBefore,
            stateIdAfter: transition.stateIdAfter,
            projectRevision: transition.projectRevisionAfter,
            historyResetEventId: historyAudit.eventId,
          },
        });
        return Object.freeze({ ...removed, transition, auditEventId: audit.eventId });
      });
      this.#notify("project.workspace_changed", { operation: "remove", result });
      return result;
    } catch (error) {
      this.#handleAtomicityFailure(error);
      throw error;
    }
  }

  async setActiveInstance(instanceId, { source = "workspace-focus" } = {}) {
    this.#assertActive("set active instance");
    this.#transientGate.assertAllowed(null, "set_active_instance");
    const result = await this.#commandManager.runExclusive("workspace.focus", async () => {
      const before = this.#workspace.activeInstanceId;
      const active = this.#workspace.setActiveInstance(instanceId);
      if (before === active.instanceId) return Object.freeze({ changed: false, activeInstanceId: active.instanceId });
      const audit = this.#auditTrail.append({
        type: "project.focus_changed",
        source,
        details: { previousInstanceId: before, activeInstanceId: active.instanceId, focusRevision: this.#workspace.focusRevision },
      });
      return Object.freeze({ changed: true, activeInstanceId: active.instanceId, auditEventId: audit.eventId });
    });
    if (result.changed) this.#notify("project.focus_changed", result);
    return result;
  }

  async setProductIntent(nextIntent, { source = "primary-navigation" } = {}) {
    this.#assertActive("set product intent");
    this.#transientGate.assertAllowed(null, "set_product_intent");
    const normalized = normalizeProductIntent(nextIntent);
    const result = await this.#commandManager.runExclusive("product.intent", async () => {
      const previousIntent = this.#intentController.intent;
      if (previousIntent === normalized) return Object.freeze({ changed: false, intent: normalized, issues: Object.freeze([]) });
      const prepared = [];
      try {
        for (const spec of this.#representationState.list()) {
          if (!this.#projection.hasInstance(spec.instanceId)) continue;
          prepared.push(await this.#projection.prepareReplacement(spec.instanceId, spec, { intent: normalized }));
        }
      } catch (error) {
        for (const replacement of prepared.reverse()) {
          try { await this.#projection.discardPreparedReplacement(replacement); } catch { /* preserve preparation error */ }
        }
        throw error;
      }
      this.#intentController.setIntent(normalized, { source });
      const issues = [];
      for (const replacement of prepared) {
        try {
          await this.#projection.activatePreparedReplacement(replacement);
        } catch (error) {
          issues.push(Object.freeze({ code: error?.code ?? "PROJECT_PROJECTION_FAILED", message: String(error?.message ?? error).slice(0, 512) }));
          try { await this.#projection.discardPreparedReplacement(replacement); } catch { /* diagnostics preserve failure */ }
        }
      }
      const audit = this.#auditTrail.append({
        type: "project.intent_changed",
        status: issues.length ? "degraded" : "committed",
        source,
        details: { previousIntent, intent: normalized, intentRevision: this.#intentController.revision, issues },
      });
      return Object.freeze({ changed: true, previousIntent, intent: normalized, issues: Object.freeze(issues), auditEventId: audit.eventId });
    });
    if (result.changed) this.#notify("project.intent_changed", result);
    return result;
  }

  async markSaved({ source = "user" } = {}) {
    this.#assertActive("mark project saved");
    this.#transientGate.assertAllowed(null, "mark_saved");
    const auditEventId = await this.#commandManager.runExclusive("project.mark_saved", async () => {
      const previousSavedStateId = this.#savedStateId;
      this.#savedStateId = this.#currentStateId;
      const audit = this.#auditTrail.append({
        type: "project.saved_state_marked",
        source,
        details: { previousSavedStateId, savedStateId: this.#savedStateId, projectRevision: this.#projectRevision },
      });
      return audit.eventId;
    });
    this.#notify("project.saved_state_changed", { auditEventId });
    return this.snapshot();
  }


  beginTransientOperation({ kind, source = "interaction", targets = [] }) {
    this.#assertActive("begin transient operation");
    if (this.#commandManager.pendingOperations > 0) {
      throw new ProjectError(
        ProjectErrorCode.TRANSIENT_OPERATION_UNAVAILABLE,
        "A transient operation cannot begin while a project operation is pending",
        { kind, pendingOperations: this.#commandManager.pendingOperations },
      );
    }
    const operation = this.#transientGate.begin({ kind, source, targets });
    const audit = this.#auditTrail.append({
      type: "project.transient_operation_started",
      source,
      details: { kind: operation.kind, targets: operation.targets },
    });
    this.#notify("project.transient_operation_started", { operation: this.#transientGate.snapshot(), auditEventId: audit.eventId });
    return operation;
  }

  endTransientOperation(token, { source = "interaction", outcome = "completed" } = {}) {
    this.#assertActive("end transient operation");
    const active = this.#transientGate.snapshot();
    const ended = this.#transientGate.end(token);
    if (!ended) return false;
    const audit = this.#auditTrail.append({
      type: "project.transient_operation_ended",
      status: outcome,
      source,
      details: { kind: active.kind, targets: active.targets, outcome },
    });
    this.#notify("project.transient_operation_ended", { operation: active, outcome, auditEventId: audit.eventId });
    return true;
  }

  subscribe(listener) {
    this.#assertNotDisposed();
    if (typeof listener !== "function") throw new TypeError("ProjectSession listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  snapshot() {
    this.#assertNotDisposed();
    return Object.freeze({
      identity: this.#identity.toJSON(),
      lifecycle: this.#lifecycle.snapshot(),
      projectRevision: this.#projectRevision,
      currentStateId: this.#currentStateId,
      savedStateId: this.#savedStateId,
      dirty: this.dirty,
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      productIntent: this.#intentController.intent,
      command: this.#commandManager.diagnostics(),
      representationState: this.#representationState.snapshot(),
      audit: this.#auditTrail.diagnostics(),
      transientOperation: this.#transientGate.snapshot(),
    });
  }

  diagnostics() { return this.snapshot(); }

  async dispose() {
    if (this.#disposed) return;
    if (this.#lifecycle.state !== ProjectLifecycleState.DISPOSED) {
      if ([ProjectLifecycleState.ACTIVE, ProjectLifecycleState.STARTING].includes(this.#lifecycle.state)) {
        this.#lifecycle.transition(ProjectLifecycleState.CLOSING);
      }
      await this.#commandManager.dispose();
      this.#transientGate.dispose();
      this.#auditTrail.append({
        type: "project.session_disposed",
        source: "application",
        details: { projectRevision: this.#projectRevision, stateId: this.#currentStateId },
      });
      if (this.#lifecycle.state === ProjectLifecycleState.FAILED) this.#lifecycle.transition(ProjectLifecycleState.DISPOSED);
      else if (this.#lifecycle.state === ProjectLifecycleState.CLOSING) this.#lifecycle.transition(ProjectLifecycleState.DISPOSED);
    }
    this.#listeners.clear();
    this.#auditTrail.dispose();
    this.#disposed = true;
  }

  #stateSnapshot() {
    return Object.freeze({
      projectRevision: this.#projectRevision,
      currentStateId: this.#currentStateId,
      savedStateId: this.#savedStateId,
      dirty: this.dirty,
    });
  }

  #createStateId() { return createOpaqueId(`state-${this.#identity.projectId}`); }

  #transitionState(nextStateId, kind) {
    const beforeStateId = this.#currentStateId;
    const projectRevisionBefore = this.#projectRevision;
    this.#currentStateId = String(nextStateId);
    this.#projectRevision += 1;
    return Object.freeze({
      kind,
      stateIdBefore: beforeStateId,
      stateIdAfter: this.#currentStateId,
      projectRevisionBefore,
      projectRevisionAfter: this.#projectRevision,
      dirty: this.dirty,
    });
  }

  #commitNonHistoricalMutation(kind) {
    return this.#transitionState(this.#createStateId(), kind);
  }

  #notify(type, details = {}) {
    const event = Object.freeze({ type, details, snapshot: this.snapshot() });
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* observers cannot break ProjectSession */ }
    }
  }

  #handleAtomicityFailure(error) {
    if (!(error instanceof ProjectAtomicityError)) return;
    if (this.#lifecycle.state === ProjectLifecycleState.ACTIVE) {
      this.#lifecycle.transition(ProjectLifecycleState.FAILED);
      this.#auditTrail.append({
        type: "project.atomicity_broken",
        status: "failed",
        source: "system",
        details: { code: error.code, message: error.message },
      });
      this.#notify("project.failed", { code: error.code });
    }
  }

  #assertActive(operation) { this.#lifecycle.assertActive(operation); }
  #assertNotDisposed() { if (this.#disposed) throw new Error("ProjectSession is disposed"); }
}
