import { ProjectError, ProjectErrorCode } from "../domain/ProjectErrors.js";

/** Stable application port between project state and the Three.js runtime projection. */
export class RepresentationProjectionGateway {
  #manager = null;
  #bindingRevision = 0;

  get bound() { return this.#manager != null; }

  bind(manager) {
    if (!manager) throw new TypeError("RepresentationProjectionGateway requires a manager");
    if (this.#manager && this.#manager !== manager) {
      throw new Error("RepresentationProjectionGateway is already bound");
    }
    this.#manager = manager;
    this.#bindingRevision += 1;
    return this;
  }

  unbind(manager) {
    if (this.#manager === manager) {
      this.#manager = null;
      this.#bindingRevision += 1;
      return true;
    }
    return false;
  }

  attachInstance(instanceId, spec, options = {}) {
    return this.#requireManager().attachInstance(instanceId, spec, options);
  }

  prepareReplacement(instanceId, spec, options = {}) {
    return this.#requireManager().prepareReplacement(instanceId, spec, options);
  }

  activatePreparedReplacement(prepared) {
    return this.#requireManager().activatePreparedReplacement(prepared);
  }

  discardPreparedReplacement(prepared) {
    if (!prepared) return Promise.resolve(false);
    return this.#requireManager().discardPreparedReplacement(prepared);
  }


  beginTargetRigidPreview(target, previewId) {
    return this.#requireManager().beginTargetRigidPreview(target, previewId);
  }

  updateTargetRigidPreview(target, previewId, transform) {
    return this.#requireManager().updateTargetRigidPreview(target, previewId, transform);
  }

  clearTargetRigidPreview(target, previewId) {
    if (!this.#manager) return false;
    return this.#manager.clearTargetRigidPreview(target, previewId);
  }

  beginTargetCoordinatePreview(target, previewId, preview) {
    return this.#requireManager().beginTargetCoordinatePreview(target, previewId, preview);
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    return this.#requireManager().updateTargetCoordinatePreview(target, previewId, preview);
  }

  clearTargetCoordinatePreview(target, previewId) {
    if (!this.#manager) return false;
    return this.#manager.clearTargetCoordinatePreview(target, previewId);
  }

  commitTargetCoordinateChange(target, options) {
    return this.#requireManager().commitTargetCoordinateChange(target, options);
  }

  syncInstance(instanceId) { return this.#requireManager().syncInstance(instanceId); }
  removeInstance(instanceId, options = {}) { return this.#requireManager().removeInstance(instanceId, options); }
  removeInstances(instanceIds, options = {}) { return this.#requireManager().removeInstances(instanceIds, options); }
  hasInstance(instanceId) { return this.#manager?.hasInstance(instanceId) ?? false; }
  diagnostics() {
    return Object.freeze({
      bound: this.bound,
      bindingRevision: this.#bindingRevision,
      runtime: this.#manager?.diagnostics() ?? null,
    });
  }

  #requireManager() {
    if (!this.#manager) {
      throw new ProjectError(
        ProjectErrorCode.PROJECTION_UNAVAILABLE,
        "Molecular representation projection is not bound",
      );
    }
    return this.#manager;
  }
}
