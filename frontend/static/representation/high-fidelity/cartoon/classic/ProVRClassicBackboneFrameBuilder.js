/**
 * Production integration of the user-approved legacy ProVR cartoon frame algorithm.
 *
 * The visual language remains the legacy ProVR implementation.  This module hardens
 * the frame field so the same geometry receives scientifically meaningful peptide
 * orientation, deterministic fallbacks, continuous residue ownership and stable
 * rotation-minimising loop frames.
 */
import * as THREE from "three";
import { assertFiniteVector3, finiteUnitVector, isFiniteVector3 } from "../../../geometry/GeometryValidation.js";

const EPSILON = 1e-10;
const DEFAULT_TANGENT = new THREE.Vector3(1, 0, 0);

function v3(value, fallback = [0, 0, 0]) {
  const source = value || fallback;
  const vector = new THREE.Vector3(Number(source[0]), Number(source[1]), Number(source[2]));
  if (isFiniteVector3(vector)) return vector;
  const replacement = new THREE.Vector3(Number(fallback[0]), Number(fallback[1]), Number(fallback[2]));
  return assertFiniteVector3(replacement, "Cartoon vector fallback", { layer: "cartoon" });
}

function safeUnit(vector, fallback = DEFAULT_TANGENT) {
  return finiteUnitVector(vector, fallback, "Cartoon frame direction", { layer: "cartoon" });
}

function projectPerpendicular(vector, tangent) {
  if (!isFiniteVector3(vector) || !isFiniteVector3(tangent)) return new THREE.Vector3();
  return vector.clone().addScaledVector(tangent, -vector.dot(tangent));
}

function deterministicNormal(tangent) {
  const candidates = [
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 0, 1),
  ];
  let best = candidates[0];
  let score = Math.abs(best.dot(tangent));
  for (const candidate of candidates.slice(1)) {
    const next = Math.abs(candidate.dot(tangent));
    if (next < score) {
      best = candidate;
      score = next;
    }
  }
  return projectPerpendicular(best, tangent).normalize();
}

function hermitePoint(p0, p1, m0, m1, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return p0.clone().multiplyScalar(2 * t3 - 3 * t2 + 1)
    .addScaledVector(m0, t3 - 2 * t2 + t)
    .addScaledVector(p1, -2 * t3 + 3 * t2)
    .addScaledVector(m1, t3 - t2);
}

function hermiteTangent(p0, p1, m0, m1, t) {
  const t2 = t * t;
  return p0.clone().multiplyScalar(6 * t2 - 6 * t)
    .addScaledVector(m0, 3 * t2 - 4 * t + 1)
    .addScaledVector(p1, -6 * t2 + 6 * t)
    .addScaledVector(m1, 3 * t2 - 2 * t);
}

function computeTangents(positions, curvature) {
  if (positions.length === 1) return [DEFAULT_TANGENT.clone()];
  if (positions.length === 2) {
    const delta = positions[1].clone().sub(positions[0]).multiplyScalar(curvature);
    return [delta.clone(), delta.clone()];
  }
  return positions.map((position, index) => {
    if (index === 0) {
      return positions[1].clone().sub(position).multiplyScalar(curvature)
        .addScaledVector(positions[2].clone().sub(position), -curvature / 4);
    }
    if (index === positions.length - 1) {
      return position.clone().sub(positions[index - 1]).multiplyScalar(curvature)
        .addScaledVector(position.clone().sub(positions[index - 2]), -curvature / 4);
    }
    // This intentionally matches Web3DMol/legacy ProVR: no additional 0.5 factor.
    return positions[index + 1].clone().sub(positions[index - 1]).multiplyScalar(curvature);
  });
}

