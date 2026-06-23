import { MolecularTarget } from "../targeting/MolecularTarget.js";
import { MolecularTargetKind, SelectionEventKind, SelectionScopeKind } from "../InteractionConstants.js";

const SCOPES = new Set(Object.values(SelectionScopeKind));

function sameTarget(left, right) {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.sameIdentity(right);
}

function normalizeInstanceIds(instanceIds) {
  if (instanceIds == null) return new Set();
  if (typeof instanceIds[Symbol.iterator] !== "function") {
    throw new TypeError("instanceIds must be iterable");
  }
  return new Set([...instanceIds].map(String));
}

function defaultScope(target) {
  if (!target) return null;
  if (target.kind === MolecularTargetKind.RESIDUE) return SelectionScopeKind.RESIDUE;
  if (target.kind === MolecularTargetKind.CHAIN) return SelectionScopeKind.CHAIN;
  if (target.kind === MolecularTargetKind.PROTEIN) return SelectionScopeKind.PROTEIN;
  return SelectionScopeKind.COMPONENT;
}

/**
 * Sole owner of transient hover, committed selection, committed scope, and
 * transient scope-preview state. It stores stable molecular identity only.
 */
export class SelectionManager {
  #targetResolver;
  #scopeResolver;
  #hoverTarget = null;
  #activeSelection = null;
  #selectionScope = null;
  #scopePreview = null;
  #revision = 0;
  #listeners = new Set();
  #disposed = false;

  constructor({ targetResolver, scopeResolver }) {
    if (!targetResolver) throw new TypeError("SelectionManager requires MolecularTargetResolver");
    if (!scopeResolver) throw new TypeError("SelectionManager requires ScopeHierarchyResolver");
    this.#targetResolver = targetResolver;
    this.#scopeResolver = scopeResolver;
  }

