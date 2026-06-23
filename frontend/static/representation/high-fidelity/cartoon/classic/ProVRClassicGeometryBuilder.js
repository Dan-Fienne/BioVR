/**
 * Production geometry for the user-approved legacy ProVR Cartoon.
 *
 * Visual proportions and section shapes remain the legacy implementation:
 * elliptical helix, flattened C-terminal beta arrow and thin loop tube.  The
 * geometry is hardened with explicit normals, finite-value validation and a
 * triangle-to-residue ownership table used by desktop picking.
 */
import * as THREE from "three";
import {
  assertFiniteNumericArray,
  computeValidatedBounds,
  finiteUnitVector,
  isFiniteVector3,
} from "../../../geometry/GeometryValidation.js";

const EPSILON = 1e-10;

function safeUnit(vector, fallback = new THREE.Vector3(1, 0, 0)) {
  return finiteUnitVector(vector, fallback, "Cartoon geometry direction", { layer: "cartoon" });
}

function projectPerpendicular(vector, axis) {
  return vector.clone().addScaledVector(axis, -vector.dot(axis));
}

function pushVector(target, vector) {
  target.push(vector.x, vector.y, vector.z);
}

function assertFinite(values, label) {
  assertFiniteNumericArray(values, label, { layer: "cartoon" });
}

function ownerRecord(frame) {
  const source = frame?.sourcePoint ?? null;
  return Object.freeze({
    componentId: frame?.componentId || source?.componentId || source?.residueId || null,
    atomId: frame?.atomId || source?.atomId || null,
    chainId: frame?.chainId || source?.chainId || null,
  });
}

class OwnerTable {
  #keys = new Map();
  componentIds = [];
  atomIds = [];
  chainIds = [];
  triangleOwnerIndices = [];

  indexFor(frame) {
    const owner = ownerRecord(frame);
    const key = `${owner.componentId || ""}\u0000${owner.atomId || ""}\u0000${owner.chainId || ""}`;
    let index = this.#keys.get(key);
    if (index !== undefined) return index;
    index = this.componentIds.length;
    this.#keys.set(key, index);
    this.componentIds.push(owner.componentId);
    this.atomIds.push(owner.atomId);
    this.chainIds.push(owner.chainId);
    return index;
  }

  addTriangle(frame) {
    this.triangleOwnerIndices.push(this.indexFor(frame));
  }

  metadata() {
    return Object.freeze({
      componentIds: Object.freeze([...this.componentIds]),
      atomIds: Object.freeze([...this.atomIds]),
      chainIds: Object.freeze([...this.chainIds]),
      triangleOwnerIndices: new Uint32Array(this.triangleOwnerIndices),
    });
  }
}

function addTriangle(indices, owners, frame, a, b, c) {
  indices.push(a, b, c);
  owners.addTriangle(frame);
}

function addQuad(indices, owners, leftFrame, rightFrame, a, b, c, d) {
  addTriangle(indices, owners, leftFrame, a, b, d);
  addTriangle(indices, owners, rightFrame, b, c, d);
}

