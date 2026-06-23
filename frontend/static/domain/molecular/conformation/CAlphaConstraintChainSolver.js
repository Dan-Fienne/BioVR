function vector(value = {}) {
  return Object.freeze({
    x: Number(value.x ?? 0),
    y: Number(value.y ?? 0),
    z: Number(value.z ?? 0),
  });
}

function mutable(value = {}) {
  return { x: Number(value.x ?? 0), y: Number(value.y ?? 0), z: Number(value.z ?? 0) };
}

function add(a, b) { return mutable({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }); }
function subtract(a, b) { return mutable({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }); }
function scale(a, factor) { return mutable({ x: a.x * factor, y: a.y * factor, z: a.z * factor }); }
function magnitude(a) { return Math.hypot(a.x, a.y, a.z); }
function distance(a, b) { return magnitude(subtract(a, b)); }
function normalized(a, fallback = { x: 1, y: 0, z: 0 }) {
  const length = magnitude(a);
  return length > 1e-12 ? scale(a, 1 / length) : mutable(fallback);
}
function copy(points) { return points.map((point) => mutable(point)); }

function normalizeLengths(values, pointCount) {
  const lengths = Array.from(values ?? [], Number);
  if (lengths.length !== pointCount - 1) {
    throw new RangeError("C-alpha segment length count must be point count minus one");
  }
  for (const [index, length] of lengths.entries()) {
    if (!Number.isFinite(length) || length <= 0) {
      throw new RangeError(`C-alpha segment length ${index} must be positive and finite`);
    }
  }
  return lengths;
}

function normalizePoints(values) {
  const points = Array.from(values ?? [], mutable);
  if (points.length < 2) throw new RangeError("C-alpha constraint chain requires at least two points");
  for (const [index, point] of points.entries()) {
    if (![point.x, point.y, point.z].every(Number.isFinite)) {
      throw new TypeError(`C-alpha point ${index} must be finite`);
    }
  }
  return points;
}

/**
 * Shared deterministic C-alpha chain constraint solver.
 *
 * It contains no protein-target policy. Loop reshaping and secondary-structure
 * connector movement both use this geometry primitive, so target-level features
 * cannot fork their own FABRIK-style implementations.
 */
