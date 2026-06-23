import { SecondaryStructureType } from "../../domain/molecular/MolecularConstants.js";
import { MolecularCoordinateTargetKind } from "../../domain/molecular/MolecularCoordinateTargetKind.js";
import { MolecularManipulationIntent } from "../manipulation/MolecularManipulationIntent.js";
import { MolecularManipulationTargetFactory } from "../manipulation/MolecularManipulationTargetFactory.js";
import { SelectionScopeKind } from "../InteractionConstants.js";

const MANIPULABLE_SCOPES = new Set([
  SelectionScopeKind.CHAIN,
  SelectionScopeKind.RESIDUE,
]);

function safeErrorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  return "The selected molecular scope cannot be manipulated.";
}

function scopeToCoordinateKind(scope) {
  if (scope === SelectionScopeKind.CHAIN) return MolecularCoordinateTargetKind.CHAIN;
  if (scope === SelectionScopeKind.RESIDUE) return MolecularCoordinateTargetKind.RESIDUE;
  if (scope === SelectionScopeKind.PROTEIN) return MolecularCoordinateTargetKind.STRUCTURE;
  return null;
}

function formatScopeLabel(descriptor) {
  if (!descriptor) return "selected scope";
  if (descriptor.kind === SelectionScopeKind.CHAIN) return `Chain ${descriptor.label ?? descriptor.chainId ?? ""}`.trim();
  if (descriptor.kind === SelectionScopeKind.RESIDUE) return descriptor.label ?? "Residue";
  if (descriptor.kind === SelectionScopeKind.PROTEIN) return descriptor.label ?? "Protein";
  return descriptor.label ?? descriptor.kind;
}

/**
 * Adapts XR Grip input into the existing SpatialManipulationManager transaction path.
 * It owns no molecular coordinates and no selection state; SelectionManager remains the
 * sole scope owner, and MolecularWorkspaceController remains the only mutation entry.
 */
export class XrMolecularManipulationController {
  #workspace;
  #workspaceController;
  #selectionManager;
  #targetFactory;
  #logger;
  #announce;
  #activeByController = new Map();

  constructor({
    workspace,
    workspaceController,
    selectionManager,
    targetFactory = new MolecularManipulationTargetFactory(),
    logger = null,
    announce = () => {},
  }) {
    if (!workspace || !workspaceController || !selectionManager) {
      throw new TypeError("XrMolecularManipulationController requires workspace, controller, and SelectionManager");
    }
    if (typeof announce !== "function") throw new TypeError("announce must be a function");
    this.#workspace = workspace;
    this.#workspaceController = workspaceController;
    this.#selectionManager = selectionManager;
    this.#targetFactory = targetFactory;
    this.#logger = logger;
    this.#announce = announce;
  }