  get revision() { this.#assertActive(); return this.#revision; }
  get hoverTarget() { this.#assertActive(); return this.#hoverTarget; }
  get activeSelection() { this.#assertActive(); return this.#activeSelection; }
  get selectionScope() { this.#assertActive(); return this.#selectionScope; }
  get scopePreview() { this.#assertActive(); return this.#scopePreview; }

  subscribe(listener) {
    this.#assertActive();
    if (typeof listener !== "function") throw new TypeError("Selection listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  setHoverTarget(target, { source = "unknown" } = {}) {
    this.#assertActive();
    const normalized = this.#validatedTarget(target);
    if (sameTarget(this.#hoverTarget, normalized)) return false;
    this.#hoverTarget = normalized;
    this.#commit(SelectionEventKind.HOVER_CHANGED, source);
    return true;
  }

  clearHover(options = {}) { return this.setHoverTarget(null, options); }

  selectTarget(target, { source = "unknown" } = {}) {
    this.#assertActive();
    const normalized = this.#validatedTarget(target);
    if (sameTarget(this.#activeSelection, normalized)) return false;
    this.#activeSelection = normalized;
    this.#selectionScope = defaultScope(normalized);
    this.#scopePreview = null;
    this.#commit(SelectionEventKind.SELECTION_CHANGED, source);
    return true;
  }

  clearSelection(options = {}) { return this.selectTarget(null, options); }

  setSelectionScope(scope, { source = "unknown" } = {}) {
    this.#assertActive();
    this.#assertScopeAvailable(scope);
    if (this.#selectionScope === scope && this.#scopePreview == null) return false;
    this.#selectionScope = scope;
    this.#scopePreview = null;
    this.#commit(SelectionEventKind.SCOPE_CHANGED, source);
    return true;
  }

  setScopePreview(scope, { source = "unknown" } = {}) {
    this.#assertActive();
    if (scope == null) {
      if (this.#scopePreview == null) return false;
      this.#scopePreview = null;
      this.#commit(SelectionEventKind.SCOPE_PREVIEW_CHANGED, source);
      return true;
    }
    this.#assertScopeAvailable(scope);
    if (this.#scopePreview === scope) return false;
    this.#scopePreview = scope;
    this.#commit(SelectionEventKind.SCOPE_PREVIEW_CHANGED, source);
    return true;
  }

  clearScopePreview(options = {}) { return this.setScopePreview(null, options); }

  clearHoverForInstances(instanceIds, { source = "workspace" } = {}) {
    this.#assertActive();
    const hidden = normalizeInstanceIds(instanceIds);
    if (!this.#hoverTarget || !hidden.has(this.#hoverTarget.instanceId)) return false;
    this.#hoverTarget = null;
    this.#commit(SelectionEventKind.HOVER_CHANGED, source);
    return true;
  }

  invalidateInstances(instanceIds, { source = "workspace" } = {}) {
    this.#assertActive();
    const removed = normalizeInstanceIds(instanceIds);
    let changed = false;
    if (this.#hoverTarget && removed.has(this.#hoverTarget.instanceId)) {
      this.#hoverTarget = null;
      changed = true;
    }
    if (this.#activeSelection && removed.has(this.#activeSelection.instanceId)) {
      this.#activeSelection = null;
      this.#selectionScope = null;
      this.#scopePreview = null;
      changed = true;
    }
    if (changed) this.#commit(SelectionEventKind.INVALIDATED, source);
    return changed;
  }

  reconcile({ source = "workspace" } = {}) {
    this.#assertActive();
    let changed = false;
    if (this.#hoverTarget && !this.#targetResolver.validate(this.#hoverTarget)) {
      this.#hoverTarget = null;
      changed = true;
    }
    if (this.#activeSelection && !this.#targetResolver.validate(this.#activeSelection)) {
      this.#activeSelection = null;
      this.#selectionScope = null;
      this.#scopePreview = null;
      changed = true;
    } else if (this.#activeSelection) {
      const hierarchy = this.#scopeResolver.resolve(this.#activeSelection);
      if (this.#selectionScope && !hierarchy[this.#selectionScope]) {
        this.#selectionScope = defaultScope(this.#activeSelection);
        changed = true;
      }
      if (this.#scopePreview && !hierarchy[this.#scopePreview]) {
        this.#scopePreview = null;
        changed = true;
      }
    }
    if (changed) this.#commit(SelectionEventKind.RECONCILED, source);
    return changed;
  }

  hierarchyForSelection() {
    this.#assertActive();
    return this.#scopeResolver.resolve(this.#activeSelection);
  }

  scopeDescriptor(scope = this.#scopePreview ?? this.#selectionScope) {
    this.#assertActive();
    if (!this.#activeSelection || !scope) return null;
    return this.#scopeResolver.resolve(this.#activeSelection)[scope] ?? null;
  }

  snapshot() {
    this.#assertActive();
    return Object.freeze({
      revision: this.#revision,
      hoverTarget: this.#hoverTarget?.toJSON() ?? null,
      activeSelection: this.#activeSelection?.toJSON() ?? null,
      selectionScope: this.#selectionScope,
      scopePreview: this.#scopePreview,
      hierarchy: this.#activeSelection ? this.#scopeResolver.resolve(this.#activeSelection) : null,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#hoverTarget = null;
    this.#activeSelection = null;
    this.#selectionScope = null;
    this.#scopePreview = null;
    this.#revision += 1;
    const event = this.#event(SelectionEventKind.DISPOSED, "lifecycle");
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* observers cannot block owner disposal */ }
    }
    this.#listeners.clear();
    this.#disposed = true;
  }

  #assertScopeAvailable(scope) {
    if (!this.#activeSelection) throw new Error("Selection scope requires an active selection");
    if (!SCOPES.has(scope)) throw new RangeError(`Unsupported selection scope: ${scope}`);
    const hierarchy = this.#scopeResolver.resolve(this.#activeSelection);
    if (!hierarchy[scope]) throw new RangeError(`Selection does not provide ${scope} scope`);
  }

  #validatedTarget(target) {
    if (target == null) return null;
    if (!(target instanceof MolecularTarget)) throw new TypeError("Selection requires a MolecularTarget");
    if (!this.#targetResolver.validate(target)) throw new RangeError("Selection target is stale or unavailable");
    return target;
  }

  #commit(kind, source) {
    this.#revision += 1;
    const event = this.#event(kind, source);
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* selection observers are isolated */ }
    }
  }

  #event(kind, source) {
    return Object.freeze({
      kind,
      source: String(source),
      selectionRevision: this.#revision,
      hoverTarget: this.#hoverTarget?.toJSON() ?? null,
      activeSelection: this.#activeSelection?.toJSON() ?? null,
      selectionScope: this.#selectionScope,
      scopePreview: this.#scopePreview,
    });
  }

  #assertActive() {
    if (this.#disposed) throw new Error("SelectionManager is disposed");
  }
}
