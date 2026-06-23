import {
  InteractionCoordinatorEventKind,
  InteractionDiagnosticCode,
} from "./InteractionConstants.js";

/**
 * Input-to-selection coordinator. It owns only bounded target acquisition and
 * hover hysteresis. SelectionManager remains the sole owner of molecular state.
 */
export class InteractionCoordinator {
  #targetResolver;
  #selectionManager;
  #activateInstance;
  #logger;
  #window;
  #acquireDelayMs;
  #switchDelayMs;
  #leaveDelayMs;
  #pendingTarget = null;
  #pendingTimer = null;
  #listeners = new Set();
  #disposed = false;

  constructor({
    targetResolver,
    selectionManager,
    activateInstance,
    logger,
    windowObject = window,
    acquireDelayMs = 36,
    switchDelayMs = 64,
    leaveDelayMs = 84,
  }) {
    if (!targetResolver) throw new TypeError("InteractionCoordinator requires MolecularTargetResolver");
    if (!selectionManager) throw new TypeError("InteractionCoordinator requires SelectionManager");
    if (typeof activateInstance !== "function") throw new TypeError("InteractionCoordinator requires activateInstance callback");
    if (!logger) throw new TypeError("InteractionCoordinator requires DiagnosticsLogger");
    for (const [label, value] of Object.entries({ acquireDelayMs, switchDelayMs, leaveDelayMs })) {
      if (!Number.isFinite(value) || value < 0 || value > 500) {
        throw new RangeError(`${label} must be in [0, 500]`);
      }
    }
    this.#targetResolver = targetResolver;
    this.#selectionManager = selectionManager;
    this.#activateInstance = activateInstance;
    this.#logger = logger;
    this.#window = windowObject;
    this.#acquireDelayMs = acquireDelayMs;
    this.#switchDelayMs = switchDelayMs;
    this.#leaveDelayMs = leaveDelayMs;
  }

  get focusTarget() {
    this.#assertActive();
    return this.#pendingTarget;
  }

  subscribe(listener) {
    this.#assertActive();
    if (typeof listener !== "function") throw new TypeError("Interaction listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  handleHoverHit(hit, { source = "desktop-pointer" } = {}) {
    this.#assertActive();
    let target = null;
    try {
      target = this.#targetResolver.resolveHit(hit);
    } catch (error) {
      this.#reportResolutionFailure(error, "hover");
      target = null;
    }
    const current = this.#selectionManager.hoverTarget;
    if (target && current?.sameIdentity(target)) {
      this.#cancelPending({ notify: true });
      return false;
    }
    if (!target && !current) {
      this.#cancelPending({ notify: true });
      return false;
    }
    if (this.#pendingTarget?.identityKey === target?.identityKey && this.#pendingTimer != null) {
      return false;
    }
    const delay = target
      ? current ? this.#switchDelayMs : this.#acquireDelayMs
      : this.#leaveDelayMs;
    this.#schedule(target, delay, source);
    return false;
  }

  handleActivateHit(hit, { source = "desktop-pointer" } = {}) {
    this.#assertActive();
    this.#cancelPending({ notify: true });
    try {
      const target = this.#targetResolver.resolveHit(hit);
      if (target) {
        void Promise.resolve(this.#activateInstance(target.instanceId, { source }))
          .catch((error) => this.#logger.warn(
            "interaction.focus_activation_failed",
            "The active molecular instance could not be changed",
            { instanceId: target.instanceId, error },
          ));
        this.#selectionManager.setHoverTarget(target, { source });
        this.#selectionManager.selectTarget(target, { source });
        return target;
      }
      this.#selectionManager.clearHover({ source });
      this.#selectionManager.clearSelection({ source });
      return null;
    } catch (error) {
      this.#reportResolutionFailure(error, "activate");
      return null;
    }
  }

  handleScopeHover(scope, { source = "scope-ring" } = {}) {
    this.#assertActive();
    try {
      return this.#selectionManager.setScopePreview(scope, { source });
    } catch (error) {
      this.#logger.warn(
        "interaction.scope_preview.unavailable",
        "A requested scope preview was unavailable and was ignored",
        { code: InteractionDiagnosticCode.SCOPE_PREVIEW_UNAVAILABLE, scope, error },
      );
      return false;
    }
  }