function finalizeGeometry({ positions, normals, indices, owners, depiction }) {
  if (!positions.length || !normals.length || !indices.length) return null;
  if (positions.length !== normals.length) {
    throw new RangeError("Cartoon position and normal buffers must have the same length");
  }
  if (indices.length % 3 !== 0) throw new RangeError("Cartoon index buffer must contain triangles");
  assertFinite(positions, "Cartoon positions");
  assertFinite(normals, "Cartoon normals");
  const ownerMetadata = owners.metadata();
  if (ownerMetadata.triangleOwnerIndices.length !== indices.length / 3) {
    throw new RangeError("Cartoon triangle ownership is incomplete");
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  computeValidatedBounds(geometry, {
    label: `Cartoon ${depiction}`,
    requireNormals: true,
    layer: "cartoon",
  });
  geometry.userData.provrCartoonOwners = ownerMetadata;
  geometry.userData.provrCartoonDepiction = depiction;
  return geometry;
}

function validFrames(frames) {
  return (frames || []).filter((frame) => (
    isFiniteVector3(frame?.position)
    && isFiniteVector3(frame?.normal)
    && isFiniteVector3(frame?.binormal)
    && isFiniteVector3(frame?.tangent)
  ));
}

function addSmoothSection(positions, normals, frame, radiusX, radiusY, segmentCount, ellipse) {
  for (let index = 0; index < segmentCount; index += 1) {
    const theta = (index / segmentCount) * Math.PI * 2;
    const cosine = Math.cos(theta);
    const sine = Math.sin(theta);
    const position = frame.position.clone()
      .addScaledVector(frame.normal, cosine * radiusX)
      .addScaledVector(frame.binormal, sine * radiusY);
    let normal;
    if (ellipse) {
      normal = frame.normal.clone().multiplyScalar(cosine / Math.max(EPSILON, radiusX))
        .addScaledVector(frame.binormal, sine / Math.max(EPSILON, radiusY));
    } else {
      normal = frame.normal.clone().multiplyScalar(cosine)
        .addScaledVector(frame.binormal, sine);
    }
    pushVector(positions, position);
    pushVector(normals, safeUnit(normal, frame.normal));
  }
}

function addCap({ positions, normals, indices, owners, frame, radiusX, radiusY, segments, offset, reverse }) {
  const capNormal = safeUnit(frame.tangent).multiplyScalar(reverse ? -1 : 1);
  const centerIndex = positions.length / 3;
  pushVector(positions, frame.position);
  pushVector(normals, capNormal);
  const rimStart = positions.length / 3;
  for (let index = 0; index < segments; index += 1) {
    const theta = (index / segments) * Math.PI * 2;
    const position = frame.position.clone()
      .addScaledVector(frame.normal, Math.cos(theta) * radiusX)
      .addScaledVector(frame.binormal, Math.sin(theta) * radiusY);
    pushVector(positions, position);
    pushVector(normals, capNormal);
  }
  for (let index = 0; index < segments; index += 1) {
    const current = rimStart + index;
    const next = rimStart + ((index + 1) % segments);
    if (reverse) addTriangle(indices, owners, frame, centerIndex, next, current);
    else addTriangle(indices, owners, frame, centerIndex, current, next);
  }
  return offset;
}

function buildSmoothSweep(framesInput, {
  radiusX,
  radiusY,
  radialSegments,
  capStart,
  capEnd,
  ellipse,
  depiction,
}) {
  const frames = validFrames(framesInput);
  if (frames.length < 2) return null;
  const segments = Math.max(6, Math.floor(radialSegments));
  const positions = [];
  const normals = [];
  const indices = [];
  const owners = new OwnerTable();

  for (const frame of frames) {
    addSmoothSection(positions, normals, frame, radiusX, radiusY, segments, ellipse);
  }
  for (let row = 0; row < frames.length - 1; row += 1) {
    const current = row * segments;
    const next = (row + 1) * segments;
    for (let column = 0; column < segments; column += 1) {
      const a = current + column;
      const b = current + ((column + 1) % segments);
      const c = next + ((column + 1) % segments);
      const d = next + column;
      addQuad(indices, owners, frames[row], frames[row + 1], a, b, c, d);
    }
  }
  if (capStart) {
    addCap({
      positions, normals, indices, owners,
      frame: frames[0], radiusX, radiusY, segments, offset: 0, reverse: true,
    });
  }
  if (capEnd) {
    addCap({
      positions, normals, indices, owners,
      frame: frames[frames.length - 1], radiusX, radiusY, segments,
      offset: (frames.length - 1) * segments, reverse: false,
    });
  }
  return finalizeGeometry({ positions, normals, indices, owners, depiction });
}

/** Legacy thin loop tube with analytic radial normals. */
export function createLegacyLoopTubeGeometry(framesInput, {
  radius = 0.18,
  radialSegments = 10,
  capStart = true,
  capEnd = true,
} = {}) {
  return buildSmoothSweep(framesInput, {
    radiusX: Math.max(EPSILON, radius),
    radiusY: Math.max(EPSILON, radius),
    radialSegments,
    capStart,
    capEnd,
    ellipse: false,
    depiction: "legacy_endpoint_aware_loop_tube",
  });
}

/** Legacy broad, flat elliptical helix ribbon with analytic oval normals. */
export function createLegacyHelixEllipseGeometry(framesInput, {
  radius = 0.21,
  widthMultiple = 5.0,
  segments = 20,
} = {}) {
  const halfThickness = Math.max(EPSILON, radius);
  const halfWidth = Math.max(EPSILON, radius * widthMultiple);
  return buildSmoothSweep(framesInput, {
    radiusX: halfWidth,
    radiusY: halfThickness,
    radialSegments: segments,
    capStart: true,
    capEnd: true,
    ellipse: true,
    depiction: "legacy_ellipse_helix",
  });
}

function fitVector(coefficients, basis) {
  const output = new THREE.Vector3();
  for (let index = 0; index < coefficients.length; index += 1) {
    output.addScaledVector(coefficients[index], basis[index] || 0);
  }
  return output;
}

function lineFit(count, p0, p1) {
  const c0 = p0.clone();
  const c1 = p1.clone().sub(p0);
  return Array.from({ length: count + 1 }, (_, index) => {
    const t = index / count;
    return { position: fitVector([c0, c1], [1, t]), tangent: c1.clone() };
  });
}

function quadraticFit(count, p0, midpoint, p1) {
  const c0 = p0.clone();
  const c1 = p0.clone().multiplyScalar(-3).addScaledVector(midpoint, 4).addScaledVector(p1, -1);
  const c2 = p0.clone().multiplyScalar(2).addScaledVector(midpoint, -4).addScaledVector(p1, 2);
  return Array.from({ length: count + 1 }, (_, index) => {
    const t = index / count;
    return {
      position: fitVector([c0, c1, c2], [1, t, t * t]),
      tangent: fitVector([c1, c2], [1, 2 * t]),
    };
  });
}

function cubicFourPartFit(count, p0, p1, p2, p3) {
  const c0 = p0.clone();
  const c1 = p0.clone().multiplyScalar(-6.33).addScaledVector(p1, 8)
    .addScaledVector(p2, -2.67).addScaledVector(p3, 1);
  const c2 = p0.clone().multiplyScalar(10.67).addScaledVector(p1, -18.67)
    .addScaledVector(p2, 13.33).addScaledVector(p3, -5.33);
  const c3 = p0.clone().multiplyScalar(-5.33).addScaledVector(p1, 10.67)
    .addScaledVector(p2, -10.67).addScaledVector(p3, 5.33);
  return Array.from({ length: count + 1 }, (_, index) => {
    const t = index / count;
    return {
      position: fitVector([c0, c1, c2, c3], [1, t, t * t, t * t * t]),
      tangent: fitVector([c1, c2, c3], [1, 2 * t, 3 * t * t]),
    };
  });
}

function normalizeFittedFrame(base, positionCurve, normalCurve, previousNormal) {
  const tangent = safeUnit(positionCurve.tangent, base.tangent);
  let normal = projectPerpendicular(normalCurve.position, tangent);
  if (normal.lengthSq() < EPSILON) normal = projectPerpendicular(base.normal, tangent);
  if (normal.lengthSq() < EPSILON) normal = projectPerpendicular(base.binormal, tangent);
  if (normal.lengthSq() < EPSILON) normal = new THREE.Vector3(0, 1, 0);
  normal.normalize();
  if (previousNormal && normal.dot(previousNormal) < 0) normal.multiplyScalar(-1);
  let binormal = new THREE.Vector3().crossVectors(tangent, normal);
  if (binormal.lengthSq() < EPSILON) binormal = base.binormal.clone();
  binormal.normalize();
  normal = new THREE.Vector3().crossVectors(binormal, tangent).normalize();
  return Object.freeze({ ...base, position: positionCurve.position.clone(), tangent, normal, binormal });
}

/** Exact legacy zigzagFix-style beta-strand regularisation with preserved owners. */
export function fitFramesByLegacyZigzag(framesInput, smoothSegment = 20) {
  const path = validFrames(framesInput);
  if (path.length < 3) return Object.freeze(path);
  const raw = Math.max(4, Math.floor(smoothSegment));
  const n = raw % 2 ? raw + 1 : raw;
  const originalCount = Math.floor((path.length - 1) / (n + 1)) + 1;
  const anchors = [];
  for (let index = 0; index < originalCount; index += 1) {
    const frame = path[index * (n + 1)];
    if (frame) anchors.push(frame);
  }
  if (anchors.length < 2) return Object.freeze(path);

  const curveLength = (anchors.length - 1) * n + 1;
  const curveCount = Math.max(1, curveLength - 1);
  let positions;
  let normals;
  if (anchors.length < 5) {
    positions = lineFit(curveCount, anchors[0].position, anchors.at(-1).position);
    normals = lineFit(curveCount, anchors[0].normal, anchors.at(-1).normal);
  } else if (anchors.length < 8) {
    const middlePosition = anchors.length % 2
      ? anchors[(anchors.length - 1) / 2].position
      : anchors[anchors.length / 2 - 1].position.clone().add(anchors[anchors.length / 2].position).multiplyScalar(0.5);
    const middleNormal = anchors.length % 2
      ? anchors[(anchors.length - 1) / 2].normal
      : anchors[anchors.length / 2 - 1].normal.clone().add(anchors[anchors.length / 2].normal).multiplyScalar(0.5);
    positions = quadraticFit(curveCount, anchors[0].position, middlePosition, anchors.at(-1).position);
    normals = quadraticFit(curveCount, anchors[0].normal, middleNormal, anchors.at(-1).normal);
  } else {
    const quarter = anchors[Math.floor(0.25 * anchors.length)];
    const threeQuarter = anchors[Math.floor(0.75 * anchors.length)];
    positions = cubicFourPartFit(curveCount, anchors[0].position, quarter.position, threeQuarter.position, anchors.at(-1).position);
    normals = cubicFourPartFit(curveCount, anchors[0].normal, quarter.normal, threeQuarter.normal, anchors.at(-1).normal);
  }

  const fixed = [];
  let previousNormal = null;
  for (let index = 0; index < curveLength; index += 1) {
    const offset = fixed.length;
    const base = path[Math.min(path.length - 1, offset)];
    const frame = normalizeFittedFrame(base, positions[index], normals[index], previousNormal);
    fixed.push(frame);
    previousNormal = frame.normal;
    if ((index - n / 2) % n === 0) {
      const secondBase = path[Math.min(path.length - 1, offset + 1)] || base;
      const duplicate = normalizeFittedFrame(secondBase, positions[index], normals[index], previousNormal);
      fixed.push(duplicate);
      previousNormal = duplicate.normal;
    }
  }
  return Object.freeze(fixed);
}

function sectionCorners(frame, width, height) {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  return [
    frame.position.clone().addScaledVector(frame.normal, halfWidth).addScaledVector(frame.binormal, halfHeight),
    frame.position.clone().addScaledVector(frame.normal, -halfWidth).addScaledVector(frame.binormal, halfHeight),
    frame.position.clone().addScaledVector(frame.normal, -halfWidth).addScaledVector(frame.binormal, -halfHeight),
    frame.position.clone().addScaledVector(frame.normal, halfWidth).addScaledVector(frame.binormal, -halfHeight),
  ];
}

function appendHardSection(positions, normals, frame, width, height) {
  const corners = sectionCorners(frame, width, height);
  const faceDefinitions = [
    [0, 1, frame.binormal],
    [1, 2, frame.normal.clone().multiplyScalar(-1)],
    [2, 3, frame.binormal.clone().multiplyScalar(-1)],
    [3, 0, frame.normal],
  ];
  for (const [left, right, normal] of faceDefinitions) {
    pushVector(positions, corners[left]);
    pushVector(normals, safeUnit(normal));
    pushVector(positions, corners[right]);
    pushVector(normals, safeUnit(normal));
  }
}

function appendRectangularCap({ positions, normals, indices, owners, frame, width, height, reverse }) {
  const corners = sectionCorners(frame, width, height);
  const normal = safeUnit(frame.tangent).multiplyScalar(reverse ? -1 : 1);
  const start = positions.length / 3;
  for (const corner of corners) {
    pushVector(positions, corner);
    pushVector(normals, normal);
  }
  if (reverse) {
    addTriangle(indices, owners, frame, start, start + 3, start + 2);
    addTriangle(indices, owners, frame, start + 2, start + 1, start);
  } else {
    addTriangle(indices, owners, frame, start, start + 1, start + 2);
    addTriangle(indices, owners, frame, start + 2, start + 3, start);
  }
}

function arrowProgress(index, length) {
  if (length <= 2) return index / Math.max(1, length - 1);
  return index * 2 > length - 1 ? (index - 1) / (length - 2) : index / (length - 2);
}

function buildSheetSections(frames, options) {
  const segment = Math.max(4, Math.floor(options.smoothSegment));
  const n = segment % 2 ? segment + 1 : segment;
  const length = frames.length;
  let bodyEnd = length - (n + 1);
  let headStart = length - (n + 2);
  if (bodyEnd < 2 || headStart < 0) {
    headStart = Math.max(1, Math.floor(length * 0.66));
    bodyEnd = Math.max(1, headStart);
  }

  const sections = [];
  for (const frame of frames.slice(0, Math.max(1, bodyEnd))) {
    sections.push({ frame, width: options.bodyWidth, height: options.thickness });
  }
  const headFrames = frames.slice(Math.max(0, headStart));
  for (let index = 0; index < headFrames.length; index += 1) {
    const progress = THREE.MathUtils.clamp(arrowProgress(index, headFrames.length), 0, 1);
    // Preserve the legacy/Web3DMol width equation, including the widened base.
    const width = (1 - progress) * options.arrowBaseWidth + options.arrowTipWidth;
    sections.push({ frame: headFrames[index], width, height: options.arrowHeight });
  }
  return sections;
}

/** Legacy beta arrow with explicit hard face normals and C-terminal head. */
export function createLegacySheetArrowGeometry(framesInput, {
  bodyWidth = 2.0,
  thickness = 0.4,
  arrowBaseWidth = 3.6,
  arrowTipWidth = 0.4,
  arrowHeight = 0.4,
  smoothSegment = 20,
} = {}) {
  const regularized = fitFramesByLegacyZigzag(validFrames(framesInput), smoothSegment);
  if (regularized.length < 2) return null;
  const sections = buildSheetSections(regularized, {
    bodyWidth, thickness, arrowBaseWidth, arrowTipWidth, arrowHeight, smoothSegment,
  });
  if (sections.length < 2) return null;

  const positions = [];
  const normals = [];
  const indices = [];
  const owners = new OwnerTable();
  for (const section of sections) {
    appendHardSection(positions, normals, section.frame, section.width, section.height);
  }
  const verticesPerSection = 8;
  for (let row = 0; row < sections.length - 1; row += 1) {
    const current = row * verticesPerSection;
    const next = (row + 1) * verticesPerSection;
    for (let face = 0; face < 4; face += 1) {
      const offset = face * 2;
      addQuad(
        indices,
        owners,
        sections[row].frame,
        sections[row + 1].frame,
        current + offset,
        current + offset + 1,
        next + offset + 1,
        next + offset,
      );
    }
  }
  appendRectangularCap({
    positions, normals, indices, owners,
    frame: sections[0].frame,
    width: sections[0].width,
    height: sections[0].height,
    reverse: true,
  });
  const last = sections.at(-1);
  appendRectangularCap({
    positions, normals, indices, owners,
    frame: last.frame,
    width: last.width,
    height: last.height,
    reverse: false,
  });
  return finalizeGeometry({
    positions, normals, indices, owners,
    depiction: "legacy_fixed_sheet_arrow",
  });
}

export function createLegacyIsolatedResidueGeometry(frame, {
  radius = 0.18,
  widthSegments = 10,
  heightSegments = 7,
} = {}) {
  if (!isFiniteVector3(frame?.position)) return null;
  const geometry = new THREE.SphereGeometry(
    Math.max(EPSILON, radius),
    Math.max(6, Math.floor(widthSegments)),
    Math.max(4, Math.floor(heightSegments)),
  );
  geometry.translate(frame.position.x, frame.position.y, frame.position.z);
  computeValidatedBounds(geometry, {
    label: "Cartoon isolated residue",
    requireNormals: true,
    layer: "cartoon",
  });
  const triangleCount = geometry.index ? geometry.index.count / 3 : geometry.getAttribute("position").count / 3;
  const owner = ownerRecord(frame);
  geometry.userData.provrCartoonOwners = Object.freeze({
    componentIds: Object.freeze([owner.componentId]),
    atomIds: Object.freeze([owner.atomId]),
    chainIds: Object.freeze([owner.chainId]),
    triangleOwnerIndices: new Uint32Array(triangleCount),
  });
  geometry.userData.provrCartoonDepiction = "legacy_isolated_residue_sphere";
  return geometry;
}

export function resolveCartoonGeometryOwner(geometry, faceIndex) {
  const metadata = geometry?.userData?.provrCartoonOwners;
  if (!metadata || !Number.isInteger(faceIndex) || faceIndex < 0) return null;
  const ownerIndex = metadata.triangleOwnerIndices?.[faceIndex];
  if (!Number.isInteger(ownerIndex)) return null;
  return Object.freeze({
    componentId: metadata.componentIds?.[ownerIndex] || null,
    atomId: metadata.atomIds?.[ownerIndex] || null,
    chainId: metadata.chainIds?.[ownerIndex] || null,
  });
}
