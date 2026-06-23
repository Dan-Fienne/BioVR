const EPSILON = 1e-9;
const DEFAULT_TARGET_EXTENT_METERS = 0.58;
const DEFAULT_DISTANCE_METERS = 0.88;
const DEFAULT_VERTICAL_OFFSET_METERS = -0.12;
const MIN_INITIAL_SCALE = 0.00008;
const MAX_INITIAL_SCALE = 0.06;
const MIN_VIEW_FACTOR = 0.22;
const MAX_VIEW_FACTOR = 7.5;
const ABSOLUTE_MIN_SCALE = 0.00001;
const ABSOLUTE_MAX_SCALE = 0.5;

function finiteArray(value, length, label) {
  const normalized = Array.from(value ?? [], Number);
  if (normalized.length !== length || normalized.some((item) => !Number.isFinite(item))) {
    throw new TypeError(`${label} must contain exactly ${length} finite numbers`);
  }
  return normalized;
}

function normalizeQuaternion(value) {
  const [x, y, z, w] = finiteArray(value, 4, "viewer rotation");
  const length = Math.hypot(x, y, z, w);
  if (length < EPSILON) throw new RangeError("viewer rotation must have non-zero length");
  return [x / length, y / length, z / length, w / length];
}

function rotateVector([x, y, z], [qx, qy, qz, qw]) {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    x + qw * tx + (qy * tz - qz * ty),
    y + qw * ty + (qz * tx - qx * tz),
    z + qw * tz + (qx * ty - qy * tx),
  ];
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function positiveFinite(value, fallback, label) {
  const normalized = value == null ? fallback : Number(value);
  if (!Number.isFinite(normalized) || normalized <= 0) {
    throw new RangeError(`${label} must be a positive finite number`);
  }
  return normalized;
}

/**
 * Computes a comfortable, view-only molecular-stage transform relative to the current viewer.
 * Scientific coordinates remain in Ångström; the returned scale maps them into WebXR meters.
 */
export function frameMolecularStageForViewer({
  bounds,
  viewerPose,
  targetExtentMeters = DEFAULT_TARGET_EXTENT_METERS,
  distanceMeters = DEFAULT_DISTANCE_METERS,
  verticalOffsetMeters = DEFAULT_VERTICAL_OFFSET_METERS,
} = {}) {
  if (!bounds || typeof bounds !== "object") throw new TypeError("Molecular bounds are required");
  const center = finiteArray(bounds.center, 3, "molecular bounds center");
  const maxExtent = positiveFinite(bounds.maxExtent, null, "molecular bounds maxExtent");
  if (!viewerPose || typeof viewerPose !== "object") throw new TypeError("Viewer pose is required");
  const viewerTranslation = finiteArray(viewerPose.translation, 3, "viewer translation");
  const viewerRotation = normalizeQuaternion(viewerPose.rotation);
  const targetExtent = positiveFinite(targetExtentMeters, DEFAULT_TARGET_EXTENT_METERS, "target extent");
  const distance = positiveFinite(distanceMeters, DEFAULT_DISTANCE_METERS, "viewer distance");
  const verticalOffset = Number(verticalOffsetMeters);
  if (!Number.isFinite(verticalOffset) || Math.abs(verticalOffset) > 3) {
    throw new RangeError("viewer vertical offset must be a finite value within three meters");
  }

  const rawForward = rotateVector([0, 0, -1], viewerRotation);
  const horizontalLength = Math.hypot(rawForward[0], rawForward[2]);
  const forward = horizontalLength > EPSILON
    ? [rawForward[0] / horizontalLength, 0, rawForward[2] / horizontalLength]
    : [0, 0, -1];
  const scale = clamp(targetExtent / maxExtent, MIN_INITIAL_SCALE, MAX_INITIAL_SCALE);
  const targetCenter = [
    viewerTranslation[0] + forward[0] * distance,
    viewerTranslation[1] + verticalOffset,
    viewerTranslation[2] + forward[2] * distance,
  ];
  const translation = [
    targetCenter[0] - center[0] * scale,
    targetCenter[1] - center[1] * scale,
    targetCenter[2] - center[2] * scale,
  ];
  const minimumScale = clamp(scale * MIN_VIEW_FACTOR, ABSOLUTE_MIN_SCALE, ABSOLUTE_MAX_SCALE);
  const maximumScale = clamp(scale * MAX_VIEW_FACTOR, minimumScale, ABSOLUTE_MAX_SCALE);

  return Object.freeze({
    transform: Object.freeze({
      translation: Object.freeze(translation),
      rotation: Object.freeze([0, 0, 0, 1]),
      scale,
    }),
    scaleRange: Object.freeze({ minimum: minimumScale, maximum: maximumScale }),
    targetCenter: Object.freeze(targetCenter),
    targetExtentMeters: maxExtent * scale,
  });
}
