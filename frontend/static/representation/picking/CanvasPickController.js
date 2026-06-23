import * as THREE from "three";

/**
 * Desktop pointer adapter for the shared semantic PickRegistry and spatial UI.
 * Pointer-move raycasts are coalesced to one requestAnimationFrame so desktop
 * validation follows the bounded-per-frame behavior required by high-frequency pointer input.
 */
export class CanvasPickController {
  #canvas;
  #camera;
  #pickRoot;
  #registry;
  #spatialUiPicker;
  #onHover;
  #onActivate;
  #onSpatialUiHover;
  #onSpatialUiActivate;
  #window;
  #raycaster = new THREE.Raycaster();
  #pointer = new THREE.Vector2();
  #started = false;
  #disposed = false;
  #pointerMoveHandler;
  #pointerLeaveHandler;
  #clickHandler;
  #hoverRafId = null;
  #pendingPointer = null;
  #lastSpatialUiScope = null;

  constructor({
    canvasElement,
    camera,
    scene = null,
    pickRoot = null,
    pickRegistry,
    spatialUiPicker = null,
    onHover = () => {},
    onActivate = () => {},
    onSpatialUiHover = () => {},
    onSpatialUiActivate = () => {},
    windowObject = window,
  }) {
    if (!(canvasElement instanceof HTMLElement)) {
      throw new TypeError("CanvasPickController requires a canvas HTMLElement");
    }
    if (!camera) throw new TypeError("CanvasPickController requires a camera");
    const root = pickRoot ?? scene;
    if (!root?.isObject3D) throw new TypeError("CanvasPickController requires a Three.js pick root");
    if (!pickRegistry) throw new TypeError("CanvasPickController requires PickRegistry");
    for (const [label, callback] of Object.entries({ onHover, onActivate, onSpatialUiHover, onSpatialUiActivate })) {
      if (typeof callback !== "function") throw new TypeError(`CanvasPickController ${label} must be a function`);
    }
    if (spatialUiPicker && typeof spatialUiPicker.pickAt !== "function") {
      throw new TypeError("spatialUiPicker must provide pickAt(clientX, clientY, camera, canvasElement)");
    }
    this.#canvas = canvasElement;
    this.#camera = camera;
    this.#pickRoot = root;
    this.#registry = pickRegistry;
    this.#spatialUiPicker = spatialUiPicker;
    this.#onHover = onHover;
    this.#onActivate = onActivate;
    this.#onSpatialUiHover = onSpatialUiHover;
    this.#onSpatialUiActivate = onSpatialUiActivate;
    this.#window = windowObject;
    this.#pointerMoveHandler = (event) => this.#handlePointerMove(event);
    this.#pointerLeaveHandler = () => this.#handlePointerLeave();
    this.#clickHandler = (event) => this.#handleClick(event);
  }

  start() {
    this.#assertActive();
    if (this.#started) return;
    this.#canvas.addEventListener("pointermove", this.#pointerMoveHandler);
    this.#canvas.addEventListener("pointerleave", this.#pointerLeaveHandler);
    this.#canvas.addEventListener("click", this.#clickHandler);
    this.#started = true;
  }

  stop() {
    if (!this.#started) return;
    this.#canvas.removeEventListener("pointermove", this.#pointerMoveHandler);
    this.#canvas.removeEventListener("pointerleave", this.#pointerLeaveHandler);
    this.#canvas.removeEventListener("click", this.#clickHandler);
    this.#cancelPendingHover();
    this.#emitSpatialUiHover(null);
    this.#started = false;
  }

  pickAt(clientX, clientY) {
    this.#assertActive();
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const rect = this.#canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.#pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.#pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.#raycaster.setFromCamera(this.#pointer, this.#camera);
    const intersections = this.#raycaster.intersectObject(this.#pickRoot, true);
    for (const intersection of intersections) {
      const target = this.#registry.resolve(intersection);
      if (target) return Object.freeze({ target, intersection });
    }
    return null;
  }

  diagnostics() {
    return Object.freeze({
      started: this.#started,
      pendingHoverRaycast: this.#hoverRafId != null,
      pickRoot: this.#pickRoot.name || this.#pickRoot.type,
      spatialUiPicker: Boolean(this.#spatialUiPicker),
      spatialUiScope: this.#lastSpatialUiScope,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.stop();
    this.#disposed = true;
  }

  #handlePointerMove(event) {
    this.#pendingPointer = Object.freeze({ clientX: event.clientX, clientY: event.clientY });
    if (this.#hoverRafId != null) return;
    this.#hoverRafId = this.#window.requestAnimationFrame(() => {
      this.#hoverRafId = null;
      const point = this.#pendingPointer;
      this.#pendingPointer = null;
      if (!point || this.#disposed || !this.#started) return;
      const spatial = this.#spatialUiPicker?.pickAt(point.clientX, point.clientY, this.#camera, this.#canvas) ?? null;
      if (spatial) {
        this.#emitSpatialUiHover(spatial.scope);
        this.#onHover(null);
        return;
      }
      this.#emitSpatialUiHover(null);
      this.#onHover(this.pickAt(point.clientX, point.clientY));
    });
  }

  #handlePointerLeave() {
    this.#cancelPendingHover();
    this.#emitSpatialUiHover(null);
    this.#onHover(null);
  }

  #handleClick(event) {
    this.#cancelPendingHover();
    const spatial = this.#spatialUiPicker?.pickAt(event.clientX, event.clientY, this.#camera, this.#canvas) ?? null;
    if (spatial) {
      this.#onSpatialUiActivate(spatial.scope);
      return;
    }
    this.#onActivate(this.pickAt(event.clientX, event.clientY));
  }

  #emitSpatialUiHover(scope) {
    if (this.#lastSpatialUiScope === scope) return;
    this.#lastSpatialUiScope = scope;
    this.#onSpatialUiHover(scope);
  }

  #cancelPendingHover() {
    if (this.#hoverRafId != null) this.#window.cancelAnimationFrame(this.#hoverRafId);
    this.#hoverRafId = null;
    this.#pendingPointer = null;
  }

  #assertActive() {
    if (this.#disposed) throw new Error("CanvasPickController is disposed");
  }
}
