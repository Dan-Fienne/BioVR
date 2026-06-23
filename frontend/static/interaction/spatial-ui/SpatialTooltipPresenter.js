import * as THREE from "three";

/**
 * Screen-stable residue tooltip projected from a molecular world-space anchor.
 * The element is owned by the canvas host, never parented to a structure group,
 * and therefore never inherits Molecular Workspace Scale.
 */
export class SpatialTooltipPresenter {
  #document;
  #host;
  #canvas;
  #element;
  #anchor = null;
  #anchorProvider = null;
  #anchorBuffer = null;
  #lastAnchorError = null;
  #target = null;
  #unsubscribeRender;
  #disposed = false;
  #projected = new THREE.Vector3();

  constructor({ documentObject = document, hostElement, canvas }) {
    if (!(hostElement instanceof HTMLElement)) {
      throw new TypeError("SpatialTooltipPresenter requires a host HTMLElement");
    }
    if (!canvas) throw new TypeError("SpatialTooltipPresenter requires MolecularCanvas");
    this.#document = documentObject;
    this.#host = hostElement;
    this.#canvas = canvas;
    this.#element = this.#document.createElement("div");
    this.#element.className = "residue-tooltip";
    this.#element.dataset.spatialUi = "residue-tooltip";
    this.#element.setAttribute("role", "status");
    this.#element.setAttribute("aria-live", "polite");
    this.#element.hidden = true;
    this.#host.append(this.#element);
    this.#unsubscribeRender = this.#canvas.subscribeRender(({ camera, renderer }) => {
      this.#updatePlacement(camera, renderer);
    });
  }

  setTarget(target, anchor, { selected = false, anchorProvider = null } = {}) {
    this.#assertActive();
    if (!target || !anchor) {
      this.hide();
      return;
    }
    if (anchorProvider != null && typeof anchorProvider !== "function") {
      throw new TypeError("anchorProvider must be a function");
    }
    this.#target = target;
    this.#anchor = anchor;
    this.#anchorBuffer = anchor;
    this.#anchorProvider = anchorProvider;
    this.#lastAnchorError = null;
    this.#element.textContent = target.label;
    this.#element.hidden = false;
    this.#element.dataset.targetKind = target.kind;
    this.#element.dataset.interactionState = selected ? "selected" : "hover";
    this.#element.setAttribute("aria-label", selected ? `${target.label}, selected` : target.label);
    this.#canvas.scheduleRender();
  }

  hide() {
    if (this.#disposed) return;
    this.#target = null;
    this.#anchor = null;
    this.#anchorBuffer = null;
    this.#anchorProvider = null;
    this.#element.hidden = true;
    this.#element.removeAttribute("data-target-kind");
    this.#element.removeAttribute("data-interaction-state");
    this.#element.removeAttribute("aria-label");
  }

  diagnostics() {
    return Object.freeze({
      visible: !this.#element.hidden,
      targetIdentityKey: this.#target?.identityKey ?? null,
      label: this.#target?.label ?? null,
      interactionState: this.#element.dataset.interactionState ?? null,
      layer: "spatial_ui",
      inheritsWorkspaceScale: false,
      dynamicAnchor: Boolean(this.#anchorProvider),
      lastAnchorError: this.#lastAnchorError,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#unsubscribeRender?.();
    this.#unsubscribeRender = null;
    this.#element.remove();
    this.#anchor = null;
    this.#anchorBuffer = null;
    this.#anchorProvider = null;
    this.#target = null;
    this.#disposed = true;
  }

  #updatePlacement(camera, renderer) {
    if (this.#disposed || this.#element.hidden) return;
    let anchor = this.#anchor;
    if (this.#anchorProvider) {
      try {
        anchor = this.#anchorProvider(this.#anchorBuffer);
        if (anchor) this.#anchorBuffer = anchor;
        this.#anchor = anchor;
        this.#lastAnchorError = null;
      } catch (error) {
        this.#lastAnchorError = error instanceof Error ? error.message : String(error);
        anchor = null;
      }
    }
    if (!anchor?.worldPosition) {
      this.#element.dataset.offscreen = "true";
      return;
    }
    this.#projected.copy(anchor.worldPosition).project(camera);
    const visible = this.#projected.z >= -1 && this.#projected.z <= 1
      && Math.abs(this.#projected.x) <= 1.2
      && Math.abs(this.#projected.y) <= 1.2;
    if (!visible) {
      this.#element.dataset.offscreen = "true";
      return;
    }
    this.#element.dataset.offscreen = "false";
    const canvasRect = renderer.domElement.getBoundingClientRect();
    const hostRect = this.#host.getBoundingClientRect();
    const x = canvasRect.left - hostRect.left + (this.#projected.x * 0.5 + 0.5) * canvasRect.width;
    const y = canvasRect.top - hostRect.top + (-this.#projected.y * 0.5 + 0.5) * canvasRect.height;
    const clampedX = Math.min(Math.max(12, x + 18), Math.max(12, hostRect.width - 116));
    const clampedY = Math.min(Math.max(12, y - 30), Math.max(12, hostRect.height - 48));
    this.#element.style.transform = `translate3d(${Math.round(clampedX)}px, ${Math.round(clampedY)}px, 0)`;
  }

  #assertActive() {
    if (this.#disposed) throw new Error("SpatialTooltipPresenter is disposed");
  }
}
