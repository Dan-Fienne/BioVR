import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";

const EPSILON = 1e-9;
const MIN_STABLE_TWO_HAND_DISTANCE = 0.055;

function finiteArray(value, length, label) {
  const normalized = Array.from(value ?? [], Number);
  if (normalized.length !== length || normalized.some((item) => !Number.isFinite(item))) {
    throw new TypeError(`${label} must contain exactly ${length} finite numbers`);
  }
  return normalized;
}

function pose(value, label = "input pose") {
  if (!value || typeof value !== "object") throw new TypeError(`${label} is required`);
  return RigidTransform3D.from({
    translation: finiteArray(value.translation, 3, `${label} translation`),
    rotation: finiteArray(value.rotation, 4, `${label} rotation`),
  });
}

function stageSnapshot(value) {
  if (!value || typeof value !== "object") throw new TypeError("Molecular stage snapshot is required");
  const scale = Number(value.scale);
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("Molecular stage scale must be positive");
  return Object.freeze({
    pose: RigidTransform3D.from({ translation: value.translation, rotation: value.rotation }),
    scale,
  });
}

function midpoint(a, b) {
  return [
    (a[0] + b[0]) * 0.5,
    (a[1] + b[1]) * 0.5,
    (a[2] + b[2]) * 0.5,
  ];
}

