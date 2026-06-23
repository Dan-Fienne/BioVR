import * as THREE from "three";

const EPSILON = 1e-10;

function finite(vector) {
  return Boolean(vector && Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z));
}

function normalizeOrNull(vector) {
  if (!finite(vector) || vector.lengthSq() < EPSILON) return null;
  return vector.clone().normalize();
}

function leastAlignedAxis(tangent) {
  const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  axes.sort((a, b) => Math.abs(a.dot(tangent)) - Math.abs(b.dot(tangent)));
  return axes[0];
}

function projectNormal(direction, tangent) {
  if (!direction) return null;
  const projected = direction.clone().addScaledVector(tangent, -direction.dot(tangent));
  return normalizeOrNull(projected);
}

function naturalDirection(sample) {
  const record = sample.owner?.record;
  if (!record) return null;
  const origin = record.sugarPoint ?? record.positions.c4 ?? record.positions.c3;
  const target = record.baseCenter ?? record.positions.glycosidic;
  if (!origin || !target) return null;
  return normalizeOrNull(target.clone().sub(origin));
}

function transportedNormal(previous, tangent) {
  const rotation = new THREE.Quaternion().setFromUnitVectors(previous.tangent, tangent);
  return projectNormal(previous.normal.clone().applyQuaternion(rotation), tangent);
}

/** Creates a rotation-minimising orthonormal frame field for nucleic rails. */
export class NucleicFrameFieldBuilder {
  build(trace) {
    const frames = [];
    let naturalFrames = 0;
    let transportedFrames = 0;
    let signCorrections = 0;
    let previous = null;

    for (const sample of trace.samples) {
      const tangent = normalizeOrNull(sample.tangent);
      if (!tangent) throw new RangeError("Nucleic trace contains a degenerate tangent");
      const deposited = projectNormal(naturalDirection(sample), tangent);
      let normal = previous ? transportedNormal(previous, tangent) : null;
      if (deposited) {
        if (normal && deposited.dot(normal) < 0) {
          deposited.multiplyScalar(-1);
          signCorrections += 1;
        }
        if (normal) normal.lerp(deposited, 0.24).normalize();
        else normal = deposited;
        naturalFrames += 1;
      } else {
        transportedFrames += 1;
      }
      if (!normal) {
        const axis = leastAlignedAxis(tangent);
        normal = new THREE.Vector3().crossVectors(tangent, axis).normalize();
      }
      normal = projectNormal(normal, tangent);
      if (!normal) throw new RangeError("Nucleic frame normal could not be resolved");
      const binormal = new THREE.Vector3().crossVectors(tangent, normal).normalize();
      normal = new THREE.Vector3().crossVectors(binormal, tangent).normalize();
      if (!finite(normal) || !finite(binormal)) throw new RangeError("Nucleic frame contains non-finite axes");
      const frame = Object.freeze({
        position: sample.position.clone(),
        tangent,
        normal,
        binormal,
        owner: sample.owner,
      });
      frames.push(frame);
      previous = frame;
    }

    return Object.freeze({
      chain: trace.chain,
      frames: Object.freeze(frames),
      diagnostics: Object.freeze({ naturalFrames, transportedFrames, signCorrections }),
    });
  }
}
