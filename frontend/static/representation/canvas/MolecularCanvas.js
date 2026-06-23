import * as THREE from "three";
import { CanvasCameraController } from "./CanvasCameraController.js";
import { CanvasDiagnostics } from "./CanvasDiagnostics.js";
import { CanvasResizeController } from "./CanvasResizeController.js";
import { StructureSceneNode } from "./StructureSceneNode.js";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";
import { isFiniteVector3 } from "../geometry/GeometryValidation.js";
import { DefaultSceneStyle } from "../high-fidelity/color/MolecularColorSystem.js";

/** The one shared Three.js scene and renderer for desktop and immersive molecular work. */
export class MolecularCanvas {
  #host; #window; #resizeController = null; #rafId = null; #dirty = true; #disposed = false;
  #structureNodes = new Map(); #renderObservers = new Set();
  #contextState = "created"; #onContextLost; #onContextRestored; #onContextStateChange;
  #immersiveSession = null; #desktopCameraSnapshot = null;

  constructor({ hostElement, windowObject = window, onContextStateChange = () => {} }) {
    if (!(hostElement instanceof HTMLElement)) throw new TypeError("MolecularCanvas requires a host HTMLElement");
    this.#host = hostElement; this.#window = windowObject; this.#onContextStateChange = onContextStateChange;
    this.scene = null; this.camera = null; this.renderer = null; this.controls = null;
    this.molecularStageLayer = null; this.spatialUiLayer = null;
    this.lastRenderDurationMs = 0; this.diagnostics = new CanvasDiagnostics(this);
  }

  get contextState() { return this.#contextState; }
  get structureNodeCount() { return this.#structureNodes.size; }
  get renderObserverCount() { return this.#renderObservers.size; }
  get immersivePresenting() { return this.#immersiveSession != null; }

  start() {
    if (this.renderer) return;
    this.scene = new THREE.Scene();
    this.scene.name = "ProVR One Molecular Canvas";
    this.molecularStageLayer = new THREE.Group();
    this.molecularStageLayer.name = "provr:molecular-stage-layer";
    this.spatialUiLayer = new THREE.Group();
    this.spatialUiLayer.name = "provr:spatial-ui-layer";
    this.scene.add(this.molecularStageLayer, this.spatialUiLayer);
    const studio = DefaultSceneStyle;
    this.scene.background = new THREE.Color(studio.background);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.01, 5000);
    this.camera.position.set(18, 14, 24);
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      xrCompatible: true,
    });
    this.renderer.setPixelRatio(Math.min(this.#window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = studio.exposure;
    this.renderer.domElement.className = "molecular-canvas";
    this.renderer.domElement.setAttribute("aria-label", "ProVR molecular canvas");
    this.#host.replaceChildren(this.renderer.domElement);
    this.scene.add(new THREE.HemisphereLight(studio.hemisphereSky, studio.hemisphereGround, 2.55));
    const key = new THREE.DirectionalLight(studio.key, 2.15); key.position.set(12, 20, 16); this.scene.add(key);
    const fill = new THREE.DirectionalLight(studio.fill, 0.72); fill.position.set(-15, 8, -10); this.scene.add(fill);
    const rim = new THREE.DirectionalLight(studio.rim, 0.42); rim.position.set(8, 4, -18); this.scene.add(rim);
    this.controls = new CanvasCameraController({
      camera: this.camera,
      domElement: this.renderer.domElement,
      onChange: () => this.scheduleRender(),
    });
    this.#onContextLost = (event) => {
      event.preventDefault();
      this.#setContextState("lost");
      this.cancelRender();
    };
    this.#onContextRestored = () => {
      this.#setContextState("restored");
      this.scheduleRender();
    };
    this.renderer.domElement.addEventListener("webglcontextlost", this.#onContextLost);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.#onContextRestored);
    this.#resizeController = new CanvasResizeController({
      hostElement: this.#host,
      windowObject: this.#window,
      applySize: (width, height) => this.#applySize(width, height),
    });
    this.#resizeController.start();
    this.#setContextState("ready");
    this.scheduleRender();
  }

  createStructureNode(instance) {
    this.#assertActive();
    if (this.#structureNodes.has(instance.instanceId)) throw new Error(`Structure scene node exists: ${instance.instanceId}`);
    const node = new StructureSceneNode(instance);
    this.#structureNodes.set(instance.instanceId, node);
    this.molecularStageLayer.add(node.root); this.scheduleRender();
    return node;
  }

  requireStructureNode(instanceId) {
    const node = this.#structureNodes.get(instanceId);
    if (!node) throw new RangeError(`Unknown structure scene node: ${instanceId}`);
    return node;
  }

  removeStructureNode(instanceId) {
    const node = this.#structureNodes.get(instanceId);
    if (!node) return false;
    node.dispose(); this.#structureNodes.delete(instanceId); this.scheduleRender(); return true;
  }

  applyMolecularStage(snapshot) {
    this.#assertActive();
    if (!snapshot || typeof snapshot !== "object") {
      throw new TypeError("Molecular stage snapshot is invalid");
    }
    const pose = RigidTransform3D.from({
      translation: snapshot.translation,
      rotation: snapshot.rotation,
    });
    const scale = Number(snapshot.scale);
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new RangeError("Molecular stage scale must be a positive finite number");
    }
    this.molecularStageLayer.position.fromArray(pose.translation);
    this.molecularStageLayer.quaternion.fromArray(pose.rotation);
    this.molecularStageLayer.scale.setScalar(scale);
    this.molecularStageLayer.updateMatrix();
    this.molecularStageLayer.updateMatrixWorld(true);
    this.scheduleRender();
  }

