import * as THREE from "three";

const EPSILON = 1e-10;

function finite(vector) {
  return Boolean(vector && Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z));
}

function assertFinite(values, label) {
  for (let index = 0; index < values.length; index += 1) {
    if (!Number.isFinite(values[index])) throw new RangeError(`${label} contains a non-finite value at ${index}`);
  }
}

function cross2(origin, a, b) {
  return (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
}

function convexHull(points) {
  if (points.length <= 2) return [...points];
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const lower = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], point) <= 1e-8) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const point = sorted[index];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], point) <= 1e-8) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function roundedOutline(points, cornerFraction = 0.18, steps = 2) {
  const result = [];
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[(index - 1 + points.length) % points.length];
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const start = current.clone().lerp(previous, cornerFraction);
    const end = current.clone().lerp(next, cornerFraction);
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      const first = start.clone().lerp(current, t);
      const second = current.clone().lerp(end, t);
      result.push(first.lerp(second, t));
    }
  }
  return result;
}

function polygonCenter(points) {
  const center = new THREE.Vector2();
  for (const point of points) center.add(point);
  return center.multiplyScalar(1 / points.length);
}

function pushWorld(positions, normals, point, normal) {
  positions.push(point.x, point.y, point.z);
  normals.push(normal.x, normal.y, normal.z);
  return positions.length / 3 - 1;
}

function ownerIndex(componentIds, componentId) {
  let index = componentIds.indexOf(componentId);
  if (index >= 0) return index;
  componentIds.push(componentId);
  return componentIds.length - 1;
}

function frameFor(record, previousNormal = null) {
  const center = record.baseCenter ?? record.positions.glycosidic;
  const sugar = record.sugarPoint;
  if (!center || !sugar) return null;
  let normal = record.baseNormal?.clone() ?? null;
  const radial = center.clone().sub(sugar);
  if (radial.lengthSq() < EPSILON) return null;
  radial.normalize();
  if ((!normal || normal.lengthSq() < EPSILON) && previousNormal) {
    normal = previousNormal.clone().addScaledVector(radial, -previousNormal.dot(radial));
    if (normal.lengthSq() < EPSILON) normal = null;
  }
  if (!normal || normal.lengthSq() < EPSILON) {
    const axis = Math.abs(radial.z) < 0.8 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    normal = new THREE.Vector3().crossVectors(radial, axis).normalize();
  }
  normal.addScaledVector(radial, -normal.dot(radial));
  if (normal.lengthSq() < EPSILON) return null;
  normal.normalize();
  if (previousNormal && normal.dot(previousNormal) < 0) normal.multiplyScalar(-1);
  const lateral = new THREE.Vector3().crossVectors(normal, radial).normalize();
  normal = new THREE.Vector3().crossVectors(radial, lateral).normalize();
  return Object.freeze({ center: center.clone(), radial, lateral, normal });
}

function localRing(record, frame, margin) {
  const points = record.ringPoints.length >= 3
    ? record.ringPoints.map((point) => {
      const delta = point.clone().sub(frame.center);
      return new THREE.Vector2(delta.dot(frame.radial), delta.dot(frame.lateral));
    })
    : [];
  let hull = convexHull(points);
  if (hull.length < 3) {
    const halfLength = record.family === "purine" ? 1.75 : 1.45;
    const halfWidth = record.family === "purine" ? 1.15 : 1.05;
    hull = [
      new THREE.Vector2(-halfLength, -halfWidth),
      new THREE.Vector2(halfLength, -halfWidth),
      new THREE.Vector2(halfLength, halfWidth),
      new THREE.Vector2(-halfLength, halfWidth),
    ];
  }
  const center = polygonCenter(hull);
  hull = hull.map((point) => {
    const direction = point.clone().sub(center);
    const length = direction.length();
    return length > EPSILON ? point.clone().addScaledVector(direction, margin / length) : point.clone();
  });
  return roundedOutline(hull, 0.17, 3);
}

