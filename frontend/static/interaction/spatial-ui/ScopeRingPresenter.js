import * as THREE from "three";
import { SelectionScopeKind } from "../InteractionConstants.js";
import {
  InteractionAppearancePolicy,
  InteractionAppearanceToken,
} from "../appearance/InteractionAppearancePolicy.js";

const SCOPE_ORDER = Object.freeze([
  SelectionScopeKind.PROTEIN,
  SelectionScopeKind.CHAIN,
  SelectionScopeKind.RESIDUE,
]);

const SCOPE_LABEL = Object.freeze({
  [SelectionScopeKind.PROTEIN]: "Protein",
  [SelectionScopeKind.CHAIN]: "Chain",
  [SelectionScopeKind.RESIDUE]: "Residue",
});

function roundedRect(width, height, radius) {
  const x = -width / 2;
  const y = -height / 2;
  const shape = new THREE.Shape();
  shape.moveTo(x + radius, y);
  shape.lineTo(x + width - radius, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + radius);
  shape.lineTo(x + width, y + height - radius);
  shape.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  shape.lineTo(x + radius, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - radius);
  shape.lineTo(x, y + radius);
  shape.quadraticCurveTo(x, y, x + radius, y);
  return shape;
}

function createTextTexture(documentObject, label) {
  const canvas = documentObject.createElement("canvas");
  canvas.width = 320;
  canvas.height = 112;
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#24333d";
  context.font = "700 42px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, canvas.width / 2, canvas.height / 2 + 1);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function finiteVector(vector) {
  return vector && Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z);
}

/**
 * Camera-facing, world-anchored Protein/Chain/Residue scope selector.
 * The group lives in spatialUiLayer and maintains stable angular size instead
 * of inheriting Molecular Workspace Scale.
 */
export class ScopeRingPresenter {
  #document;
  #host;
  #canvas;
  #policy;
  #onPreview;
  #onActivate;
  #root = new THREE.Group();
  #ringGroup = new THREE.Group();
  #connector;
  #connectorGeometry;
  #anchorMarker;
  #nodes = new Map();
  #textures = [];
  #unsubscribeRender;
  #anchor = null;
  #anchorProvider = null;
  #anchorBuffer = null;
  #lastAnchorError = null;
  #hierarchy = null;
  #activeScope = null;
  #previewScope = null;
  #visibleTarget = 0;
  #visibility = 0;
  #lastTick = performance.now();
  #disposed = false;
  #raycaster = new THREE.Raycaster();
  #pointer = new THREE.Vector2();
  #a11yRoot;
  #abortController = new AbortController();
  #reducedMotion;
  #ringStyle;
  #motion;
  #toCamera = new THREE.Vector3();
  #right = new THREE.Vector3();
  #up = new THREE.Vector3();
  #center = new THREE.Vector3();
  #activeColor;
  #previewColor;
  #idleColor = new THREE.Color(0xf8fbfc);

  constructor({
    documentObject = document,
    windowObject = window,
    hostElement,
    canvas,
    policy = new InteractionAppearancePolicy(),
    onPreview = () => {},
    onActivate = () => {},
  }) {
    if (!(hostElement instanceof HTMLElement)) throw new TypeError("ScopeRingPresenter requires host HTMLElement");
    if (!canvas) throw new TypeError("ScopeRingPresenter requires MolecularCanvas");
    if (typeof onPreview !== "function" || typeof onActivate !== "function") {
      throw new TypeError("ScopeRingPresenter callbacks must be functions");
    }
    this.#document = documentObject;
    this.#host = hostElement;
    this.#canvas = canvas;
    this.#policy = policy;
    this.#onPreview = onPreview;
    this.#onActivate = onActivate;
    this.#reducedMotion = Boolean(windowObject.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    this.#ringStyle = policy.scopeRing();
    this.#motion = policy.motion({ reducedMotion: this.#reducedMotion });
    this.#activeColor = policy.color(InteractionAppearanceToken.RING_ACTIVE_COLOR);
    this.#previewColor = policy.color(InteractionAppearanceToken.RING_PREVIEW_COLOR);
    this.#root.name = "provr:scope-ring-presenter";
    this.#root.userData.provrSpatialUi = true;
    this.#ringGroup.name = "provr:residue-centered-scope-ring";
    this.#root.add(this.#ringGroup);
    this.#buildVisuals();
    this.#buildA11yMirror();
    this.#canvas.spatialUiLayer.add(this.#root);
    this.#unsubscribeRender = this.#canvas.subscribeRender(({ camera }) => this.#update(camera));
    this.hide();
  }

