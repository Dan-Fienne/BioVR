import * as THREE from "three";
import {
  InvalidRepresentationGeometryError,
  NonFiniteRepresentationGeometryError,
} from "../RepresentationErrors.js";

function contextDetails(context = {}) {
  return Object.freeze({
    representationId: context.representationId ?? null,
    instanceId: context.instanceId ?? null,
    layer: context.layer ?? null,
    source: context.source ?? null,
  });
}

export function isFiniteVector3(value) {
  return Boolean(
    value
    && Number.isFinite(value.x)
    && Number.isFinite(value.y)
    && Number.isFinite(value.z),
  );
}

export function assertFiniteVector3(value, label, context = {}) {
  if (!isFiniteVector3(value)) {
    throw new NonFiniteRepresentationGeometryError(`${label} must contain finite xyz values`, {
      ...contextDetails(context),
      label,
      value: value ? Object.freeze({ x: value.x, y: value.y, z: value.z }) : null,
    });
  }
  return value;
}

export function assertFiniteNumericArray(values, label, context = {}) {
  if (!values || typeof values.length !== "number") {
    throw new InvalidRepresentationGeometryError(`${label} must be an array-like numeric buffer`, {
      ...contextDetails(context),
      label,
    });
  }
  for (let scalarIndex = 0; scalarIndex < values.length; scalarIndex += 1) {
    const value = values[scalarIndex];
    if (!Number.isFinite(value)) {
      throw new NonFiniteRepresentationGeometryError(`${label} contains a non-finite value`, {
        ...contextDetails(context),
        label,
        scalarIndex,
        vertexIndex: Math.floor(scalarIndex / 3),
        component: scalarIndex % 3,
        value,
      });
    }
  }
  return values;
}

export function assertFiniteMatrix4(matrix, label, context = {}) {
  if (!matrix?.elements || matrix.elements.length !== 16) {
    throw new InvalidRepresentationGeometryError(`${label} must be a THREE.Matrix4`, {
      ...contextDetails(context),
      label,
    });
  }
  assertFiniteNumericArray(matrix.elements, `${label}.elements`, context);
  return matrix;
}

export function assertValidIndexBuffer(indexValues, vertexCount, label, context = {}) {
  if (!Number.isInteger(vertexCount) || vertexCount < 0) {
    throw new InvalidRepresentationGeometryError(`${label} vertex count is invalid`, {
      ...contextDetails(context),
      label,
      vertexCount,
    });
  }
  for (let indexOffset = 0; indexOffset < indexValues.length; indexOffset += 1) {
    const value = indexValues[indexOffset];
    if (!Number.isInteger(value) || value < 0 || value >= vertexCount) {
      throw new InvalidRepresentationGeometryError(`${label} contains an out-of-range vertex index`, {
        ...contextDetails(context),
        label,
        indexOffset,
        value,
        vertexCount,
      });
    }
  }
}

export function validateBufferGeometry(geometry, {
  label = "BufferGeometry",
  allowEmpty = false,
  requireNormals = false,
  ...context
} = {}) {
  if (!(geometry instanceof THREE.BufferGeometry)) {
    throw new InvalidRepresentationGeometryError(`${label} must be a THREE.BufferGeometry`, {
      ...contextDetails(context),
      label,
    });
  }
  const position = geometry.getAttribute("position");
  if (!position) {
    if (allowEmpty) return geometry;
    throw new InvalidRepresentationGeometryError(`${label} is missing its position attribute`, {
      ...contextDetails(context),
      label,
    });
  }
  if (position.itemSize !== 3) {
    throw new InvalidRepresentationGeometryError(`${label} position attribute must contain xyz triples`, {
      ...contextDetails(context),
      label,
      itemSize: position.itemSize,
    });
  }
  if (!allowEmpty && position.count === 0) {
    throw new InvalidRepresentationGeometryError(`${label} contains no vertices`, {
      ...contextDetails(context),
      label,
    });
  }
  assertFiniteNumericArray(position.array, `${label}.position`, context);

  const normal = geometry.getAttribute("normal");
  if (requireNormals && !normal) {
    throw new InvalidRepresentationGeometryError(`${label} is missing its normal attribute`, {
      ...contextDetails(context),
      label,
    });
  }
  if (normal) {
    if (normal.itemSize !== 3 || normal.count !== position.count) {
      throw new InvalidRepresentationGeometryError(`${label} normal attribute does not match positions`, {
        ...contextDetails(context),
        label,
        positionCount: position.count,
        normalCount: normal.count,
        normalItemSize: normal.itemSize,
      });
    }
    assertFiniteNumericArray(normal.array, `${label}.normal`, context);
  }

  if (geometry.index) {
    assertValidIndexBuffer(geometry.index.array, position.count, `${label}.index`, context);
  }
  return geometry;
}

export function computeValidatedBounds(geometry, options = {}) {
  validateBufferGeometry(geometry, options);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const context = { ...options };
  if (
    geometry.boundingBox
    && (!isFiniteVector3(geometry.boundingBox.min) || !isFiniteVector3(geometry.boundingBox.max))
  ) {
    throw new NonFiniteRepresentationGeometryError(`${options.label ?? "BufferGeometry"} produced non-finite bounds`, {
      ...contextDetails(context),
      label: options.label ?? "BufferGeometry",
    });
  }
  if (geometry.boundingSphere && (
    !isFiniteVector3(geometry.boundingSphere.center)
    || !Number.isFinite(geometry.boundingSphere.radius)
  )) {
    throw new NonFiniteRepresentationGeometryError(`${options.label ?? "BufferGeometry"} produced a non-finite bounding sphere`, {
      ...contextDetails(context),
      label: options.label ?? "BufferGeometry",
      radius: geometry.boundingSphere.radius,
    });
  }
  return geometry;
}

export function finiteUnitVector(vector, fallback, label, context = {}) {
  const candidate = isFiniteVector3(vector) ? vector.clone() : null;
  if (candidate && Number.isFinite(candidate.lengthSq()) && candidate.lengthSq() > 1e-12) {
    candidate.normalize();
    if (isFiniteVector3(candidate)) return candidate;
  }
  const replacement = fallback?.clone?.() ?? new THREE.Vector3(1, 0, 0);
  assertFiniteVector3(replacement, `${label}.fallback`, context);
  if (replacement.lengthSq() <= 1e-12) replacement.set(1, 0, 0);
  replacement.normalize();
  return replacement;
}
