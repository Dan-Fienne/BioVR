import { MolecularCoordinateTargetResolver } from "../../domain/molecular/MolecularCoordinateTargetResolver.js";
import { MolecularManipulationCapability } from "../../domain/molecular/MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "../../domain/molecular/MolecularTargetDescriptor.js";
import { ProjectCommandType } from "../../project/command/CommandTypes.js";
import { ProjectError, ProjectErrorCode } from "../../project/domain/ProjectErrors.js";
import { MolecularManipulationSession } from "./MolecularManipulationSession.js";
import { MolecularManipulationOperationKind } from "./policies/MolecularManipulationPolicyType.js";
import { MolecularManipulationPolicyRegistry } from "./policies/MolecularManipulationPolicyRegistry.js";

/** Platform-neutral owner of molecular target manipulation sessions. */
export class SpatialManipulationManager {
  #workspace;
  #projectSession;
  #projection;
  #targetResolver;
  #policyRegistry;
  #logger;
  #active = null;
  #activeResolvedTarget = null;
  #disposed = false;

  constructor({ workspace, projectSession, projection, targetResolver = null, policyRegistry = null, logger = null }) {
    if (!workspace || !projectSession || !projection) throw new TypeError("SpatialManipulationManager requires workspace, ProjectSession, and projection");
    this.#workspace = workspace;
    this.#projectSession = projectSession;
    this.#projection = projection;
    this.#targetResolver = targetResolver ?? new MolecularCoordinateTargetResolver({ workspace });
    this.#policyRegistry = policyRegistry ?? new MolecularManipulationPolicyRegistry({ workspace });
    this.#logger = logger;
  }

