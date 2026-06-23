import * as THREE from "three";
import { PolymerType, SecondaryStructureType } from "../../../domain/molecular/MolecularConstants.js";

const BACKBONE_NAMES = Object.freeze({ N: "N", CA: "CA", C: "C" });
const MIN_RUN_LENGTH = Object.freeze({
  [SecondaryStructureType.HELIX]: 3,
  [SecondaryStructureType.SHEET]: 2,
});

function componentMap(topology) {
  return new Map(topology.listComponents().map((component) => [component.componentId, component]));
}

function atomMap(topology) {
  return new Map(topology.listAtoms().map((atom) => [atom.atomId, atom]));
}

function atomByName(component, atoms, name) {
  for (const atomId of component.atomIds) {
    const atom = atoms.get(atomId);
    if (atom?.normalizedName === name) return atom;
  }
  return null;
}

function coordinate(model, atom) {
  if (!atom) return null;
  const point = model.coordinates.get(atom.atomIndex);
  return new THREE.Vector3(point.x, point.y, point.z);
}

function dihedralDegrees(a, b, c, d) {
  if (![a, b, c, d].every((point) => point instanceof THREE.Vector3)) return null;
  const b0 = a.clone().sub(b);
  const b1 = c.clone().sub(b);
  const b2 = d.clone().sub(c);
  const length = b1.length();
  if (length < 1e-8) return null;
  b1.multiplyScalar(1 / length);
  const v = b0.addScaledVector(b1, -b0.dot(b1));
  const w = b2.addScaledVector(b1, -b2.dot(b1));
  if (v.lengthSq() < 1e-12 || w.lengthSq() < 1e-12) return null;
  const x = v.dot(w);
  const y = new THREE.Vector3().crossVectors(b1, v).dot(w);
  return THREE.MathUtils.radToDeg(Math.atan2(y, x));
}

function classifyBackbone(phi, psi) {
  if (phi == null || psi == null) return SecondaryStructureType.LOOP;
  const helix = phi >= -125 && phi <= -25 && psi >= -95 && psi <= 45;
  if (helix) return SecondaryStructureType.HELIX;
  const sheet = phi >= -180 && phi <= -55 && (psi >= 55 || psi <= -125);
  return sheet ? SecondaryStructureType.SHEET : SecondaryStructureType.LOOP;
}

function bridgeSingleResidueGaps(types) {
  const result = [...types];
  for (let index = 1; index < result.length - 1; index += 1) {
    if (
      result[index] === SecondaryStructureType.LOOP
      && result[index - 1] === result[index + 1]
      && result[index - 1] !== SecondaryStructureType.LOOP
    ) {
      result[index] = result[index - 1];
    }
  }
  return result;
}

function enforceMinimumRuns(types) {
  const result = [...types];
  let start = 0;
  while (start < result.length) {
    let end = start + 1;
    while (end < result.length && result[end] === result[start]) end += 1;
    const type = result[start];
    const minimum = MIN_RUN_LENGTH[type] ?? 1;
    if (type !== SecondaryStructureType.LOOP && end - start < minimum) {
      for (let index = start; index < end; index += 1) result[index] = SecondaryStructureType.LOOP;
    }
    start = end;
  }
  return result;
}

function explicitAssignments(model) {
  const assignments = new Map();
  for (const component of model.topology.listComponents()) {
    if (component.polymerType !== PolymerType.PROTEIN) continue;
    assignments.set(component.componentId, component.secondaryStructure ?? SecondaryStructureType.LOOP);
  }
  return assignments;
}

/**
 * Resolves protein secondary-structure semantics for visual projection.
 * Explicit PDB/mmCIF annotations remain authoritative. When a structure does
 * not contain any explicit secondary-structure ranges, a deterministic
 * backbone torsion fallback is used without mutating the molecular domain.
 */
export class SecondaryStructureResolver {
  resolve(model) {
    model.assertIntegrity();
    const components = componentMap(model.topology);
    const atoms = atomMap(model.topology);
    const explicitRangeCount = model.topology.secondaryStructureCount;
    if (explicitRangeCount > 0) {
      const assignments = explicitAssignments(model);
      return Object.freeze({
        assignments,
        source: "explicit_source_annotations",
        explicitRangeCount,
        inferredResidueCount: 0,
        counts: this.#count(assignments),
      });
    }

    const assignments = new Map();
    let inferredResidueCount = 0;
    for (const chain of model.topology.listChains()) {
      if (chain.polymerType !== PolymerType.PROTEIN) continue;
      const residues = chain.componentIds
        .map((componentId) => components.get(componentId))
        .filter(Boolean);
      const records = residues.map((component) => ({
        component,
        n: coordinate(model, atomByName(component, atoms, BACKBONE_NAMES.N)),
        ca: coordinate(model, atomByName(component, atoms, BACKBONE_NAMES.CA)),
        c: coordinate(model, atomByName(component, atoms, BACKBONE_NAMES.C)),
      }));
      const rawTypes = records.map((record, index) => {
        const previous = records[index - 1];
        const next = records[index + 1];
        const phi = previous ? dihedralDegrees(previous.c, record.n, record.ca, record.c) : null;
        const psi = next ? dihedralDegrees(record.n, record.ca, record.c, next.n) : null;
        return classifyBackbone(phi, psi);
      });
      const resolvedTypes = enforceMinimumRuns(bridgeSingleResidueGaps(rawTypes));
      resolvedTypes.forEach((type, index) => {
        assignments.set(records[index].component.componentId, type);
        if (type !== SecondaryStructureType.LOOP) inferredResidueCount += 1;
      });
    }

    return Object.freeze({
      assignments,
      source: "backbone_torsion_inference",
      explicitRangeCount: 0,
      inferredResidueCount,
      counts: this.#count(assignments),
    });
  }

  #count(assignments) {
    const counts = {
      [SecondaryStructureType.HELIX]: 0,
      [SecondaryStructureType.SHEET]: 0,
      [SecondaryStructureType.LOOP]: 0,
      [SecondaryStructureType.UNKNOWN]: 0,
    };
    for (const type of assignments.values()) counts[type] = (counts[type] ?? 0) + 1;
    return Object.freeze(counts);
  }
}
