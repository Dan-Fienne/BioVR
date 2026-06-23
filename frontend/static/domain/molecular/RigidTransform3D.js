const EPSILON = 1e-10;
const ORTHONORMAL_TOLERANCE = 1e-6;

function finiteArray(value, length, label) {
  const normalized = Array.from(value ?? [], Number);
  if (normalized.length !== length || normalized.some((item) => !Number.isFinite(item))) {
    throw new TypeError(`${label} must contain exactly ${length} finite numbers`);
  }
  return normalized;
}

function normalizeQuaternion(value) {
  const [x, y, z, w] = finiteArray(value, 4, "rotation");
  const length = Math.hypot(x, y, z, w);
  if (!Number.isFinite(length) || length < EPSILON) {
    throw new RangeError("rotation quaternion must have a non-zero finite length");
  }
  let normalized = [x / length, y / length, z / length, w / length];
  const signIndex = Math.abs(normalized[3]) > EPSILON
    ? 3
    : Math.abs(normalized[2]) > EPSILON
      ? 2
      : Math.abs(normalized[1]) > EPSILON
        ? 1
        : 0;
  if (normalized[signIndex] < 0) normalized = normalized.map((item) => -item);
  return normalized;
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

function multiplyQuaternion(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return normalizeQuaternion([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

function slerpQuaternion(a, b, t) {
  const factor = Math.max(0, Math.min(1, Number(t)));
  let target = [...b];
  let dot = a[0] * target[0] + a[1] * target[1] + a[2] * target[2] + a[3] * target[3];
  if (dot < 0) {
    target = target.map((value) => -value);
    dot = -dot;
  }
  if (dot > 0.9995) {
    return normalizeQuaternion(a.map((value, index) => value + factor * (target[index] - value)));
  }
  const theta0 = Math.acos(Math.max(-1, Math.min(1, dot)));
  const sinTheta0 = Math.sin(theta0);
  if (Math.abs(sinTheta0) < EPSILON) return normalizeQuaternion(a);
  const theta = theta0 * factor;
  const scaleA = Math.sin(theta0 - theta) / sinTheta0;
  const scaleB = Math.sin(theta) / sinTheta0;
  return normalizeQuaternion(a.map((value, index) => scaleA * value + scaleB * target[index]));
}

function determinant3(matrix) {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

/**
 * Immutable rigid transform in molecular-workspace Ångström coordinates.
 * It intentionally cannot represent scale, shear, reflection, or perspective.
 */
export class RigidTransform3D {
  #translation;
  #rotation;

  constructor({ translation = [0, 0, 0], rotation = [0, 0, 0, 1] } = {}) {
    this.#translation = Float64Array.from(finiteArray(translation, 3, "translation"));
    this.#rotation = Float64Array.from(normalizeQuaternion(rotation));
    Object.freeze(this);
  }

  static identity() { return new RigidTransform3D(); }

  static interpolate(fromValue, toValue, factor) {
    const from = RigidTransform3D.from(fromValue);
    const to = RigidTransform3D.from(toValue);
    const t = Math.max(0, Math.min(1, Number(factor)));
    if (!Number.isFinite(t)) throw new TypeError("Rigid transform interpolation factor must be finite");
    return new RigidTransform3D({
      translation: [
        from.#translation[0] + (to.#translation[0] - from.#translation[0]) * t,
        from.#translation[1] + (to.#translation[1] - from.#translation[1]) * t,
        from.#translation[2] + (to.#translation[2] - from.#translation[2]) * t,
      ],
      rotation: slerpQuaternion(from.#rotation, to.#rotation, t),
    });
  }

  static from(value) {
    if (value instanceof RigidTransform3D) return value;
    if (value && typeof value === "object" && "matrix" in value) {
      return RigidTransform3D.fromMatrix4(value.matrix);
    }
    return new RigidTransform3D(value ?? {});
  }

  static fromMatrix4(matrix) {
    const m = finiteArray(matrix, 16, "rigid transform matrix");
    if (
      Math.abs(m[3]) > ORTHONORMAL_TOLERANCE
      || Math.abs(m[7]) > ORTHONORMAL_TOLERANCE
      || Math.abs(m[11]) > ORTHONORMAL_TOLERANCE
      || Math.abs(m[15] - 1) > ORTHONORMAL_TOLERANCE
    ) {
      throw new RangeError("rigid transform matrix must be affine");
    }
    const x = [m[0], m[1], m[2]];
    const y = [m[4], m[5], m[6]];
    const z = [m[8], m[9], m[10]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const [axis, label] of [[x, "x"], [y, "y"], [z, "z"]]) {
      if (Math.abs(Math.sqrt(dot(axis, axis)) - 1) > ORTHONORMAL_TOLERANCE) {
        throw new RangeError(`rigid transform ${label}-axis must have unit length`);
      }
    }
    if (
      Math.abs(dot(x, y)) > ORTHONORMAL_TOLERANCE
      || Math.abs(dot(x, z)) > ORTHONORMAL_TOLERANCE
      || Math.abs(dot(y, z)) > ORTHONORMAL_TOLERANCE
    ) {
      throw new RangeError("rigid transform axes must be orthogonal");
    }
    if (Math.abs(determinant3([m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]]) - 1) > ORTHONORMAL_TOLERANCE) {
      throw new RangeError("rigid transform must preserve handedness");
    }

    const trace = m[0] + m[5] + m[10];
    let qx; let qy; let qz; let qw;
    if (trace > 0) {
      const s = Math.sqrt(trace + 1) * 2;
      qw = 0.25 * s;
      qx = (m[6] - m[9]) / s;
      qy = (m[8] - m[2]) / s;
      qz = (m[1] - m[4]) / s;
    } else if (m[0] > m[5] && m[0] > m[10]) {
      const s = Math.sqrt(1 + m[0] - m[5] - m[10]) * 2;
      qw = (m[6] - m[9]) / s;
      qx = 0.25 * s;
      qy = (m[4] + m[1]) / s;
      qz = (m[8] + m[2]) / s;
    } else if (m[5] > m[10]) {
      const s = Math.sqrt(1 + m[5] - m[0] - m[10]) * 2;
      qw = (m[8] - m[2]) / s;
      qx = (m[4] + m[1]) / s;
      qy = 0.25 * s;
      qz = (m[9] + m[6]) / s;
    } else {
      const s = Math.sqrt(1 + m[10] - m[0] - m[5]) * 2;
      qw = (m[1] - m[4]) / s;
      qx = (m[8] + m[2]) / s;
      qy = (m[9] + m[6]) / s;
      qz = 0.25 * s;
    }
    return new RigidTransform3D({
      translation: [m[12], m[13], m[14]],
      rotation: [qx, qy, qz, qw],
    });
  }

  get translation() { return new Float64Array(this.#translation); }
  get rotation() { return new Float64Array(this.#rotation); }

  isIdentity(tolerance = 1e-9) {
    return Math.hypot(...this.#translation) <= tolerance
      && Math.abs(this.#rotation[0]) <= tolerance
      && Math.abs(this.#rotation[1]) <= tolerance
      && Math.abs(this.#rotation[2]) <= tolerance
      && Math.abs(Math.abs(this.#rotation[3]) - 1) <= tolerance;
  }

  multiply(other) {
    const rhs = RigidTransform3D.from(other);
    const rotatedTranslation = rotateVector(rhs.#translation, this.#rotation);
    return new RigidTransform3D({
      translation: [
        this.#translation[0] + rotatedTranslation[0],
        this.#translation[1] + rotatedTranslation[1],
        this.#translation[2] + rotatedTranslation[2],
      ],
      rotation: multiplyQuaternion(this.#rotation, rhs.#rotation),
    });
  }

  inverse() {
    const inverseRotation = [-this.#rotation[0], -this.#rotation[1], -this.#rotation[2], this.#rotation[3]];
    const inverseTranslation = rotateVector(
      [-this.#translation[0], -this.#translation[1], -this.#translation[2]],
      inverseRotation,
    );
    return new RigidTransform3D({ translation: inverseTranslation, rotation: inverseRotation });
  }

  applyToPoint(point) {
    const rotated = rotateVector(finiteArray(point, 3, "point"), this.#rotation);
    return Object.freeze({
      x: rotated[0] + this.#translation[0],
      y: rotated[1] + this.#translation[1],
      z: rotated[2] + this.#translation[2],
    });
  }

  applyToCoordinates(coordinates) {
    const source = coordinates instanceof Float64Array
      ? coordinates
      : Float64Array.from(coordinates ?? []);
    if (source.length % 3 !== 0) throw new RangeError("coordinates length must be divisible by three");
    const result = new Float64Array(source.length);
    for (let offset = 0; offset < source.length; offset += 3) {
      const rotated = rotateVector([source[offset], source[offset + 1], source[offset + 2]], this.#rotation);
      result[offset] = rotated[0] + this.#translation[0];
      result[offset + 1] = rotated[1] + this.#translation[1];
      result[offset + 2] = rotated[2] + this.#translation[2];
    }
    return result;
  }

  toMatrix4() {
    const [x, y, z, w] = this.#rotation;
    const x2 = x + x; const y2 = y + y; const z2 = z + z;
    const xx = x * x2; const xy = x * y2; const xz = x * z2;
    const yy = y * y2; const yz = y * z2; const zz = z * z2;
    const wx = w * x2; const wy = w * y2; const wz = w * z2;
    return new Float64Array([
      1 - (yy + zz), xy + wz, xz - wy, 0,
      xy - wz, 1 - (xx + zz), yz + wx, 0,
      xz + wy, yz - wx, 1 - (xx + yy), 0,
      this.#translation[0], this.#translation[1], this.#translation[2], 1,
    ]);
  }

  approximatelyEquals(other, tolerance = 1e-9) {
    const candidate = RigidTransform3D.from(other);
    const translationDelta = Math.hypot(
      this.#translation[0] - candidate.#translation[0],
      this.#translation[1] - candidate.#translation[1],
      this.#translation[2] - candidate.#translation[2],
    );
    const dot = Math.abs(
      this.#rotation[0] * candidate.#rotation[0]
      + this.#rotation[1] * candidate.#rotation[1]
      + this.#rotation[2] * candidate.#rotation[2]
      + this.#rotation[3] * candidate.#rotation[3]
    );
    return translationDelta <= tolerance && Math.abs(1 - dot) <= tolerance;
  }

  toJSON() {
    return Object.freeze({
      translation: Object.freeze(Array.from(this.#translation)),
      rotation: Object.freeze(Array.from(this.#rotation)),
    });
  }
}