  hasActive(controllerId) { return this.#activeByController.has(String(controllerId)); }
  get activeCount() { return this.#activeByController.size; }

  begin(controller, { source = "immersive-vr-molecular-grip" } = {}) {
    const controllerId = controller?.id ? String(controller.id) : null;
    if (!controllerId) return this.#outcome("ignored", "Controller identity is unavailable");
    if (this.hasActive(controllerId)) return this.#outcome("ignored", "This controller already owns a molecular manipulation");

    const request = this.#buildRequest(controller, { source });
    if (request.outcome !== "ready") return request;

    try {
      const session = this.#workspaceController.beginMolecularManipulation({
        target: request.target,
        inputPose: request.inputPose,
        source,
        intent: request.intent,
      });
      const record = Object.freeze({
        sessionId: session.sessionId,
        controllerId,
        scope: request.scope,
        scopeLabel: request.scopeLabel,
        target: request.target,
        intent: request.intent,
      });
      this.#activeByController.set(controllerId, record);
      this.#announce(`正在调整 ${request.scopeLabel}。松开 Grip 提交，B/Y 取消。`, "working");
      this.#logger?.info?.("xr_molecular_manipulation.started", "VR molecular manipulation started", record);
      return Object.freeze({ outcome: "started", session, record });
    } catch (error) {
      this.#announce(this.#userFacingUnsupportedMessage(error, request.scopeLabel), "ready");
      this.#logger?.warn?.("xr_molecular_manipulation.start_failed", "VR molecular manipulation could not start", {
        scope: request.scope,
        target: request.target?.toJSON?.() ?? null,
        error,
      });
      return Object.freeze({ outcome: "unsupported", reason: safeErrorMessage(error), error });
    }
  }

  update(controller) {
    const controllerId = controller?.id ? String(controller.id) : null;
    if (!controllerId || !this.hasActive(controllerId)) return false;
    const pose = controller.gripPose?.();
    if (!pose) return false;
    const record = this.#activeByController.get(controllerId);
    try {
      this.#workspaceController.updateMolecularManipulationFromPose(record.sessionId, pose);
      return true;
    } catch (error) {
      this.cancel(controllerId, { reason: "update_failed" });
      this.#announce(`无法继续调整 ${record.scopeLabel}，已取消本次操作。`, "ready");
      this.#logger?.error?.("xr_molecular_manipulation.update_failed", "VR molecular manipulation update failed", {
        sessionId: record.sessionId,
        scope: record.scope,
        error,
      });
      return false;
    }
  }

  async release(controllerOrId) {
    const controllerId = typeof controllerOrId === "string" ? controllerOrId : String(controllerOrId?.id ?? "");
    if (!controllerId || !this.hasActive(controllerId)) return false;
    const record = this.#activeByController.get(controllerId);
    this.#activeByController.delete(controllerId);
    try {
      const result = await this.#workspaceController.releaseMolecularManipulation(record.sessionId);
      this.#selectionManager.reconcile({ source: "immersive-vr-molecular-manipulation-commit" });
      this.#announce(`${record.scopeLabel} 调整已提交，可使用项目历史撤销。`, result?.changed === false ? "ready" : "ready");
      this.#logger?.info?.("xr_molecular_manipulation.committed", "VR molecular manipulation committed", {
        sessionId: record.sessionId,
        scope: record.scope,
        commandId: result?.commandId ?? null,
        changed: result?.changed ?? null,
      });
      return true;
    } catch (error) {
      this.#announce(`${record.scopeLabel} 调整未能提交，已回滚预览。`, "ready");
      this.#logger?.error?.("xr_molecular_manipulation.commit_failed", "VR molecular manipulation commit failed", {
        sessionId: record.sessionId,
        scope: record.scope,
        error,
      });
      return false;
    }
  }

  cancel(controllerOrId = null, { reason = "user_cancelled" } = {}) {
    if (controllerOrId == null) {
      let cancelled = false;
      for (const controllerId of [...this.#activeByController.keys()]) {
        cancelled = this.cancel(controllerId, { reason }) || cancelled;
      }
      return cancelled;
    }
    const controllerId = typeof controllerOrId === "string" ? controllerOrId : String(controllerOrId?.id ?? "");
    if (!controllerId || !this.hasActive(controllerId)) return false;
    const record = this.#activeByController.get(controllerId);
    this.#activeByController.delete(controllerId);
    try {
      this.#workspaceController.cancelMolecularManipulation(record.sessionId, { reason });
      this.#announce(`${record.scopeLabel} 调整已取消。`, "ready");
      this.#logger?.info?.("xr_molecular_manipulation.cancelled", "VR molecular manipulation cancelled", {
        sessionId: record.sessionId,
        scope: record.scope,
        reason,
      });
      return true;
    } catch (error) {
      this.#logger?.error?.("xr_molecular_manipulation.cancel_failed", "VR molecular manipulation cancellation failed", {
        sessionId: record.sessionId,
        scope: record.scope,
        reason,
        error,
      });
      return false;
    }
  }

  clearForController(controllerId, { reason = "controller_cleared" } = {}) {
    return this.cancel(String(controllerId), { reason });
  }

  diagnostics() {
    return Object.freeze({
      activeCount: this.#activeByController.size,
      active: Object.freeze([...this.#activeByController.values()].map((record) => Object.freeze({
        sessionId: record.sessionId,
        controllerId: record.controllerId,
        scope: record.scope,
        scopeLabel: record.scopeLabel,
        target: record.target?.toJSON?.() ?? null,
        intent: record.intent,
      }))),
    });
  }

  #buildRequest(controller, { source }) {
    const activeSelection = this.#selectionManager.activeSelection;
    const scope = this.#selectionManager.selectionScope;
    const scopeDescriptor = this.#selectionManager.scopeDescriptor(scope);
    if (!activeSelection || !scope || !scopeDescriptor) {
      return this.#outcome("view", "No selected molecular scope is active");
    }
    if (scope === SelectionScopeKind.PROTEIN) {
      return this.#outcome("view", "Protein scope keeps whole-structure observation semantics in this release");
    }
    if (!MANIPULABLE_SCOPES.has(scope)) {
      return this.#outcome("unsupported", `Selected scope is not manipulable: ${scope}`);
    }
    const inputPose = controller.gripPose?.();
    if (!inputPose) return this.#outcome("ignored", "Controller grip pose is unavailable");
    const coordinateKind = scopeToCoordinateKind(scope);
    if (!coordinateKind) return this.#outcome("unsupported", `No coordinate target kind is available for scope ${scope}`);
    try {
      const target = this.#targetFactory.fromInteractionTarget(activeSelection, { kind: coordinateKind });
      const intent = this.#intentForTarget(target, { scope });
      return Object.freeze({
        outcome: "ready",
        source,
        scope,
        scopeLabel: formatScopeLabel(scopeDescriptor),
        target,
        inputPose,
        intent,
      });
    } catch (error) {
      return Object.freeze({ outcome: "unsupported", reason: safeErrorMessage(error), error });
    }
  }

  #intentForTarget(target, { scope }) {
    if (scope === SelectionScopeKind.CHAIN) return MolecularManipulationIntent.DIRECT;
    if (scope !== SelectionScopeKind.RESIDUE) return null;
    const model = this.#workspace.requireModel(target.modelId);
    const component = model.topology.requireComponent(target.entityId);
    if (component.secondaryStructure === SecondaryStructureType.HELIX
      || component.secondaryStructure === SecondaryStructureType.SHEET) {
      return MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT;
    }
    return null;
  }

  #userFacingUnsupportedMessage(error, scopeLabel) {
    const message = safeErrorMessage(error);
    if (message.includes("intent") || message.includes("unsupported") || message.includes("cannot")) {
      return `${scopeLabel} 当前不能进行该类拖拽。`;
    }
    return `${scopeLabel} 无法开始拖拽：${message}`;
  }

  #outcome(outcome, reason) {
    return Object.freeze({ outcome, reason });
  }
}
