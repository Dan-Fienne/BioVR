import { SelectionScopeKind } from "../InteractionConstants.js";
import { WholeStructureTargetMode } from "../targeting/WholeStructureTargetResolver.js";

const STRUCTURE_SCOPES = new Set([
  SelectionScopeKind.PROTEIN,
  SelectionScopeKind.CHAIN,
  SelectionScopeKind.RESIDUE,
]);

function feedbackFor(hit) {
  if (!hit) return Object.freeze({ targeted: false, mode: null, rayDistance: null });
  return Object.freeze({
    targeted: true,
    mode: WholeStructureTargetMode.RAY,
    rayDistance: Number.isFinite(hit.rayDistance) ? hit.rayDistance : null,
  });
}

/**
 * XR input-to-scope adapter. It routes headset controller rays into the same
 * SelectionManager / InteractionCoordinator state used by every molecular UI.
 * It never owns selection state and never mutates molecular coordinates.
 */
export class XrScopeInteractionController {
  #targetRaycaster;
  #scopeRingPresenter;
  #interactionCoordinator;
  #selectionManager;
  #logger;
  #lastByController = new Map();
  #lastScopeHover = null;

  constructor({
    targetRaycaster,
    scopeRingPresenter,
    interactionCoordinator,
    selectionManager,
    logger,
  }) {
    if (!targetRaycaster) throw new TypeError("XrScopeInteractionController requires targetRaycaster");
    if (!scopeRingPresenter) throw new TypeError("XrScopeInteractionController requires ScopeRingPresenter");
    if (!interactionCoordinator) throw new TypeError("XrScopeInteractionController requires InteractionCoordinator");
    if (!selectionManager) throw new TypeError("XrScopeInteractionController requires SelectionManager");
    if (!logger) throw new TypeError("XrScopeInteractionController requires DiagnosticsLogger");
    this.#targetRaycaster = targetRaycaster;
    this.#scopeRingPresenter = scopeRingPresenter;
    this.#interactionCoordinator = interactionCoordinator;
    this.#selectionManager = selectionManager;
    this.#logger = logger;
  }

  updateController(controller) {
    if (!controller?.connected || controller.grabbed) {
      this.#lastByController.delete(controller?.id);
      return null;
    }
    const rayPose = controller.targetRayPose();
    if (!rayPose) {
      this.#lastByController.delete(controller.id);
      return null;
    }

    const scopeHit = this.#scopeRingPresenter.resolveRayFromPose?.(rayPose) ?? null;
    if (scopeHit?.scope) {
      this.#setScopeHover(scopeHit.scope, "immersive-vr-scope-ray");
      this.#interactionCoordinator.handleHoverHit(null, { source: "immersive-vr-scope-ray" });
      const result = Object.freeze({ kind: "scope", scope: scopeHit.scope, hit: scopeHit });
      this.#lastByController.set(controller.id, result);
      return { result, feedback: feedbackFor(scopeHit) };
    }
    this.#setScopeHover(null, "immersive-vr-scope-ray");

    const molecularHit = this.#targetRaycaster.resolveFromPose(rayPose);
    if (molecularHit) {
      try {
        this.#interactionCoordinator.handleHoverHit(molecularHit, { source: "immersive-vr-target-ray" });
      } catch (error) {
        this.#logger.warn(
          "immersive_scope.hover_failed",
          "An XR molecular hover target could not be applied",
          { error },
        );
      }
      const result = Object.freeze({ kind: "molecular", hit: molecularHit });
      this.#lastByController.set(controller.id, result);
      return { result, feedback: feedbackFor(molecularHit) };
    }

    this.#interactionCoordinator.handleHoverHit(null, { source: "immersive-vr-target-ray" });
    this.#lastByController.set(controller.id, Object.freeze({ kind: "none" }));
    return null;
  }

  activate(controller) {
    const last = controller ? this.#lastByController.get(controller.id) : null;
    if (last?.kind === "scope" && STRUCTURE_SCOPES.has(last.scope)) {
      const changed = this.#interactionCoordinator.handleScopeActivate(last.scope, { source: "immersive-vr-scope-trigger" });
      controller?.pulse?.(changed ? 0.18 : 0.08, changed ? 32 : 20);
      return changed;
    }
    if (last?.kind === "molecular" && last.hit) {
      const target = this.#interactionCoordinator.handleActivateHit(last.hit, { source: "immersive-vr-target-trigger" });
      controller?.pulse?.(target ? 0.18 : 0.08, target ? 32 : 20);
      return Boolean(target);
    }
    controller?.pulse?.(0.045, 18);
    return false;
  }

  cancel({ source = "immersive-vr-cancel" } = {}) {
    this.#setScopeHover(null, source);
    this.#interactionCoordinator.handleHoverHit(null, { source });
    this.#selectionManager.clearHover({ source });
    this.#selectionManager.clearSelection({ source });
    this.#lastByController.clear();
  }

  clearController(controllerId) {
    this.#lastByController.delete(controllerId);
    if (this.#lastByController.size === 0) this.#setScopeHover(null, "immersive-vr-controller-cleared");
  }

  diagnostics() {
    return Object.freeze({
      activeControllers: this.#lastByController.size,
      scopeHover: this.#lastScopeHover,
      selection: this.#selectionManager.snapshot(),
    });
  }

  #setScopeHover(scope, source) {
    const normalized = scope ?? null;
    if (this.#lastScopeHover === normalized) return;
    this.#lastScopeHover = normalized;
    if (normalized) this.#interactionCoordinator.handleScopeHover(normalized, { source });
    else this.#interactionCoordinator.clearScopeHover({ source });
  }
}