  get root() { return this.#root; }

  setSelection({ anchor, anchorProvider = null, hierarchy, activeScope, previewScope = null }) {
    this.#assertActive();
    if (!anchor || !hierarchy) {
      this.hide();
      return;
    }
    if (anchorProvider != null && typeof anchorProvider !== "function") {
      throw new TypeError("anchorProvider must be a function");
    }
    this.#anchor = anchor;
    this.#anchorBuffer = anchor;
    this.#anchorProvider = anchorProvider;
    this.#lastAnchorError = null;
    this.#hierarchy = hierarchy;
    this.#activeScope = activeScope;
    this.#previewScope = previewScope;
    this.#visibleTarget = 1;
    this.#root.visible = true;
    this.#syncNodeStates();
    this.#syncA11y();
    this.#canvas.scheduleRender();
  }

  setPreviewScope(scope) {
    this.#assertActive();
    this.#previewScope = scope;
    this.#syncNodeStates();
    this.#syncA11y();
    this.#canvas.scheduleRender();
  }

  hide({ immediate = false } = {}) {
    if (this.#disposed) return;
    this.#visibleTarget = 0;
    if (immediate) {
      this.#visibility = 0;
      this.#root.visible = false;
    }
    this.#anchor = null;
    this.#anchorBuffer = null;
    this.#anchorProvider = null;
    this.#hierarchy = null;
    this.#activeScope = null;
    this.#previewScope = null;
    this.#syncNodeStates();
    this.#syncA11y();
    this.#canvas?.scheduleRender();
  }

  pickAt(clientX, clientY, camera, canvasElement) {
    this.#assertActive();
    if (this.#visibility < 0.55 || !this.#root.visible) return null;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const rect = canvasElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.#pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.#root.updateWorldMatrix(true, true);
    this.#raycaster.setFromCamera(this.#pointer, camera);
    const intersections = this.#raycaster.intersectObjects(
      [...this.#nodes.values()].map((record) => record.mesh),
      false,
    );
    const scope = intersections[0]?.object?.userData?.selectionScope ?? null;
    return scope ? Object.freeze({ kind: "scope", scope, intersection: intersections[0] }) : null;
  }

  resolveRayFromPose(pose) {
    this.#assertActive();
    if (!pose?.translation || !pose?.rotation) return null;
    const values = [...pose.translation, ...pose.rotation];
    if (!values.every(Number.isFinite)) return null;
    const origin = new THREE.Vector3(...pose.translation);
    const quaternion = new THREE.Quaternion(...pose.rotation);
    const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion).normalize();
    return this.resolveRay({ origin, direction });
  }

  resolveRay({ origin, direction }) {
    this.#assertActive();
    if (this.#visibility < 0.55 || !this.#root.visible) return null;
    if (!origin || !direction) return null;
    if (![origin.x, origin.y, origin.z, direction.x, direction.y, direction.z].every(Number.isFinite)) return null;
    this.#root.updateWorldMatrix(true, true);
    this.#raycaster.set(origin, direction);
    const intersections = this.#raycaster.intersectObjects(
      [...this.#nodes.values()].map((record) => record.mesh),
      false,
    );
    const intersection = intersections[0] ?? null;
    const scope = intersection?.object?.userData?.selectionScope ?? null;
    return scope ? Object.freeze({
      kind: "scope",
      scope,
      intersection,
      rayDistance: intersection.distance,
    }) : null;
  }

  diagnostics() {
    return Object.freeze({
      visible: this.#visibility > 0.01,
      visibility: this.#visibility,
      activeScope: this.#activeScope,
      previewScope: this.#previewScope,
      availableScopes: Object.freeze(SCOPE_ORDER.filter((scope) => Boolean(this.#hierarchy?.[scope]))),
      layer: "spatial_ui",
      inheritsWorkspaceScale: false,
      reducedMotion: this.#reducedMotion,
      dynamicAnchor: Boolean(this.#anchorProvider),
      lastAnchorError: this.#lastAnchorError,
      signature: "provr_residue_centered_scope_ring_v1",
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#abortController.abort();
    this.#unsubscribeRender?.();
    this.#unsubscribeRender = null;
    if (this.#root.parent) this.#root.parent.remove(this.#root);
    this.#root.traverse((object) => {
      object.geometry?.dispose?.();
      if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose?.());
      else object.material?.dispose?.();
    });
    for (const texture of this.#textures) texture.dispose();
    this.#textures.length = 0;
    this.#a11yRoot.remove();
    this.#root.clear();
    this.#nodes.clear();
    this.#disposed = true;
  }

  #buildVisuals() {
    const ringMaterial = new THREE.MeshBasicMaterial({
      color: this.#policy.color(InteractionAppearanceToken.RING_COLOR),
      transparent: true,
      opacity: 0.56,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(this.#ringStyle.radius, this.#ringStyle.tubeRadius, 8, 80),
      ringMaterial,
    );
    ring.raycast = () => {};
    ring.renderOrder = 2000;
    this.#ringGroup.add(ring);

    const angles = Object.freeze({
      [SelectionScopeKind.PROTEIN]: Math.PI * 5 / 6,
      [SelectionScopeKind.CHAIN]: Math.PI / 6,
      [SelectionScopeKind.RESIDUE]: -Math.PI / 2,
    });
    for (const scope of SCOPE_ORDER) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xf8fbfc,
        transparent: true,
        opacity: 0.94,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      const geometry = new THREE.ShapeGeometry(roundedRect(
        this.#ringStyle.nodeWidth,
        this.#ringStyle.nodeHeight,
        0.16,
      ));
      const mesh = new THREE.Mesh(geometry, material);
      const angle = angles[scope];
      mesh.position.set(
        Math.cos(angle) * this.#ringStyle.nodeOffsetRadius,
        Math.sin(angle) * this.#ringStyle.nodeOffsetRadius,
        0.035,
      );
      mesh.userData.selectionScope = scope;
      mesh.name = `provr:scope-node:${scope}`;
      mesh.renderOrder = 2002;
      const texture = createTextTexture(this.#document, SCOPE_LABEL[scope]);
      this.#textures.push(texture);
      const textMaterial = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
      const text = new THREE.Sprite(textMaterial);
      text.scale.set(this.#ringStyle.nodeWidth * 0.92, this.#ringStyle.nodeHeight * 0.72, 1);
      text.position.z = 0.02;
      text.raycast = () => {};
      mesh.add(text);
      this.#nodes.set(scope, Object.freeze({ mesh, material, text }));
      this.#ringGroup.add(mesh);
    }

    this.#connectorGeometry = new THREE.BufferGeometry();
    this.#connectorGeometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
    this.#connector = new THREE.Line(
      this.#connectorGeometry,
      new THREE.LineBasicMaterial({
        color: this.#policy.color(InteractionAppearanceToken.CONNECTOR_COLOR),
        transparent: true,
        opacity: 0.48,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.#connector.renderOrder = 1998;
    this.#connector.raycast = () => {};
    this.#root.add(this.#connector);

    this.#anchorMarker = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.16, 8, 40),
      new THREE.MeshBasicMaterial({
        color: this.#policy.color(InteractionAppearanceToken.RING_ACTIVE_COLOR),
        transparent: true,
        opacity: 0.82,
        depthTest: true,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.#anchorMarker.name = "provr:selected-residue-anchor";
    this.#anchorMarker.renderOrder = 1999;
    this.#anchorMarker.raycast = () => {};
    this.#root.add(this.#anchorMarker);
  }

  #buildA11yMirror() {
    this.#a11yRoot = this.#document.createElement("div");
    this.#a11yRoot.className = "scope-ring-a11y";
    this.#a11yRoot.dataset.spatialUi = "scope-ring-a11y";
    this.#a11yRoot.setAttribute("role", "radiogroup");
    this.#a11yRoot.setAttribute("aria-label", "Molecular selection scope");
    for (const scope of SCOPE_ORDER) {
      const button = this.#document.createElement("button");
      button.type = "button";
      button.dataset.scope = scope;
      button.setAttribute("role", "radio");
      button.textContent = SCOPE_LABEL[scope];
      button.addEventListener("focus", () => this.#onPreview(scope), { signal: this.#abortController.signal });
      button.addEventListener("blur", () => this.#onPreview(null), { signal: this.#abortController.signal });
      button.addEventListener("click", () => this.#onActivate(scope), { signal: this.#abortController.signal });
      this.#a11yRoot.append(button);
    }
    this.#host.append(this.#a11yRoot);
  }

  #syncA11y() {
    this.#a11yRoot.hidden = this.#visibleTarget === 0;
    for (const button of this.#a11yRoot.querySelectorAll("button[data-scope]")) {
      const scope = button.dataset.scope;
      button.disabled = !this.#hierarchy?.[scope];
      button.setAttribute("aria-checked", String(this.#activeScope === scope));
    }
  }

  #syncNodeStates() {
    for (const [scope, record] of this.#nodes) {
      const available = Boolean(this.#hierarchy?.[scope]);
      record.mesh.visible = available;
      const preview = this.#previewScope === scope;
      const active = this.#activeScope === scope;
      record.material.color.copy(preview ? this.#previewColor : active ? this.#activeColor : this.#idleColor);
      record.material.opacity = preview ? 1 : active ? 0.98 : 0.92;
      const scale = preview ? this.#ringStyle.nodeHoverScale : active ? 1.035 : 1;
      record.mesh.scale.setScalar(scale);
    }
  }

  #update(camera) {
    if (this.#disposed) return;
    const now = performance.now();
    const delta = Math.max(0, Math.min(80, now - this.#lastTick));
    this.#lastTick = now;
    const duration = this.#visibleTarget > this.#visibility
      ? this.#motion.ringOpenMs
      : this.#motion.ringCloseMs;
    if (duration === 0) this.#visibility = this.#visibleTarget;
    else {
      const step = delta / duration;
      this.#visibility += Math.sign(this.#visibleTarget - this.#visibility) * Math.min(Math.abs(this.#visibleTarget - this.#visibility), step);
    }
    if (this.#anchorProvider) {
      try {
        const resolved = this.#anchorProvider(this.#anchorBuffer);
        if (resolved) this.#anchorBuffer = resolved;
        this.#anchor = resolved;
        this.#lastAnchorError = null;
      } catch (error) {
        this.#lastAnchorError = error instanceof Error ? error.message : String(error);
        this.#anchor = null;
      }
    }
    if (this.#visibility <= 0.001 || !this.#anchor?.worldPosition || !finiteVector(this.#anchor.worldPosition)) {
      this.#root.visible = false;
      return;
    }
    this.#root.visible = true;
    const anchor = this.#anchor.worldPosition;
    this.#toCamera.copy(camera.position).sub(anchor);
    if (this.#toCamera.lengthSq() < 1e-12) this.#toCamera.set(0, 0, 1);
    else this.#toCamera.normalize();
    this.#right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.#up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this.#center.copy(anchor)
      .addScaledVector(this.#toCamera, this.#ringStyle.anchorForwardOffset)
      .addScaledVector(this.#right, this.#ringStyle.anchorRightOffset)
      .addScaledVector(this.#up, this.#ringStyle.anchorUpOffset);
    const distance = Math.max(0.1, this.#center.distanceTo(camera.position));
    const baseScale = THREE.MathUtils.clamp(
      distance * this.#ringStyle.worldAngularScale,
      this.#ringStyle.minWorldScale,
      this.#ringStyle.maxWorldScale,
    );
    const eased = this.#visibility * this.#visibility * (3 - 2 * this.#visibility);
    this.#ringGroup.position.copy(this.#center);
    this.#ringGroup.quaternion.copy(camera.quaternion);
    this.#ringGroup.scale.setScalar(baseScale * Math.max(0.001, eased));
    this.#anchorMarker.position.copy(anchor);
    this.#anchorMarker.quaternion.copy(camera.quaternion);
    this.#anchorMarker.scale.setScalar(baseScale * this.#ringStyle.selectedAnchorRadius * Math.max(0.001, eased));
    const positions = this.#connectorGeometry.getAttribute("position");
    positions.setXYZ(0, anchor.x, anchor.y, anchor.z);
    positions.setXYZ(1, this.#center.x, this.#center.y, this.#center.z);
    positions.needsUpdate = true;
    this.#connector.material.opacity = 0.48 * eased;
    this.#anchorMarker.material.opacity = 0.82 * eased;
    if (Math.abs(this.#visibleTarget - this.#visibility) > 0.001) {
      this.#canvas.scheduleRender();
    }
  }

  #assertActive() {
    if (this.#disposed) throw new Error("ScopeRingPresenter is disposed");
  }
}
