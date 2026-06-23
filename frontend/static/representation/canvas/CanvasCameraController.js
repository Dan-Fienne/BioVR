import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** Desktop camera/navigation owner. */
export class CanvasCameraController {
  #controls;
  #onChange;
  #disposed = false;

  constructor({ camera, domElement, onChange }) {
    this.#onChange = onChange;
    this.#controls = new OrbitControls(camera, domElement);
    this.#controls.enableDamping = true;
    this.#controls.dampingFactor = 0.08;
    this.#controls.minDistance = 2;
    this.#controls.maxDistance = 800;
    this.#controls.addEventListener("change", this.#onChange);
  }

  update() { this.#controls.update(); }
  setEnabled(enabled) { this.#controls.enabled = Boolean(enabled); }
  focus(bounds, camera) {
    if (!bounds || bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 1);
    const distance = radius / Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const direction = new THREE.Vector3(0.65, 0.45, 1).normalize();
    camera.position.copy(center).addScaledVector(direction, distance * 1.35);
    camera.near = Math.max(distance / 1000, 0.01);
    camera.far = Math.max(distance * 100, 1000);
    camera.updateProjectionMatrix();
    this.#controls.target.copy(center);
    this.#controls.update();
  }

  dispose() {
    if (this.#disposed) return;
    this.#controls.removeEventListener("change", this.#onChange);
    this.#controls.dispose(); this.#disposed = true;
  }
}
