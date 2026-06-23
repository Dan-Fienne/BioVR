import * as THREE from "three";

function assertFinite(values, label) {
  for (let index = 0; index < values.length; index += 1) {
    if (!Number.isFinite(values[index])) throw new RangeError(`${label} contains a non-finite value at ${index}`);
  }
}

function ownerIndex(ownerIds, ownerId) {
  let index = ownerIds.indexOf(ownerId);
  if (index >= 0) return index;
  ownerIds.push(ownerId);
  return ownerIds.length - 1;
}

/** Explicit parallel-transport tube sweep for the sugar-phosphate rail. */
export class NucleicBackboneGeometryBuilder {
  build(frameField, { radius, radialSegments, capSegments = 3 }) {
    const frames = frameField.frames;
    if (frames.length < 2) return null;
    const segments = Math.max(6, Math.floor(radialSegments));
    const positions = [];
    const normals = [];
    const indices = [];
    const componentIds = [];
    const atomIds = [];
    const triangleOwnerIndices = [];

    for (const frame of frames) {
      for (let radial = 0; radial < segments; radial += 1) {
        const angle = (radial / segments) * Math.PI * 2;
        const direction = frame.normal.clone().multiplyScalar(Math.cos(angle))
          .addScaledVector(frame.binormal, Math.sin(angle)).normalize();
        const point = frame.position.clone().addScaledVector(direction, radius);
        positions.push(point.x, point.y, point.z);
        normals.push(direction.x, direction.y, direction.z);
      }
    }

    for (let frameIndex = 0; frameIndex < frames.length - 1; frameIndex += 1) {
      const current = frameIndex * segments;
      const next = (frameIndex + 1) * segments;
      const owner = frames[frameIndex + 1].owner ?? frames[frameIndex].owner;
      const componentOwner = ownerIndex(componentIds, owner?.component?.componentId ?? "");
      if (owner?.atom?.atomId && !atomIds.includes(owner.atom.atomId)) atomIds.push(owner.atom.atomId);
      for (let radial = 0; radial < segments; radial += 1) {
        const radialNext = (radial + 1) % segments;
        indices.push(current + radial, next + radial, current + radialNext);
        triangleOwnerIndices.push(componentOwner);
        indices.push(current + radialNext, next + radial, next + radialNext);
        triangleOwnerIndices.push(componentOwner);
      }
    }

    const appendRoundedCap = (frameIndex, outwardSign) => {
      const frame = frames[frameIndex];
      const outward = frame.tangent.clone().multiplyScalar(outwardSign);
      const owner = ownerIndex(componentIds, frame.owner?.component?.componentId ?? "");
      const pole = frame.position.clone().addScaledVector(outward, radius);
      const poleIndex = positions.length / 3;
      positions.push(pole.x, pole.y, pole.z);
      normals.push(outward.x, outward.y, outward.z);
      const ringStarts = [];
      const latitudeCount = Math.max(2, Math.floor(capSegments));
      for (let latitude = 1; latitude < latitudeCount; latitude += 1) {
        const phi = latitude / latitudeCount * Math.PI * 0.5;
        const center = frame.position.clone().addScaledVector(outward, radius * Math.cos(phi));
        const ringRadius = radius * Math.sin(phi);
        const ringStart = positions.length / 3;
        ringStarts.push(ringStart);
        for (let radial = 0; radial < segments; radial += 1) {
          const angle = radial / segments * Math.PI * 2;
          const radialDirection = frame.normal.clone().multiplyScalar(Math.cos(angle))
            .addScaledVector(frame.binormal, Math.sin(angle));
          const point = center.clone().addScaledVector(radialDirection, ringRadius);
          const normal = point.clone().sub(frame.position).normalize();
          positions.push(point.x, point.y, point.z);
          normals.push(normal.x, normal.y, normal.z);
        }
      }
      ringStarts.push(frameIndex * segments);
      const firstRing = ringStarts[0];
      for (let radial = 0; radial < segments; radial += 1) {
        const next = (radial + 1) % segments;
        if (outwardSign > 0) indices.push(poleIndex, firstRing + radial, firstRing + next);
        else indices.push(poleIndex, firstRing + next, firstRing + radial);
        triangleOwnerIndices.push(owner);
      }
      for (let ringIndex = 0; ringIndex < ringStarts.length - 1; ringIndex += 1) {
        const inner = ringStarts[ringIndex];
        const outer = ringStarts[ringIndex + 1];
        for (let radial = 0; radial < segments; radial += 1) {
          const next = (radial + 1) % segments;
          if (outwardSign > 0) {
            indices.push(inner + radial, outer + radial, inner + next);
            indices.push(inner + next, outer + radial, outer + next);
          } else {
            indices.push(inner + radial, inner + next, outer + radial);
            indices.push(inner + next, outer + next, outer + radial);
          }
          triangleOwnerIndices.push(owner, owner);
        }
      }
    };
    appendRoundedCap(0, -1);
    appendRoundedCap(frames.length - 1, 1);

    assertFinite(positions, "Nucleic backbone positions");
    assertFinite(normals, "Nucleic backbone normals");
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geometry.setIndex(indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    geometry.userData.provrNucleic = Object.freeze({
      depiction: "parallel_transport_sugar_phosphate_rail",
      implementation: "provr_nucleic_architecture_v2",
    });
    geometry.userData.provrNucleicOwners = Object.freeze({
      componentIds: Object.freeze([...componentIds]),
      atomIds: Object.freeze([...atomIds]),
      triangleOwnerIndices: Object.freeze([...triangleOwnerIndices]),
    });
    return geometry;
  }
}