function worldPoint(frame, local, normalOffset = 0) {
  return frame.center.clone()
    .addScaledVector(frame.radial, local.x)
    .addScaledVector(frame.lateral, local.y)
    .addScaledVector(frame.normal, normalOffset);
}

function addPlate(record, frame, style, buffers) {
  const outline = localRing(record, frame, style.baseMargin);
  if (outline.length < 3) return 0;
  const center2 = polygonCenter(outline);
  const topOutline = outline.map((point) => center2.clone().lerp(point, 1 - style.baseBevel));
  const bottomOutline = topOutline.map((point) => point.clone());
  const halfThickness = style.baseThickness * 0.5;
  const owner = ownerIndex(buffers.componentIds, record.componentId);
  const firstTriangle = buffers.triangleOwnerIndices.length;

  const topCenter = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, center2, halfThickness), frame.normal);
  const topRing = topOutline.map((point) => pushWorld(
    buffers.positions, buffers.normals, worldPoint(frame, point, halfThickness), frame.normal,
  ));
  for (let index = 0; index < topRing.length; index += 1) {
    buffers.indices.push(topCenter, topRing[index], topRing[(index + 1) % topRing.length]);
    buffers.triangleOwnerIndices.push(owner);
  }

  const bottomNormal = frame.normal.clone().multiplyScalar(-1);
  const bottomCenter = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, center2, -halfThickness), bottomNormal);
  const bottomRing = bottomOutline.map((point) => pushWorld(
    buffers.positions, buffers.normals, worldPoint(frame, point, -halfThickness), bottomNormal,
  ));
  for (let index = 0; index < bottomRing.length; index += 1) {
    buffers.indices.push(bottomCenter, bottomRing[(index + 1) % bottomRing.length], bottomRing[index]);
    buffers.triangleOwnerIndices.push(owner);
  }

  for (let index = 0; index < outline.length; index += 1) {
    const next = (index + 1) % outline.length;
    const edge = worldPoint(frame, outline[next]).sub(worldPoint(frame, outline[index]));
    const outward = new THREE.Vector3().crossVectors(edge, frame.normal).normalize();
    const topBevelNormal = outward.clone().addScaledVector(frame.normal, 0.55).normalize();
    const bottomBevelNormal = outward.clone().addScaledVector(frame.normal, -0.55).normalize();
    const topA = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, topOutline[index], halfThickness), topBevelNormal);
    const topB = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, topOutline[next], halfThickness), topBevelNormal);
    const outerB = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, outline[next], 0), topBevelNormal);
    const outerA = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, outline[index], 0), topBevelNormal);
    buffers.indices.push(topA, topB, outerB, topA, outerB, outerA);
    buffers.triangleOwnerIndices.push(owner, owner);

    const outerA2 = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, outline[index], 0), bottomBevelNormal);
    const outerB2 = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, outline[next], 0), bottomBevelNormal);
    const bottomB = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, bottomOutline[next], -halfThickness), bottomBevelNormal);
    const bottomA = pushWorld(buffers.positions, buffers.normals, worldPoint(frame, bottomOutline[index], -halfThickness), bottomBevelNormal);
    buffers.indices.push(outerA2, outerB2, bottomB, outerA2, bottomB, bottomA);
    buffers.triangleOwnerIndices.push(owner, owner);
  }

  return buffers.triangleOwnerIndices.length - firstTriangle;
}

function perpendicularAxis(direction, preferred) {
  const projected = preferred.clone().addScaledVector(direction, -preferred.dot(direction));
  if (projected.lengthSq() > EPSILON) return projected.normalize();
  const fallback = Math.abs(direction.z) < 0.8 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  return new THREE.Vector3().crossVectors(direction, fallback).normalize();
}

