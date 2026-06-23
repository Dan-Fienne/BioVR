import * as THREE from "three";
import { ImmersiveSceneStyle } from "../../representation/high-fidelity/color/MolecularColorSystem.js";
import { WholeStructureTargetMode } from "../targeting/WholeStructureTargetResolver.js";

const RESET_BUTTON_INDEX = 4;
const CANCEL_BUTTON_INDEX = 5;
const IDLE_RAY_LENGTH_METERS = 0.46;
const MIN_RAY_LENGTH_METERS = 0.035;

function createTargetRay() {
  const geometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -1),
  ]);
  const material = new THREE.LineBasicMaterial({
    color: ImmersiveSceneStyle.controllerRayIdle,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    toneMapped: false,
  });
  const line = new THREE.Line(geometry, material);
  line.name = "provr:xr-target-ray";
  line.scale.z = IDLE_RAY_LENGTH_METERS;
  line.visible = false;
  line.frustumCulled = false;
  return line;
}

function createTargetReticle() {
  const geometry = new THREE.RingGeometry(0.012, 0.019, 48);
  const material = new THREE.MeshBasicMaterial({
    color: ImmersiveSceneStyle.controllerReticle,
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const reticle = new THREE.Mesh(geometry, material);
  reticle.name = "provr:xr-target-reticle";
  reticle.visible = false;
  reticle.frustumCulled = false;
  return reticle;
}

function createGripMarker() {
  const geometry = new THREE.IcosahedronGeometry(0.018, 1);
  const material = new THREE.MeshStandardMaterial({
    color: ImmersiveSceneStyle.controllerGripIdle,
    roughness: 0.48,
    metalness: 0.06,
    transparent: true,
    opacity: 0.82,
  });
  const marker = new THREE.Mesh(geometry, material);
  marker.name = "provr:xr-grip-marker";
  marker.visible = false;
  return marker;
}

function objectPose(object) {
  if (!object?.visible) return null;
  object.updateWorldMatrix(true, false);
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  object.matrixWorld.decompose(position, quaternion, scale);
  if (![position.x, position.y, position.z, quaternion.x, quaternion.y, quaternion.z, quaternion.w]
    .every(Number.isFinite)) return null;
  return Object.freeze({
    translation: Object.freeze(position.toArray()),
    rotation: Object.freeze(quaternion.toArray()),
  });
}

function normalizedFeedback(value) {
  if (!value?.targeted) {
    return Object.freeze({ targeted: false, mode: null, rayDistance: null });
  }
  const rayDistance = Number(value.rayDistance);
  return Object.freeze({
    targeted: true,
    mode: value.mode ?? null,
    rayDistance: Number.isFinite(rayDistance) && rayDistance > 0 ? rayDistance : null,
  });
}

/** Three.js/WebXR adapter that exposes stable device-independent controller poses and feedback. */
export class XrControllerInput {
  #renderer;
  #scene;
  #index;
  #controller;
  #grip;
  #ray;
  #reticle;
  #marker;
  #inputSource = null;
  #onGrabStart;
  #onGrabEnd;
  #onPrimarySelect;
  #onDisconnect;
  #resetPressed = false;
  #cancelPressed = false;
  #targetFeedback = normalizedFeedback(null);
  #disposed = false;

  constructor({ renderer, scene, index, onGrabStart, onGrabEnd, onPrimarySelect = () => {}, onDisconnect }) {
    if (!renderer?.xr || !scene) throw new TypeError("XrControllerInput requires renderer.xr and scene");
    if (!Number.isInteger(index) || index < 0 || index > 7) throw new RangeError("XR controller index is invalid");
    if (![onGrabStart, onGrabEnd, onPrimarySelect, onDisconnect].every((callback) => typeof callback === "function")) {
      throw new TypeError("XrControllerInput callbacks must be functions");
    }
    this.#renderer = renderer;
    this.#scene = scene;
    this.#index = index;
    this.#onGrabStart = onGrabStart;
    this.#onGrabEnd = onGrabEnd;
    this.#onPrimarySelect = onPrimarySelect;
    this.#onDisconnect = onDisconnect;
    this.#controller = renderer.xr.getController(index);
    this.#grip = renderer.xr.getControllerGrip(index);
    this.#controller.name = `provr:xr-controller-ray:${index}`;
    this.#grip.name = `provr:xr-controller-grip:${index}`;
    this.#ray = createTargetRay();
    this.#reticle = createTargetReticle();
    this.#marker = createGripMarker();
    this.#controller.add(this.#ray, this.#reticle);
    this.#grip.add(this.#marker);
    this.#controller.addEventListener("connected", this.#handleConnected);
    this.#controller.addEventListener("disconnected", this.#handleDisconnected);
    this.#controller.addEventListener("squeezestart", this.#handleGrabStart);
    this.#controller.addEventListener("squeezeend", this.#handleGrabEnd);
    this.#controller.addEventListener("selectstart", this.#handlePrimarySelect);
    scene.add(this.#controller, this.#grip);
  }

  get id() {
    const handedness = this.#inputSource?.handedness;
    return handedness && handedness !== "none" ? handedness : `controller-${this.#index}`;
  }

  get connected() { return this.#inputSource != null; }
  get grabbed() { return Boolean(this.#marker.userData.provrGrabbed); }
  get inputSource() { return this.#inputSource; }

  gripPose() { return objectPose(this.#grip) ?? objectPose(this.#controller); }
  targetRayPose() { return objectPose(this.#controller); }

  setTargetFeedback(feedback) {
    this.#targetFeedback = normalizedFeedback(feedback);
    const active = this.#targetFeedback.targeted;
    const rayHit = active
      && this.#targetFeedback.mode === WholeStructureTargetMode.RAY
      && this.#targetFeedback.rayDistance != null;
    const rayLength = rayHit
      ? Math.max(this.#targetFeedback.rayDistance, MIN_RAY_LENGTH_METERS)
      : IDLE_RAY_LENGTH_METERS;

    this.#ray.scale.z = rayLength;
    this.#ray.material.color.setHex(active
      ? ImmersiveSceneStyle.controllerRayTarget
      : ImmersiveSceneStyle.controllerRayIdle);
    this.#ray.material.opacity = active ? 0.94 : 0.42;
    this.#marker.material.color.setHex(active
      ? ImmersiveSceneStyle.controllerGripTarget
      : ImmersiveSceneStyle.controllerGripIdle);
    this.#marker.material.opacity = active ? 1 : 0.82;
    this.#marker.scale.setScalar(active ? 1.16 : 1);

    this.#reticle.visible = this.connected && !this.grabbed && rayHit;
    if (rayHit) this.#reticle.position.set(0, 0, -Math.max(rayLength - 0.003, MIN_RAY_LENGTH_METERS));
    this.#ray.visible = this.connected && !this.grabbed;
  }

  setGrabbed(grabbed) {
    const active = Boolean(grabbed);
    this.#marker.userData.provrGrabbed = active;
    this.#marker.scale.setScalar(active ? 1.5 : (this.#targetFeedback.targeted ? 1.16 : 1));
    this.#ray.visible = this.connected && !active;
    this.#reticle.visible = this.connected
      && !active
      && this.#targetFeedback.targeted
      && this.#targetFeedback.mode === WholeStructureTargetMode.RAY
      && this.#targetFeedback.rayDistance != null;
  }

  pollResetIntent() {
    const buttons = this.#inputSource?.gamepad?.buttons;
    const pressed = Boolean(buttons?.[RESET_BUTTON_INDEX]?.pressed);
    const activated = pressed && !this.#resetPressed;
    this.#resetPressed = pressed;
    return activated;
  }

  pollCancelIntent() {
    const buttons = this.#inputSource?.gamepad?.buttons;
    const pressed = Boolean(buttons?.[CANCEL_BUTTON_INDEX]?.pressed);
    const activated = pressed && !this.#cancelPressed;
    this.#cancelPressed = pressed;
    return activated;
  }

  pulse(intensity = 0.22, durationMs = 36) {
    const gamepad = this.#inputSource?.gamepad;
    const actuator = gamepad?.hapticActuators?.[0] ?? gamepad?.vibrationActuator ?? null;
    try {
      if (typeof actuator?.pulse === "function") {
        void actuator.pulse(intensity, durationMs);
      } else if (typeof actuator?.playEffect === "function") {
        void actuator.playEffect("dual-rumble", {
          duration: durationMs,
          strongMagnitude: intensity,
          weakMagnitude: intensity * 0.6,
        });
      }
    } catch { /* haptics are optional feedback */ }
  }

  dispose() {
    if (this.#disposed) return;
    this.#controller.removeEventListener("connected", this.#handleConnected);
    this.#controller.removeEventListener("disconnected", this.#handleDisconnected);
    this.#controller.removeEventListener("squeezestart", this.#handleGrabStart);
    this.#controller.removeEventListener("squeezeend", this.#handleGrabEnd);
    this.#controller.removeEventListener("selectstart", this.#handlePrimarySelect);
    this.#controller.remove(this.#ray, this.#reticle);
    this.#grip.remove(this.#marker);
    this.#scene.remove(this.#controller, this.#grip);
    this.#ray.geometry.dispose();
    this.#ray.material.dispose();
    this.#reticle.geometry.dispose();
    this.#reticle.material.dispose();
    this.#marker.geometry.dispose();
    this.#marker.material.dispose();
    this.#inputSource = null;
    this.#disposed = true;
  }

  #handleConnected = (event) => {
    this.#inputSource = event.data ?? null;
    this.#controller.visible = true;
    this.#grip.visible = true;
    this.#marker.visible = true;
    this.#resetPressed = false;
    this.#cancelPressed = false;
    this.setTargetFeedback(null);
  };

  #handleDisconnected = () => {
    const id = this.id;
    this.setGrabbed(false);
    this.#inputSource = null;
    this.#controller.visible = false;
    this.#grip.visible = false;
    this.#ray.visible = false;
    this.#reticle.visible = false;
    this.#marker.visible = false;
    this.#resetPressed = false;
    this.#cancelPressed = false;
    this.#targetFeedback = normalizedFeedback(null);
    this.#onDisconnect(this, id);
  };

  #handleGrabStart = () => { this.#onGrabStart(this); };
  #handleGrabEnd = () => { this.#onGrabEnd(this); };
  #handlePrimarySelect = () => { this.#onPrimarySelect(this); };
}