function rotateMinimum(vector, fromTangent, toTangent) {
  const from = safeUnit(fromTangent);
  const to = safeUnit(toTangent, from);
  const axis = new THREE.Vector3().crossVectors(from, to);
  const axisLengthSq = axis.lengthSq();
  const dot = THREE.MathUtils.clamp(from.dot(to), -1, 1);

  if (axisLengthSq < EPSILON) {
    if (dot >= 0) return vector.clone();
    // Antiparallel tangents are degenerate. Rotate around a deterministic axis
    // perpendicular to the tangent so the result is stable across platforms.
    axis.copy(deterministicNormal(from));
  } else {
    axis.normalize();
  }

  const angle = dot <= -1 + 1e-9 ? Math.PI : Math.acos(dot);
  return vector.clone().applyAxisAngle(axis, angle);
}

function normalizeNaturalHint(point, tangent) {
  if (!point?.normalHint) return null;
  const candidate = projectPerpendicular(v3(point.normalHint), tangent);
  if (candidate.lengthSq() < EPSILON) return null;
  return candidate.normalize();
}

function resolveResidueNormals(points, tangents) {
  const normalizedTangents = tangents.map((tangent) => safeUnit(tangent));
  const direct = points.map((point, index) => normalizeNaturalHint(point, normalizedTangents[index]));
  const normals = new Array(points.length).fill(null);
  const provenance = new Array(points.length).fill("deterministic_fallback");
  const turnovers = new Array(points.length).fill(false);

  let previousNormal = null;
  let previousTangent = null;
  for (let index = 0; index < points.length; index += 1) {
    let normal = direct[index]?.clone() ?? null;
    if (normal) {
      if (previousNormal && normal.dot(previousNormal) < 0) {
        normal.multiplyScalar(-1);
        turnovers[index] = true;
      }
      provenance[index] = points[index]?.normalHintProvenance || "peptide_orientation";
    } else if (previousNormal) {
      normal = rotateMinimum(previousNormal, previousTangent, normalizedTangents[index]);
      normal = projectPerpendicular(normal, normalizedTangents[index]);
      if (normal.lengthSq() < EPSILON) normal = deterministicNormal(normalizedTangents[index]);
      else normal.normalize();
      provenance[index] = "parallel_transport_forward";
    }

    if (normal) {
      normals[index] = normal;
      previousNormal = normal;
      previousTangent = normalizedTangents[index];
    }
  }

  // Leading residues may have no carbonyl orientation. Seed them from the nearest
  // later valid frame and transport backwards instead of inventing alternating axes.
  let nextIndex = normals.findIndex(Boolean);
  if (nextIndex > 0) {
    let normal = normals[nextIndex].clone();
    let tangent = normalizedTangents[nextIndex];
    for (let index = nextIndex - 1; index >= 0; index -= 1) {
      normal = rotateMinimum(normal, tangent, normalizedTangents[index]);
      normal = projectPerpendicular(normal, normalizedTangents[index]);
      if (normal.lengthSq() < EPSILON) normal = deterministicNormal(normalizedTangents[index]);
      else normal.normalize();
      normals[index] = normal.clone();
      provenance[index] = "parallel_transport_backward";
      tangent = normalizedTangents[index];
    }
  }

  for (let index = 0; index < normals.length; index += 1) {
    if (!normals[index]) normals[index] = deterministicNormal(normalizedTangents[index]);
  }

  return { normals, provenance, turnovers, tangents: normalizedTangents };
}