  fitAll() {
    const bounds = new THREE.Box3();
    for (const node of this.#structureNodes.values()) {
      const candidate = new THREE.Box3().setFromObject(node.root, true);
      if (candidate.isEmpty()) continue;
      if (!isFiniteVector3(candidate.min) || !isFiniteVector3(candidate.max)) continue;
      bounds.union(candidate);
    }
    if (!bounds.isEmpty() && isFiniteVector3(bounds.min) && isFiniteVector3(bounds.max)) {
      this.controls?.focus(bounds, this.camera);
    }
    this.scheduleRender();
  }

  async beginImmersiveSession(session, { referenceSpaceType = "local-floor" } = {}) {
    this.#assertActive();
    if (!session || typeof session !== "object") throw new TypeError("XRSession is required");
    if (this.#immersiveSession && this.#immersiveSession !== session) {
      throw new Error("MolecularCanvas is already presenting another immersive session");
    }
    if (this.#immersiveSession === session) return;
    this.cancelRender();
    this.#desktopCameraSnapshot = Object.freeze({
      position: this.camera.position.toArray(),
      quaternion: this.camera.quaternion.toArray(),
      near: this.camera.near,
      far: this.camera.far,
    });
    this.controls?.setEnabled(false);
    this.camera.position.set(0, 0, 0);
    this.camera.quaternion.identity();
    this.camera.near = 0.01;
    this.camera.far = 250;
    this.camera.updateProjectionMatrix();
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType(referenceSpaceType);
    try {
      await this.renderer.xr.setSession(session);
      this.#immersiveSession = session;
      this.renderer.setAnimationLoop((time, xrFrame) => {
        this.#renderFrame(time, xrFrame, { force: true });
      });
    } catch (error) {
      this.#restoreDesktopCamera();
      this.renderer.xr.enabled = false;
      this.scheduleRender();
      throw error;
    }
  }

  endImmersivePresentation(session = this.#immersiveSession) {
    if (!this.renderer || !this.#immersiveSession || session !== this.#immersiveSession) return false;
    this.renderer.setAnimationLoop(null);
    this.#immersiveSession = null;
    this.renderer.xr.enabled = false;
    this.#restoreDesktopCamera();
    this.#resizeController?.requestCurrentSize();
    this.scheduleRender();
    return true;
  }

  resize() { this.#resizeController?.requestCurrentSize(); }

  subscribeRender(observer) {
    this.#assertActive();
    if (typeof observer !== "function") throw new TypeError("Render observer must be a function");
    this.#renderObservers.add(observer);
    return () => this.#renderObservers.delete(observer);
  }

  #applySize(width, height) {
    if (!this.renderer || !this.camera || this.#disposed || this.immersivePresenting) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.scheduleRender();
  }

  scheduleRender() {
    if (this.#disposed || this.#contextState === "lost") return;
    this.#dirty = true;
    if (this.immersivePresenting || this.#rafId != null) return;
    this.#rafId = this.#window.requestAnimationFrame((time) => {
      this.#rafId = null;
      if (!this.#dirty || this.#disposed || !this.renderer) return;
      this.#renderFrame(time, null);
    });
  }

  #renderFrame(time = performance.now(), xrFrame = null, { force = false } = {}) {
    if (this.#disposed || !this.renderer || this.#contextState === "lost") return;
    if (!force && !this.#dirty) return;
    this.#dirty = false;
    const started = performance.now();
    if (!this.immersivePresenting) this.controls?.update();
    const payload = Object.freeze({
      canvas: this,
      camera: this.camera,
      renderer: this.renderer,
      time,
      xrFrame,
      immersive: this.immersivePresenting,
    });
    for (const observer of [...this.#renderObservers]) {
      try { observer(payload); }
      catch { /* render observers are isolated from renderer ownership */ }
    }
    this.renderer.render(this.scene, this.camera);
    this.lastRenderDurationMs = performance.now() - started;
  }

  cancelRender() {
    if (this.#rafId != null) this.#window.cancelAnimationFrame(this.#rafId);
    this.#rafId = null;
  }

  dispose() {
    if (this.#disposed) return;
    this.cancelRender();
    this.renderer?.setAnimationLoop(null);
    this.#immersiveSession = null;
    this.#resizeController?.dispose(); this.#resizeController = null;
    for (const node of this.#structureNodes.values()) node.dispose(); this.#structureNodes.clear();
    this.#renderObservers.clear();
    this.controls?.dispose(); this.controls = null;
    if (this.renderer) {
      this.renderer.domElement.removeEventListener("webglcontextlost", this.#onContextLost);
      this.renderer.domElement.removeEventListener("webglcontextrestored", this.#onContextRestored);
      this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
    }
    this.renderer = null; this.camera = null; this.scene = null;
    this.molecularStageLayer = null; this.spatialUiLayer = null;
    this.#setContextState("disposed"); this.#disposed = true;
  }

  #restoreDesktopCamera() {
    const snapshot = this.#desktopCameraSnapshot;
    if (!snapshot || !this.camera) return;
    this.camera.position.fromArray(snapshot.position);
    this.camera.quaternion.fromArray(snapshot.quaternion);
    this.camera.near = snapshot.near;
    this.camera.far = snapshot.far;
    this.camera.updateProjectionMatrix();
    this.controls?.setEnabled(true);
    this.#desktopCameraSnapshot = null;
  }

  #setContextState(state) {
    this.#contextState = state;
    try { this.#onContextStateChange(state); } catch { /* diagnostics callbacks cannot break canvas ownership */ }
  }

  #assertActive() { if (this.#disposed || !this.renderer) throw new Error("MolecularCanvas is not active"); }
}
