import * as THREE from "three";

function finitePoseRay(pose) {
  if (!pose?.translation || !pose?.rotation) return null;
  const values = [...pose.translation, ...pose.rotation];
  if (!values.every(Number.isFinite)) return null;
  const origin = new THREE.Vector3(...pose.translation);
  const quaternion = new THREE.Quaternion(...pose.rotation);
  const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion).normalize();
  if (![origin.x, origin.y, origin.z, direction.x, direction.y, direction.z].every(Number.isFinite)) return null;
  return Object.freeze({ origin, direction });
}

/**
 * Converts an XR controller ray into the same semantic PickRegistry hit shape
 * used by desktop picking. It does not own selection state and never guesses
 * residue identity outside the shared PickRegistry / MolecularTargetResolver path.
 */
export class XrMolecularTargetRaycaster {
  #pickRoot;
  #pickRegistry;
  #raycaster = new THREE.Raycaster();

  constructor({ pickRoot, pickRegistry }) {
    if (!pickRoot?.isObject3D) throw new TypeError("XrMolecularTargetRaycaster requires a Three.js pick root");
    if (!pickRegistry) throw new TypeError("XrMolecularTargetRaycaster requires PickRegistry");
    this.#pickRoot = pickRoot;
    this.#pickRegistry = pickRegistry;
    this.#raycaster.near = 0.01;
    this.#raycaster.far = 12;
  }

  resolveFromPose(pose) {
    const ray = finitePoseRay(pose);
    if (!ray) return null;
    return this.resolveRay(ray);
  }

  resolveRay({ origin, direction }) {
    if (!origin || !direction) return null;
    this.#pickRoot.updateWorldMatrix(true, true);
    this.#raycaster.set(origin, direction);
    const intersections = this.#raycaster.intersectObject(this.#pickRoot, true);
    for (const intersection of intersections) {
      const target = this.#pickRegistry.resolve(intersection);
      if (!target) continue;
      return Object.freeze({
        kind: "molecular-pick",
        target,
        intersection,
        rayDistance: intersection.distance,
      });
    }
    return null;
  }
}