function createFrame({
  position,
  tangent,
  normal,
  sourcePoint,
  sourceIndexFloat,
  t,
  orientationProvenance,
  turnover,
}) {
  const fixedTangent = safeUnit(tangent);
  let fixedNormal = projectPerpendicular(normal, fixedTangent);
  if (fixedNormal.lengthSq() < EPSILON) fixedNormal = deterministicNormal(fixedTangent);
  else fixedNormal.normalize();

  let binormal = new THREE.Vector3().crossVectors(fixedTangent, fixedNormal);
  if (binormal.lengthSq() < EPSILON) {
    fixedNormal = deterministicNormal(fixedTangent);
    binormal = new THREE.Vector3().crossVectors(fixedTangent, fixedNormal);
  }
  binormal.normalize();
  fixedNormal = new THREE.Vector3().crossVectors(binormal, fixedTangent).normalize();

  assertFiniteVector3(position, "Cartoon frame position", { layer: "cartoon" });
  assertFiniteVector3(fixedTangent, "Cartoon frame tangent", { layer: "cartoon" });
  assertFiniteVector3(fixedNormal, "Cartoon frame normal", { layer: "cartoon" });
  assertFiniteVector3(binormal, "Cartoon frame binormal", { layer: "cartoon" });

  return Object.freeze({
    position,
    tangent: fixedTangent,
    normal: fixedNormal,
    binormal,
    sourcePoint,
    sourceIndexFloat,
    residueId: sourcePoint?.residueId || null,
    componentId: sourcePoint?.componentId || sourcePoint?.residueId || null,
    atomId: sourcePoint?.atomId || null,
    chainId: sourcePoint?.chainId || "",
    sse: sourcePoint?.sse || "",
    t,
    orientationProvenance,
    turnover: Boolean(turnover),
  });
}

/**
 * Builds one continuous natural frame field for an uninterrupted protein path.
 * Secondary-structure ranges must slice this shared field; they must not compute
 * independent endpoint tangents or normals.
 */
export function buildBackboneFrames(points, {
  smoothSegment = 20,
  smoothCurvature = 0.8,
  sourceIndexOffset = 0,
} = {}) {
  if (!Array.isArray(points) || points.length === 0) return Object.freeze([]);
  const segmentCount = Math.max(4, Math.floor(smoothSegment));
  const n = segmentCount % 2 ? segmentCount + 1 : segmentCount;
  const positions = points.map((point) => v3(point.position));
  const rawTangents = computeTangents(positions, smoothCurvature);
  const resolved = resolveResidueNormals(points, rawTangents);

  if (points.length === 1) {
    return Object.freeze([createFrame({
      position: positions[0].clone(),
      tangent: resolved.tangents[0],
      normal: resolved.normals[0],
      sourcePoint: points[0],
      sourceIndexFloat: sourceIndexOffset,
      t: 0,
      orientationProvenance: resolved.provenance[0],
      turnover: resolved.turnovers[0],
    })]);
  }

  const frames = [createFrame({
    position: positions[0].clone(),
    tangent: resolved.tangents[0],
    normal: resolved.normals[0],
    sourcePoint: points[0],
    sourceIndexFloat: sourceIndexOffset,
    t: 0,
    orientationProvenance: resolved.provenance[0],
    turnover: resolved.turnovers[0],
  })];

  for (let index = 1; index < points.length; index += 1) {
    const p0 = positions[index - 1];
    const p1 = positions[index];
    const m0 = rawTangents[index - 1];
    const m1 = rawTangents[index];
    const n0 = resolved.normals[index - 1];
    let n1 = resolved.normals[index];
    if (n1.dot(n0) < 0) n1 = n1.clone().multiplyScalar(-1);

    for (let step = 1; step <= n; step += 1) {
      const t = step / n;
      const position = hermitePoint(p0, p1, m0, m1, t);
      let tangent = hermiteTangent(p0, p1, m0, m1, t);
      if (tangent.lengthSq() < EPSILON) tangent = p1.clone().sub(p0);
      const normal = n0.clone().lerp(n1, t);
      const leftOwned = step <= n / 2;
      const sourcePoint = leftOwned ? points[index - 1] : points[index];
      const sourceResidueIndex = leftOwned ? index - 1 : index;

      frames.push(createFrame({
        position,
        tangent,
        normal,
        sourcePoint,
        sourceIndexFloat: sourceIndexOffset + index - 1 + t,
        t,
        orientationProvenance: resolved.provenance[sourceResidueIndex],
        turnover: resolved.turnovers[sourceResidueIndex],
      }));

      // The duplicate at the half-residue boundary is part of the original
      // Web3DMol/legacy ProVR ownership contract and prevents semantic cracks.
      if (step === n / 2) {
        frames.push(createFrame({
          position: position.clone(),
          tangent: tangent.clone(),
          normal: normal.clone(),
          sourcePoint: points[index],
          sourceIndexFloat: sourceIndexOffset + index,
          t,
          orientationProvenance: resolved.provenance[index],
          turnover: resolved.turnovers[index],
        }));
      }
    }
  }

  return Object.freeze(frames);
}