  clearScopeHover({ source = "scope-ring" } = {}) {
    this.#assertActive();
    return this.#selectionManager.clearScopePreview({ source });
  }

  handleScopeActivate(scope, { source = "scope-ring" } = {}) {
    this.#assertActive();
    try {
      return this.#selectionManager.setSelectionScope(scope, { source });
    } catch (error) {
      this.#logger.warn(
        "interaction.scope_activation.unavailable",
        "A requested selection scope was unavailable and was ignored",
        { code: InteractionDiagnosticCode.SCOPE_PREVIEW_UNAVAILABLE, scope, error },
      );
      return false;
    }
  }

  clearHoverForInstances(instanceIds) {
    this.#assertActive();
    const hidden = new Set((instanceIds ?? []).map(String));
    if (this.#pendingTarget && hidden.has(this.#pendingTarget.instanceId)) {
      this.#cancelPending({ notify: true });
    }
    return this.#selectionManager.clearHoverForInstances(hidden, { source: "instance-hidden" });
  }

  clearForInstances(instanceIds) {
    this.#assertActive();
    this.#cancelPending({ notify: true });
    return this.#selectionManager.invalidateInstances(instanceIds, { source: "workspace-removal" });
  }

  diagnostics() {
    this.#assertActive();
    return Object.freeze({
      focusTarget: this.#pendingTarget?.toJSON() ?? null,
      pending: this.#pendingTimer != null,
      acquireDelayMs: this.#acquireDelayMs,
      switchDelayMs: this.#switchDelayMs,
      leaveDelayMs: this.#leaveDelayMs,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#cancelPending({ notify: false });
    this.#disposed = true;
    const event = Object.freeze({ kind: InteractionCoordinatorEventKind.DISPOSED, focusTarget: null });
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* observers cannot block owner disposal */ }
    }
    this.#listeners.clear();
  }

  #schedule(target, delayMs, source) {
    this.#cancelPending({ notify: false });
    this.#pendingTarget = target;
    this.#notifyFocus();
    this.#pendingTimer = this.#window.setTimeout(() => {
      this.#pendingTimer = null;
      const pending = this.#pendingTarget;
      this.#pendingTarget = null;
      this.#notifyFocus();
      if (this.#disposed) return;
      try {
        this.#selectionManager.setHoverTarget(pending, { source });
      } catch (error) {
        this.#logger.warn(
          "interaction.target.stale",
          "A pending hover target became stale before commit",
          { code: InteractionDiagnosticCode.TARGET_STALE, error },
        );
        this.#selectionManager.clearHover({ source: "stale-target" });
      }
    }, delayMs);
  }

  #cancelPending({ notify }) {
    if (this.#pendingTimer != null) this.#window.clearTimeout(this.#pendingTimer);
    const hadTarget = this.#pendingTarget != null;
    this.#pendingTimer = null;
    this.#pendingTarget = null;
    if (notify && hadTarget) this.#notifyFocus();
  }

  #notifyFocus() {
    const event = Object.freeze({
      kind: InteractionCoordinatorEventKind.FOCUS_CHANGED,
      focusTarget: this.#pendingTarget?.toJSON() ?? null,
    });
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* interaction observers are isolated */ }
    }
  }

  #reportResolutionFailure(error, operation) {
    this.#logger.warn(
      "interaction.target.unresolved",
      "A molecular pick could not be resolved and was ignored",
      { code: error?.code ?? InteractionDiagnosticCode.TARGET_UNRESOLVED, operation, error },
    );
  }

  #assertActive() {
    if (this.#disposed) throw new Error("InteractionCoordinator is disposed");
  }
}
