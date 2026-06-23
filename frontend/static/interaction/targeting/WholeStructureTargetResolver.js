import * as THREE from "three";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";

export const WholeStructureTargetMode = Object.freeze({
  RAY: "ray",
  NEAR: "near",
  GRABBED: "grabbed",
});

const DEFAULT_MAX_RAY_DISTANCE = 3.2;
const DEFAULT_NEAR_MARGIN = 0.18;
const DEFAULT_RAY_MARGIN = 0.07;

function subtract(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function vectorLength(vector) { return Math.hypot(...vector); }
function normalize(vector) {
  const magnitude = vectorLength(vector);
  return magnitude > 1e-9 ? vector.map((value) => value / magnitude) : [0, 0, -1];
}
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

function forwardFromPose(pose) {
  const rotation = RigidTransform3D.from({ rotation: pose.rotation });
  const point = rotation.applyToPoint([0, 0, -1]);
  return normalize([point.x, point.y, point.z]);
}

function raySphereEntryDistance(origin, direction, sphere, margin) {
  const toCenter = subtract(sphere.center, origin);
  const projection = dot(toCenter, direction);
  const radius = sphere.radius + margin;
  const perpendicularSquared = dot(toCenter, toCenter) - projection * projection;
  const radiusSquared = radius * radius;
  if (perpendicularSquared > radiusSquared) return null;
  const halfChord = Math.sqrt(Math.max(radiusSquared - perpendicularSquared, 0));
  const entry = projection - halfChord;
  const exit = projection + halfChord;
  if (exit < 0) return null;
  return Math.max(entry, 0);
}

function effectivelyVisible(object, root) {
  let current = object;
  while (current) {
    if (current.visible === false) return false;
    if (current === root) return true;
    current = current.parent;
  }
  return false;
}

function miss() {
  return Object.freeze({
    targeted: false,
    mode: null,
    rayDistance: null,
    hitPoint: null,
  });
}

/**
 * Resolves whether an XR controller has acquired the complete molecular stage.
 * Authoritative molecular bounds provide the broad phase; visible molecular
 * geometry provides the exact ray endpoint shown to the user.
 */
export class WholeStructureTargetResolver {
  #targetRoot;
  #raycaster = new THREE.Raycaster();
  #maxRayDistance;
  #nearMargin;
  #rayMargin;

  constructor({
    targetRoot,
    maxRayDistance = DEFAULT_MAX_RAY_DISTANCE,
    nearMargin = DEFAULT_NEAR_MARGIN,
    rayMargin = DEFAULT_RAY_MARGIN,
  }) {
    if (!(targetRoot instanceof THREE.Object3D)) {
      throw new TypeError("WholeStructureTargetResolver requires a molecular stage Object3D");
    }
    for (const [name, value] of Object.entries({ maxRayDistance, nearMargin, rayMargin })) {
      if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be a non-negative finite number`);
    }
    this.#targetRoot = targetRoot;
    this.#maxRayDistance = maxRayDistance;
    this.#nearMargin = nearMargin;
    this.#rayMargin = rayMargin;
  }

  resolve({ gripPose = null, rayPose = null, sphere }) {
    if (!sphere || !Array.isArray(sphere.center) || !Number.isFinite(sphere.radius)) {
      throw new TypeError("Whole-structure targeting requires a finite target sphere");
    }

    if (gripPose) {
      const gripDistance = vectorLength(subtract(gripPose.translation, sphere.center));
      if (gripDistance <= sphere.radius + this.#nearMargin) {
        return Object.freeze({
          targeted: true,
          mode: WholeStructureTargetMode.NEAR,
          rayDistance: null,
          hitPoint: null,
        });
      }
    }

    if (!rayPose) return miss();
    const origin = rayPose.translation;
    const direction = forwardFromPose(rayPose);
    const sphereEntry = raySphereEntryDistance(origin, direction, sphere, this.#rayMargin);
    if (sphereEntry == null || sphereEntry > this.#maxRayDistance) return miss();

    this.#targetRoot.updateWorldMatrix(true, true);
    this.#raycaster.near = 0;
    this.#raycaster.far = this.#maxRayDistance;
    this.#raycaster.set(
      new THREE.Vector3().fromArray(origin),
      new THREE.Vector3().fromArray(direction),
    );
    const intersection = this.#raycaster.intersectObject(this.#targetRoot, true)
      .find((candidate) => effectivelyVisible(candidate.object, this.#targetRoot));
    if (!intersection || !Number.isFinite(intersection.distance)) return miss();

    return Object.freeze({
      targeted: true,
      mode: WholeStructureTargetMode.RAY,
      rayDistance: intersection.distance,
      hitPoint: Object.freeze(intersection.point.toArray()),
    });
  }
}