export function frameIndexForResidue(residueIndex, smoothSegment) {
  const segmentCount = Math.max(4, Math.floor(smoothSegment));
  const n = segmentCount % 2 ? segmentCount + 1 : segmentCount;
  return Math.max(0, Math.floor(residueIndex)) * (n + 1);
}

/** Slice a shared frame field by inclusive residue indexes. */
export function sliceBackboneFrames(frames, startIndex, endIndex, smoothSegment, {
  padStart = 0,
  padEnd = 0,
} = {}) {
  if (!Array.isArray(frames) || frames.length === 0) return Object.freeze([]);
  const startResidue = Math.max(0, Math.floor(startIndex) - Math.max(0, Math.floor(padStart)));
  const endResidue = Math.max(startResidue, Math.floor(endIndex) + Math.max(0, Math.floor(padEnd)));
  const start = Math.min(frames.length - 1, frameIndexForResidue(startResidue, smoothSegment));
  const stop = Math.min(frames.length - 1, frameIndexForResidue(endResidue, smoothSegment));
  return Object.freeze(frames.slice(start, stop + 1));
}

/**
 * Web3DMol-style twistFix: preserve the centreline and residue ownership while
 * replacing the cross-section orientation with a rotation-minimising frame.
 */
export function stabilizeLoopFrames(framesInput) {
  if (!Array.isArray(framesInput) || framesInput.length === 0) return Object.freeze([]);
  const result = [];
  const first = framesInput[0];
  const firstTangent = safeUnit(first.tangent);
  let normal = projectPerpendicular(first.normal || deterministicNormal(firstTangent), firstTangent);
  if (normal.lengthSq() < EPSILON) normal = deterministicNormal(firstTangent);
  else normal.normalize();
  let previousTangent = firstTangent;

  for (let index = 0; index < framesInput.length; index += 1) {
    const source = framesInput[index];
    const tangent = safeUnit(source.tangent, previousTangent);
    if (index > 0) normal = rotateMinimum(normal, previousTangent, tangent);
    normal = projectPerpendicular(normal, tangent);
    if (normal.lengthSq() < EPSILON) normal = deterministicNormal(tangent);
    else normal.normalize();
    let binormal = new THREE.Vector3().crossVectors(tangent, normal);
    if (binormal.lengthSq() < EPSILON) {
      normal = deterministicNormal(tangent);
      binormal = new THREE.Vector3().crossVectors(tangent, normal);
    }
    binormal.normalize();
    normal = new THREE.Vector3().crossVectors(binormal, tangent).normalize();
    result.push(Object.freeze({ ...source, tangent, normal: normal.clone(), binormal }));
    previousTangent = tangent;
  }
  return Object.freeze(result);
}

export function summarizeFrameField(frames) {
  let natural = 0;
  let transported = 0;
  let fallback = 0;
  let turnovers = 0;
  let maxAdjacentNormalAngleRadians = 0;
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    const provenance = String(frame.orientationProvenance || "");
    if (provenance.startsWith("parallel_transport")) transported += 1;
    else if (provenance === "deterministic_fallback" || provenance === "") fallback += 1;
    else natural += 1;
    if (frame.turnover) turnovers += 1;
    if (index > 0) {
      const dot = THREE.MathUtils.clamp(frames[index - 1].normal.dot(frame.normal), -1, 1);
      maxAdjacentNormalAngleRadians = Math.max(maxAdjacentNormalAngleRadians, Math.acos(dot));
    }
  }
  return Object.freeze({
    frames: frames.length,
    natural,
    transported,
    fallback,
    turnovers,
    maxAdjacentNormalAngleRadians,
  });
}