export class CAlphaConstraintChainSolver {
  constructor({ iterations = 10, bendSmoothing = 0.12 } = {}) {
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 64) {
      throw new RangeError("iterations must be an integer between 1 and 64");
    }
    if (!Number.isFinite(bendSmoothing) || bendSmoothing < 0 || bendSmoothing > 0.45) {
      throw new RangeError("bendSmoothing must be between 0 and 0.45");
    }
    this.iterations = iterations;
    this.bendSmoothing = bendSmoothing;
    Object.freeze(this);
  }

  solvePinnedTarget({ points: sourcePoints, segmentLengths: sourceLengths, targetIndex, targetPosition }) {
    const points = normalizePoints(sourcePoints);
    const segmentLengths = normalizeLengths(sourceLengths, points.length);
    if (!Number.isInteger(targetIndex) || targetIndex <= 0 || targetIndex >= points.length - 1) {
      throw new RangeError("Pinned C-alpha target must be an interior point");
    }
    const desired = mutable(targetPosition);
    const fixedStart = mutable(points[0]);
    const fixedEnd = mutable(points.at(-1));
    points[targetIndex] = desired;

    for (let pass = 0; pass < this.iterations; pass += 1) {
      this.#projectLeft(points, segmentLengths, targetIndex, fixedStart);
      this.#projectRight(points, segmentLengths, targetIndex, fixedEnd);
      points[targetIndex] = desired;
      this.#smoothInterior(points, new Set([0, targetIndex, points.length - 1]));
    }
    this.#projectLeft(points, segmentLengths, targetIndex, fixedStart);
    this.#projectRight(points, segmentLengths, targetIndex, fixedEnd);

    return Object.freeze({
      points: Object.freeze(points.map(vector)),
      targetError: distance(points[targetIndex], desired),
      startError: distance(points[0], fixedStart),
      endError: distance(points.at(-1), fixedEnd),
    });
  }

  solveBetweenAnchors({ points: sourcePoints, segmentLengths: sourceLengths, startAnchor, endAnchor }) {
    const points = normalizePoints(sourcePoints);
    const segmentLengths = normalizeLengths(sourceLengths, points.length);
    const fixedStart = mutable(startAnchor);
    const fixedEnd = mutable(endAnchor);
    const totalLength = segmentLengths.reduce((total, value) => total + value, 0);
    const anchorDistance = distance(fixedStart, fixedEnd);
    if (anchorDistance > totalLength + 1e-8) {
      return Object.freeze({
        reachable: false,
        points: Object.freeze(points.map(vector)),
        anchorDistance,
        totalLength,
        closureError: anchorDistance - totalLength,
      });
    }

    points[0] = fixedStart;
    points[points.length - 1] = fixedEnd;
    for (let pass = 0; pass < this.iterations; pass += 1) {
      points[0] = mutable(fixedStart);
      for (let index = 0; index < points.length - 1; index += 1) {
        const direction = normalized(subtract(points[index + 1], points[index]));
        points[index + 1] = add(points[index], scale(direction, segmentLengths[index]));
      }
      points[points.length - 1] = mutable(fixedEnd);
      for (let index = points.length - 1; index > 0; index -= 1) {
        const direction = normalized(subtract(points[index - 1], points[index]));
        points[index - 1] = add(points[index], scale(direction, segmentLengths[index - 1]));
      }
      this.#smoothInterior(points, new Set([0, points.length - 1]));
    }

    points[0] = mutable(fixedStart);
    for (let index = 0; index < points.length - 1; index += 1) {
      const direction = normalized(subtract(points[index + 1], points[index]));
      points[index + 1] = add(points[index], scale(direction, segmentLengths[index]));
    }
    points[points.length - 1] = mutable(fixedEnd);
    for (let index = points.length - 1; index > 0; index -= 1) {
      const direction = normalized(subtract(points[index - 1], points[index]));
      points[index - 1] = add(points[index], scale(direction, segmentLengths[index - 1]));
    }

    return Object.freeze({
      reachable: true,
      points: Object.freeze(points.map(vector)),
      anchorDistance,
      totalLength,
      closureError: Math.max(distance(points[0], fixedStart), distance(points.at(-1), fixedEnd)),
    });
  }

  #projectLeft(points, lengths, targetIndex, fixedStart) {
    for (let index = targetIndex; index > 0; index -= 1) {
      const direction = normalized(subtract(points[index - 1], points[index]));
      points[index - 1] = add(points[index], scale(direction, lengths[index - 1]));
    }
    points[0] = mutable(fixedStart);
    for (let index = 0; index < targetIndex; index += 1) {
      const direction = normalized(subtract(points[index + 1], points[index]));
      points[index + 1] = add(points[index], scale(direction, lengths[index]));
    }
  }

  #projectRight(points, lengths, targetIndex, fixedEnd) {
    for (let index = targetIndex; index < points.length - 1; index += 1) {
      const direction = normalized(subtract(points[index + 1], points[index]));
      points[index + 1] = add(points[index], scale(direction, lengths[index]));
    }
    points[points.length - 1] = mutable(fixedEnd);
    for (let index = points.length - 1; index > targetIndex; index -= 1) {
      const direction = normalized(subtract(points[index - 1], points[index]));
      points[index - 1] = add(points[index], scale(direction, lengths[index - 1]));
    }
  }

  #smoothInterior(points, fixedIndexes) {
    if (this.bendSmoothing <= 0 || points.length < 3) return;
    const before = copy(points);
    for (let index = 1; index < points.length - 1; index += 1) {
      if (fixedIndexes.has(index)) continue;
      const midpoint = scale(add(before[index - 1], before[index + 1]), 0.5);
      points[index] = add(
        scale(before[index], 1 - this.bendSmoothing),
        scale(midpoint, this.bendSmoothing),
      );
    }
  }
}