  get active() { return this.#active != null; }
  get activeSession() { return this.#active?.snapshot() ?? null; }

  begin({ target, inputPose, source = "spatial.direct_grab", intent = null }) {
    this.#assertActive();
    if (this.#active) throw new ProjectError(ProjectErrorCode.MANIPULATION_ALREADY_ACTIVE, "A molecular manipulation is already active", { activeSessionId: this.#active.sessionId });
    const descriptor = MolecularTargetDescriptor.from(target);
    const resolved = this.#resolveAvailableTarget(descriptor);
    const selection = this.#policyRegistry.select({ descriptor, intent });
    if (!selection) {
      throw new ProjectError(ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED, `No manipulation policy is registered for target kind: ${descriptor.kind}`, { target: descriptor.toJSON(), intent });
    }
    const { policy, intent: resolvedIntent, policyContext } = selection;
    const operation = this.#projectSession.beginTransientOperation({
      kind: "molecular_target_manipulation",
      source,
      targets: [
        { kind: "structure_instance", id: descriptor.instanceId },
        { kind: "structure_model", id: descriptor.modelId },
        { kind: "molecular_target", id: descriptor.identityKey },
      ],
    });

    try {
      const policyState = policy.begin({
        descriptor,
        resolvedTarget: resolved,
        inputPose,
        intent: resolvedIntent,
        policyContext,
      });
      this.#active = new MolecularManipulationSession({
        target: descriptor,
        inputPose,
        instanceRevision: resolved.instanceRevision,
        coordinateRevision: resolved.coordinateRevision,
        topologyRevision: resolved.topologyRevision,
        source,
        transientOperationToken: operation.token,
        policy,
        policyState,
        intent: resolvedIntent,
      });
      this.#activeResolvedTarget = resolved;
      this.#beginPreview(this.#active.preview());
      this.#logger?.info?.("manipulation.started", "Molecular target manipulation started", {
        ...this.#active.snapshot(),
        atomCount: resolved.atomCount,
        boundaryBondCount: resolved.boundaryBondIds.length,
      });
      return this.#active.snapshot();
    } catch (error) {
      this.#cleanupStartFailure(operation, descriptor, source, error);
      throw error;
    }
  }

  updateFromInputPose(sessionId, inputPose) {
    const session = this.#requireSession(sessionId);
    const snapshot = session.updateInputPose(inputPose);
    this.#updatePreview(session.preview());
    return snapshot;
  }

  updateTransform(sessionId, transform) {
    const session = this.#requireSession(sessionId);
    const snapshot = session.updateTransform(transform);
    this.#updatePreview(session.preview());
    return snapshot;
  }

  async release(sessionId) {
    const session = this.#requireSession(sessionId);
    session.beginCommit();
    let outcome = "committed";
    try {
      const result = await this.#projectSession.executeCommand(
        ProjectCommandType.APPLY_MOLECULAR_TARGET_MANIPULATION,
        session.commandPayload(),
        {
          source: session.source,
          transientOperationToken: session.transientOperationToken,
          expectedRevisions: {
            instanceRevision: session.instanceRevision,
            coordinateRevision: session.coordinateRevision,
            topologyRevision: session.topologyRevision,
          },
        },
      );
      session.markCommitted();
      outcome = result.changed ? "committed" : "no_change";
      this.#logger?.info?.("manipulation.committed", "Molecular target manipulation committed", { ...session.snapshot(), commandId: result.commandId, status: result.status });
      return result;
    } catch (error) {
      const stale = error?.code === ProjectErrorCode.COMMAND_REVISION_CONFLICT;
      outcome = stale ? "stale" : "failed";
      session.cancel();
      this.#logger?.error?.("manipulation.commit_failed", "Molecular target manipulation failed", { session: session.snapshot(), error });
      if (stale) {
        throw new ProjectError(ProjectErrorCode.MANIPULATION_STALE, "The molecular target changed while it was being manipulated", { target: session.target.toJSON(), sessionId: session.sessionId }, { cause: error });
      }
      throw error;
    } finally {
      this.#finishSession(session, outcome);
    }
  }

  cancel(sessionId, { reason = "user_cancelled" } = {}) {
    const session = this.#requireSession(sessionId);
    session.cancel();
    const snapshot = session.snapshot();
    this.#finishSession(session, reason);
    this.#logger?.info?.("manipulation.cancelled", "Molecular target manipulation cancelled", { ...snapshot, reason });
    return true;
  }

  diagnostics() { return Object.freeze({ active: this.active, session: this.activeSession, resolvedTarget: this.#activeResolvedTarget?.toJSON() ?? null }); }
  dispose() { if (this.#disposed) return; if (this.#active) this.cancel(this.#active.sessionId, { reason: "manager_disposed" }); this.#disposed = true; }

  #beginPreview(preview) {
    if (preview.kind === MolecularManipulationOperationKind.RIGID_TRANSFORM) {
      return this.#projection.beginTargetRigidPreview(preview.target, this.#active.previewId);
    }
    return this.#projection.beginTargetCoordinatePreview?.(preview.target, this.#active.previewId, preview) ?? true;
  }

  #updatePreview(preview) {
    if (preview.kind === MolecularManipulationOperationKind.RIGID_TRANSFORM) {
      return this.#projection.updateTargetRigidPreview(preview.target, this.#active.previewId, preview.transform);
    }
    return this.#projection.updateTargetCoordinatePreview?.(preview.target, this.#active.previewId, preview) ?? true;
  }

  #clearPreview(session) {
    const preview = session.preview();
    if (preview.kind === MolecularManipulationOperationKind.RIGID_TRANSFORM) {
      return this.#projection.clearTargetRigidPreview(preview.target, session.previewId);
    }
    return this.#projection.clearTargetCoordinatePreview?.(preview.target, session.previewId) ?? true;
  }

  #resolveAvailableTarget(descriptor) {
    const capability = MolecularManipulationCapability[descriptor.kind];
    if (!capability?.enabled) throw new ProjectError(ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED, `Molecular target kind is not enabled for manipulation: ${descriptor.kind}`, { target: descriptor.toJSON(), capability: capability ?? null });
    const instance = this.#workspace.getInstance(descriptor.instanceId);
    if (!instance || !instance.visible || !instance.selectable || instance.modelId !== descriptor.modelId) throw new ProjectError(ProjectErrorCode.MANIPULATION_TARGET_UNAVAILABLE, "The selected molecular target is unavailable for manipulation", { target: descriptor.toJSON() });
    const lockedProjection = this.#workspace.listInstances().find((candidate) => candidate.modelId === descriptor.modelId && candidate.locked);
    if (instance.locked || lockedProjection) throw new ProjectError(ProjectErrorCode.MANIPULATION_TARGET_LOCKED, "The selected molecular target is locked", { target: descriptor.toJSON(), lockedInstanceId: lockedProjection?.instanceId ?? instance.instanceId });
    try { return this.#targetResolver.resolve(descriptor, { requireManipulationEnabled: true }); }
    catch (error) { throw new ProjectError(ProjectErrorCode.MANIPULATION_TARGET_UNAVAILABLE, "The selected molecular target could not be resolved", { target: descriptor.toJSON(), reason: String(error?.message ?? error).slice(0, 256) }, { cause: error }); }
  }

  #cleanupStartFailure(operation, descriptor, source, error) {
    if (this.#active) { try { this.#clearPreview(this.#active); } catch { /* preserve */ } this.#active.dispose(); }
    try { this.#projectSession.endTransientOperation(operation.token, { source, outcome: "start_failed" }); }
    catch (cleanupError) { this.#logger?.error?.("manipulation.start_cleanup_failed", "Manipulation start cleanup failed", { target: descriptor.toJSON(), error: cleanupError }); }
    this.#active = null; this.#activeResolvedTarget = null;
  }

  #finishSession(session, outcome) {
    try { this.#clearPreview(session); }
    catch (error) { this.#logger?.error?.("manipulation.preview_cleanup_failed", "Molecular target preview cleanup failed", { sessionId: session.sessionId, target: session.target.toJSON(), error }); }
    try { this.#projectSession.endTransientOperation(session.transientOperationToken, { source: session.source, outcome }); }
    catch (error) { this.#logger?.error?.("manipulation.gate_cleanup_failed", "Project transient-operation cleanup failed", { sessionId: session.sessionId, target: session.target.toJSON(), outcome, error }); }
    finally { session.dispose(); this.#active = null; this.#activeResolvedTarget = null; }
  }

  #requireSession(sessionId) {
    this.#assertActive();
    if (!this.#active || this.#active.sessionId !== String(sessionId)) throw new ProjectError(ProjectErrorCode.MANIPULATION_NOT_ACTIVE, "The requested molecular manipulation is not active", { sessionId: String(sessionId) });
    return this.#active;
  }

  #assertActive() { if (this.#disposed) throw new ProjectError(ProjectErrorCode.DISPOSED, "SpatialManipulationManager is disposed"); }
}
