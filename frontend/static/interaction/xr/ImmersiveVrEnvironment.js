import * as THREE from "three";
import { ImmersiveSceneStyle } from "../../representation/high-fidelity/color/MolecularColorSystem.js";

const VERTEX_SHADER = `
  varying vec3 vDirection;
  void main() {
    vDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  uniform vec3 upperColor;
  uniform vec3 middleColor;
  uniform vec3 lowerColor;
  varying vec3 vDirection;
  void main() {
    float vertical = clamp(vDirection.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 lowerBlend = mix(lowerColor, middleColor, smoothstep(0.0, 0.58, vertical));
    vec3 color = mix(lowerBlend, upperColor, smoothstep(0.52, 1.0, vertical));
    gl_FragColor = vec4(color, 1.0);
  }
`;

/** Continuous, boundary-free immersive backdrop. local-floor remains a coordinate reference only. */
export class ImmersiveVrEnvironment {
  #scene;
  #root = new THREE.Group();
  #disposed = false;

  constructor({ scene }) {
    if (!scene) throw new TypeError("ImmersiveVrEnvironment requires a scene");
    this.#scene = scene;
    this.#root.name = "provr:immersive-environment";

    const geometry = new THREE.SphereGeometry(28, 48, 32);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        upperColor: { value: new THREE.Color(ImmersiveSceneStyle.environmentUpper) },
        middleColor: { value: new THREE.Color(ImmersiveSceneStyle.environmentMiddle) },
        lowerColor: { value: new THREE.Color(ImmersiveSceneStyle.environmentLower) },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: false,
    });
    const backdrop = new THREE.Mesh(geometry, material);
    backdrop.name = "provr:immersive-continuous-backdrop";
    backdrop.frustumCulled = false;
    backdrop.renderOrder = -10000;
    this.#root.add(backdrop);
    this.#root.visible = false;
    scene.add(this.#root);
  }

  setVisible(visible) { this.#root.visible = Boolean(visible); }

  dispose() {
    if (this.#disposed) return;
    if (this.#root.parent) this.#root.parent.remove(this.#root);
    this.#root.traverse((object) => {
      object.geometry?.dispose?.();
      if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose?.());
      else object.material?.dispose?.();
    });
    this.#root.clear();
    this.#disposed = true;
  }
}