function addStem(record, frame, style, buffers) {
  const start = record.positions.c1 ?? record.sugarPoint;
  const end = record.positions.glycosidic;
  if (!start || !end || start.distanceToSquared(end) < 0.12 * 0.12) return 0;
  const direction = end.clone().sub(start).normalize();
  const normal = perpendicularAxis(direction, frame.normal);
  const binormal = new THREE.Vector3().crossVectors(direction, normal).normalize();
  const radialSegments = Math.max(6, style.stemRadialSegments);
  const owner = ownerIndex(buffers.componentIds, record.componentId);
  const firstTriangle = buffers.triangleOwnerIndices.length;
  const ringStarts = [];
  for (const center of [start, end]) {
    const ringStart = buffers.positions.length / 3;
    ringStarts.push(ringStart);
    for (let radial = 0; radial < radialSegments; radial += 1) {
      const angle = radial / radialSegments * Math.PI * 2;
      const radialDirection = normal.clone().multiplyScalar(Math.cos(angle))
        .addScaledVector(binormal, Math.sin(angle)).normalize();
      pushWorld(
        buffers.positions,
        buffers.normals,
        center.clone().addScaledVector(radialDirection, style.stemRadius),
        radialDirection,
      );
    }
  }
  for (let radial = 0; radial < radialSegments; radial += 1) {
    const next = (radial + 1) % radialSegments;
    buffers.indices.push(ringStarts[0] + radial, ringStarts[1] + radial, ringStarts[0] + next);
    buffers.triangleOwnerIndices.push(owner);
    buffers.indices.push(ringStarts[0] + next, ringStarts[1] + radial, ringStarts[1] + next);
    buffers.triangleOwnerIndices.push(owner);
  }
  return buffers.triangleOwnerIndices.length - firstTriangle;
}

/** Builds merged, plane-faithful base plates and glycosidic stems per chain. */
export class NucleicBaseGeometryBuilder {
  build(chainRecord, style) {
    const buffers = {
      positions: [], normals: [], indices: [],
      componentIds: [], atomIds: [], triangleOwnerIndices: [],
    };
    let previousNormal = null;
    let bases = 0;
    let stems = 0;
    let signCorrections = 0;
    let fallbackPlanes = 0;

    for (const record of chainRecord.records) {
      if (!record.hasBase) continue;
      const frame = frameFor(record, previousNormal);
      if (!frame || !finite(frame.normal)) continue;
      if (record.baseNormal && previousNormal && record.baseNormal.dot(previousNormal) < 0) signCorrections += 1;
      if (!record.baseNormal) fallbackPlanes += 1;
      previousNormal = frame.normal.clone();
      if (addStem(record, frame, style, buffers) > 0) stems += 1;
      if (addPlate(record, frame, style, buffers) > 0) bases += 1;
      for (const atom of [record.atoms.c1, record.atoms.glycosidic, ...record.ringAtoms]) {
        if (atom?.atomId && !buffers.atomIds.includes(atom.atomId)) buffers.atomIds.push(atom.atomId);
      }
    }

    if (buffers.indices.length === 0) return Object.freeze({ geometry: null, diagnostics: Object.freeze({ bases, stems, signCorrections, fallbackPlanes }) });
    assertFinite(buffers.positions, "Nucleic base positions");
    assertFinite(buffers.normals, "Nucleic base normals");
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(buffers.positions, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(buffers.normals, 3));
    geometry.setIndex(buffers.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    geometry.userData.provrNucleic = Object.freeze({
      depiction: "deposited_ring_plane_beveled_base",
      connector: "glycosidic_stem",
      implementation: "provr_nucleic_architecture_v2",
    });
    geometry.userData.provrNucleicOwners = Object.freeze({
      componentIds: Object.freeze([...buffers.componentIds]),
      atomIds: Object.freeze([...buffers.atomIds]),
      triangleOwnerIndices: Object.freeze([...buffers.triangleOwnerIndices]),
    });
    return Object.freeze({
      geometry,
      diagnostics: Object.freeze({ bases, stems, signCorrections, fallbackPlanes }),
    });
  }
}
