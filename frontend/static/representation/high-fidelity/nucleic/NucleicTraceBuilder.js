import * as THREE from "three";

const MIN_POINT_DISTANCE = 0.12;
const MAX_O3_P_DISTANCE = 3.2;
const MAX_FALLBACK_DISTANCE = 8.2;

function finite(point) {
  return Boolean(point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z));
}

function appendAnchor(target, record, atomKey) {
  const atom = record.atoms[atomKey];
  const point = record.positions[atomKey];
  if (!atom || !finite(point)) return;
  const previous = target[target.length - 1];
  if (previous && previous.point.distanceToSquared(point) < MIN_POINT_DISTANCE * MIN_POINT_DISTANCE) return;
  target.push(Object.freeze({
    point: point.clone(),
    atom,
    component: record.component,
    chain: record.chain,
    record,
    role: atomKey,
  }));
}

function anchorsFor(record) {
  // A nucleic cartoon rail is a smooth chain-level abstraction, not an atom-by-atom
  // trace around every sugar. Deposited phosphate positions are authoritative when
  // available; C4'/C3'/O3' are deterministic fallbacks for sparse structures.
  const result = [];
  for (const role of ["p", "c4", "c3", "o3", "c5", "c1"]) {
    appendAnchor(result, record, role);
    if (result.length > 0) break;
  }
  return result;
}

function sequenceBreak(previous, current) {
  if (!Number.isFinite(previous?.residueSequence) || !Number.isFinite(current?.residueSequence)) return false;
  return Math.abs(current.residueSequence - previous.residueSequence) > 1;
}

function geometricBreak(previous, current) {
  const previousPoint = previous.positions.o3 ?? previous.positions.c3 ?? previous.positions.c4;
  const currentPoint = current.positions.p ?? current.positions.o5 ?? current.positions.c4;
  if (!finite(previousPoint) || !finite(currentPoint)) return true;
  const threshold = previous.positions.o3 && current.positions.p ? MAX_O3_P_DISTANCE : MAX_FALLBACK_DISTANCE;
  return previousPoint.distanceTo(currentPoint) > threshold;
}

function commit(target, chain, controls) {
  if (controls.length < 2) return;
  target.push(Object.freeze({ chain, controls: Object.freeze([...controls]) }));
}

function ownerForParameter(controls, parameter) {
  const scaled = parameter * Math.max(1, controls.length - 1);
  return controls[Math.min(controls.length - 1, Math.max(0, Math.round(scaled)))];
}

function safeTangent(curve, parameter, samples, index) {
  const tangent = curve.getTangent(parameter);
  if (finite(tangent) && tangent.lengthSq() > 1e-10) return tangent.normalize();
  const previous = samples[index - 1]?.position;
  const nextParameter = Math.min(1, parameter + 1 / Math.max(8, samples.length));
  const next = curve.getPoint(nextParameter);
  if (previous && finite(next) && previous.distanceToSquared(next) > 1e-10) return next.sub(previous).normalize();
  return new THREE.Vector3(1, 0, 0);
}

/** Builds smooth trace samples from deposited phosphate/sugar anchors. */
export class NucleicTraceBuilder {
  build(chainRecord, { samplesPerAnchor = 3 } = {}) {
    const segments = [];
    let controls = [];
    let previousRecord = null;
    for (const record of chainRecord.records) {
      if (!record.hasBackbone) {
        commit(segments, chainRecord.chain, controls);
        controls = [];
        previousRecord = null;
        continue;
      }
      if (previousRecord && (sequenceBreak(previousRecord, record) || geometricBreak(previousRecord, record))) {
        commit(segments, chainRecord.chain, controls);
        controls = [];
      }
      controls.push(...anchorsFor(record));
      previousRecord = record;
    }
    commit(segments, chainRecord.chain, controls);

    return Object.freeze(segments.map((segment) => {
      const points = segment.controls.map((control) => control.point.clone());
      const curve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.5);
      const sampleCount = Math.max(2, (points.length - 1) * Math.max(2, samplesPerAnchor) + 1);
      const samples = [];
      for (let index = 0; index < sampleCount; index += 1) {
        const parameter = index / (sampleCount - 1);
        const position = curve.getPoint(parameter);
        if (!finite(position)) throw new RangeError("Nucleic trace produced a non-finite position");
        const owner = ownerForParameter(segment.controls, parameter);
        samples.push({ position, owner });
      }
      for (let index = 0; index < samples.length; index += 1) {
        const parameter = index / (samples.length - 1);
        samples[index].tangent = safeTangent(curve, parameter, samples, index);
        Object.freeze(samples[index]);
      }
      return Object.freeze({
        chain: segment.chain,
        controls: segment.controls,
        samples: Object.freeze(samples),
      });
    }));
  }
}