function subtract(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function multiply(vector, scalar) { return vector.map((value) => value * scalar); }
function length(vector) { return Math.hypot(...vector); }
function normalize(vector) {
  const vectorLength = length(vector);
  return vectorLength > EPSILON ? multiply(vector, 1 / vectorLength) : [1, 0, 0];
}
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalizeQuaternion(value) {
  const [x, y, z, w] = value;
  const quaternionLength = Math.hypot(x, y, z, w);
  if (quaternionLength < EPSILON) return [0, 0, 0, 1];
  return [x / quaternionLength, y / quaternionLength, z / quaternionLength, w / quaternionLength];
}

function quaternionFromUnitVectors(fromValue, toValue) {
  const from = normalize(fromValue);
  const to = normalize(toValue);
  const product = dot(from, to);
  if (product < -1 + 1e-7) {
    const axis = Math.abs(from[0]) < 0.8
      ? normalize(cross(from, [1, 0, 0]))
      : normalize(cross(from, [0, 1, 0]));
    return [axis[0], axis[1], axis[2], 0];
  }
  const axis = cross(from, to);
  return normalizeQuaternion([axis[0], axis[1], axis[2], 1 + product]);
}

function rotateVector(vector, rotation) {
  return RigidTransform3D.from({ rotation }).applyToPoint(vector);
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

/**
 * Transient, device-independent whole-stage grab calculation.
 * It owns gesture baselines only; MolecularStageState remains the authoritative view state.
 */
export class MolecularStageGestureSession {
  #sources = new Map();
  #baseline = null;
  #minimumScale;
  #maximumScale;

  constructor({ minimumScale = 0.00001, maximumScale = 0.5 } = {}) {
    this.setScaleRange({ minimum: minimumScale, maximum: maximumScale });
  }

  get active() { return this.#sources.size > 0; }
  get sourceCount() { return this.#sources.size; }
  get mode() { return this.#sources.size >= 2 ? "two_hand" : this.#sources.size === 1 ? "one_hand" : "idle"; }

  setScaleRange({ minimum, maximum }) {
    const min = Number(minimum);
    const max = Number(maximum);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max < min) {
      throw new RangeError("Molecular stage gesture scale range is invalid");
    }
    this.#minimumScale = min;
    this.#maximumScale = max;
  }

  begin(sourceId, inputPose, currentStage) {
    const key = String(sourceId);
    if (!key) throw new TypeError("Molecular stage grab sourceId is required");
    this.#sources.set(key, pose(inputPose));
    this.#rebase(currentStage);
    return this.snapshot();
  }

  update(sourcePoses) {
    if (!sourcePoses || typeof sourcePoses[Symbol.iterator] !== "function") {
      throw new TypeError("Molecular stage grab updates require an iterable of source poses");
    }
    for (const [sourceId, inputPose] of sourcePoses) {
      const key = String(sourceId);
      if (!this.#sources.has(key)) continue;
      this.#sources.set(key, pose(inputPose));
    }
    if (!this.#baseline || this.#sources.size === 0) return null;
    return this.#sources.size >= 2 ? this.#updateTwoHand() : this.#updateOneHand();
  }

  end(sourceId, currentStage) {
    const removed = this.#sources.delete(String(sourceId));
    if (!removed) return this.snapshot();
    if (this.#sources.size > 0) this.#rebase(currentStage);
    else this.#baseline = null;
    return this.snapshot();
  }

  cancel() {
    this.#sources.clear();
    this.#baseline = null;
  }

  snapshot() {
    return Object.freeze({
      active: this.active,
      mode: this.mode,
      sourceCount: this.#sources.size,
      sources: Object.freeze([...this.#sources.keys()]),
      minimumScale: this.#minimumScale,
      maximumScale: this.#maximumScale,
    });
  }

  #rebase(currentStage) {
    const stage = stageSnapshot(currentStage);
    const entries = [...this.#sources.entries()].slice(0, 2);
    if (entries.length === 1) {
      this.#baseline = Object.freeze({
        mode: "one_hand",
        sourceId: entries[0][0],
        inputPose: entries[0][1],
        stage,
      });
      return;
    }
    const first = entries[0];
    const second = entries[1];
    const firstTranslation = Array.from(first[1].translation);
    const secondTranslation = Array.from(second[1].translation);
    const vector = subtract(secondTranslation, firstTranslation);
    this.#baseline = Object.freeze({
      mode: "two_hand",
      sourceIds: Object.freeze([first[0], second[0]]),
      midpoint: Object.freeze(midpoint(firstTranslation, secondTranslation)),
      vector: Object.freeze(vector),
      distance: length(vector),
      stage,
    });
  }

  #updateOneHand() {
    const baseline = this.#baseline;
    const current = this.#sources.get(baseline.sourceId);
    if (!current) return null;
    const delta = current.multiply(baseline.inputPose.inverse());
    const result = delta.multiply(baseline.stage.pose);
    return Object.freeze({
      translation: Object.freeze(Array.from(result.translation)),
      rotation: Object.freeze(Array.from(result.rotation)),
      scale: baseline.stage.scale,
    });
  }

  #updateTwoHand() {
    const baseline = this.#baseline;
    const first = this.#sources.get(baseline.sourceIds[0]);
    const second = this.#sources.get(baseline.sourceIds[1]);
    if (!first || !second) return null;
    const firstTranslation = Array.from(first.translation);
    const secondTranslation = Array.from(second.translation);
    const currentMidpoint = midpoint(firstTranslation, secondTranslation);
    const currentVector = subtract(secondTranslation, firstTranslation);
    const currentDistance = length(currentVector);
    const stable = baseline.distance >= MIN_STABLE_TWO_HAND_DISTANCE
      && currentDistance >= MIN_STABLE_TWO_HAND_DISTANCE;
    const rawScaleFactor = stable ? currentDistance / baseline.distance : 1;
    const nextScale = clamp(
      baseline.stage.scale * rawScaleFactor,
      this.#minimumScale,
      this.#maximumScale,
    );
    const appliedScaleFactor = nextScale / baseline.stage.scale;
    const rotationDelta = stable
      ? quaternionFromUnitVectors(baseline.vector, currentVector)
      : [0, 0, 0, 1];
    const rotationTransform = RigidTransform3D.from({ rotation: rotationDelta });
    const nextRotation = rotationTransform.multiply(baseline.stage.pose).rotation;
    const stageOffset = subtract(Array.from(baseline.stage.pose.translation), baseline.midpoint);
    const rotatedOffsetPoint = rotateVector(multiply(stageOffset, appliedScaleFactor), rotationDelta);
    const nextTranslation = add(currentMidpoint, [
      rotatedOffsetPoint.x,
      rotatedOffsetPoint.y,
      rotatedOffsetPoint.z,
    ]);
    return Object.freeze({
      translation: Object.freeze(nextTranslation),
      rotation: Object.freeze(Array.from(nextRotation)),
      scale: nextScale,
    });
  }
}
