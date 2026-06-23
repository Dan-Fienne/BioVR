import * as THREE from "three";
import { PolymerType } from "../../../domain/molecular/MolecularConstants.js";

const NUCLEIC_TYPES = new Set([
  PolymerType.DNA,
  PolymerType.RNA,
  PolymerType.DNA_RNA_HYBRID,
]);

const ATOM_NAMES = Object.freeze({
  phosphate: Object.freeze(["P"]),
  o5: Object.freeze(["O5'"]),
  c5: Object.freeze(["C5'"]),
  c4: Object.freeze(["C4'"]),
  c3: Object.freeze(["C3'"]),
  o3: Object.freeze(["O3'"]),
  c1: Object.freeze(["C1'"]),
});

const PURINE_NAMES = new Set(["A", "DA", "ADE", "G", "DG", "GUA", "I", "DI"]);
const PYRIMIDINE_NAMES = new Set(["C", "DC", "CYT", "T", "DT", "THY", "U", "DU", "URI"]);

const PURINE_PERIMETER = Object.freeze(["N9", "C8", "N7", "C5", "C6", "N1", "C2", "N3", "C4"]);
const PYRIMIDINE_PERIMETER = Object.freeze(["N1", "C2", "N3", "C4", "C5", "C6"]);
const MIN_RING_POINTS = 3;

function isFiniteVector(vector) {
  return Boolean(
    vector
    && Number.isFinite(vector.x)
    && Number.isFinite(vector.y)
    && Number.isFinite(vector.z)
  );
}

function positionFor(model, atom) {
  if (!atom) return null;
  const value = model.coordinates.get(atom.atomIndex);
  const point = new THREE.Vector3(value.x, value.y, value.z);
  return isFiniteVector(point) ? point : null;
}

function createAtomIndex(topology) {
  const result = new Map();
  for (const atom of topology.listAtoms()) result.set(atom.atomId, atom);
  return result;
}

function atomsByName(component, atoms) {
  const result = new Map();
  for (const atomId of component.atomIds) {
    const atom = atoms.get(atomId);
    if (atom && !result.has(atom.normalizedName)) result.set(atom.normalizedName, atom);
  }
  return result;
}

function firstNamed(index, names) {
  for (const name of names) {
    const atom = index.get(name);
    if (atom) return atom;
  }
  return null;
}

function familyFor(componentName, index) {
  const name = String(componentName || "").trim().toUpperCase();
  if (PURINE_NAMES.has(name)) return "purine";
  if (PYRIMIDINE_NAMES.has(name)) return "pyrimidine";
  const purineCount = PURINE_PERIMETER.filter((atomName) => index.has(atomName)).length;
  const pyrimidineCount = PYRIMIDINE_PERIMETER.filter((atomName) => index.has(atomName)).length;
  if (purineCount >= 5 && purineCount > pyrimidineCount) return "purine";
  if (pyrimidineCount >= 4) return "pyrimidine";
  return "unknown";
}

function orderedRingAtoms(family, index) {
  const names = family === "purine" ? PURINE_PERIMETER : PYRIMIDINE_PERIMETER;
  return names.map((name) => index.get(name)).filter(Boolean);
}

function centroid(points) {
  if (points.length === 0) return null;
  const center = new THREE.Vector3();
  for (const point of points) center.add(point);
  center.multiplyScalar(1 / points.length);
  return center;
}

function polygonNormal(points, center) {
  if (points.length < MIN_RING_POINTS || !center) return null;
  const normal = new THREE.Vector3();
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index].clone().sub(center);
    const next = points[(index + 1) % points.length].clone().sub(center);
    normal.add(new THREE.Vector3().crossVectors(current, next));
  }
  if (normal.lengthSq() < 1e-10) {
    let best = null;
    let bestLengthSq = 0;
    for (let first = 0; first < points.length - 1; first += 1) {
      const a = points[first].clone().sub(center);
      for (let second = first + 1; second < points.length; second += 1) {
        const b = points[second].clone().sub(center);
        const candidate = new THREE.Vector3().crossVectors(a, b);
        if (candidate.lengthSq() > bestLengthSq) {
          best = candidate;
          bestLengthSq = candidate.lengthSq();
        }
      }
    }
    if (!best || bestLengthSq < 1e-10) return null;
    normal.copy(best);
  }
  return normal.normalize();
}

function normalizedResidueSequence(component) {
  const value = component.sourceIdentifiers?.authSeqId ?? component.sourceIdentifiers?.labelSeqId;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * Resolves deposited nucleotide atoms into immutable chain-local records.
 * It does not infer topology or base pairing and never mutates Molecular Domain data.
 */
export class NucleicChainResolver {
  resolve(model) {
    const topology = model.topology;
    const atoms = createAtomIndex(topology);
    const components = new Map(topology.listComponents().map((component) => [component.componentId, component]));
    const chains = [];
    const diagnostics = {
      resolvedChains: 0,
      resolvedNucleotides: 0,
      skippedNucleotides: 0,
      missingBackboneAnchors: 0,
      missingBasePlanes: 0,
      hybridChains: 0,
    };

    for (const chain of topology.listChains()) {
      if (!NUCLEIC_TYPES.has(chain.polymerType)) continue;
      const records = [];
      for (const componentId of chain.componentIds) {
        const component = components.get(componentId);
        if (!component) continue;
        const index = atomsByName(component, atoms);
        const family = familyFor(component.name, index);
        const atomRecord = {
          p: firstNamed(index, ATOM_NAMES.phosphate),
          o5: firstNamed(index, ATOM_NAMES.o5),
          c5: firstNamed(index, ATOM_NAMES.c5),
          c4: firstNamed(index, ATOM_NAMES.c4),
          c3: firstNamed(index, ATOM_NAMES.c3),
          o3: firstNamed(index, ATOM_NAMES.o3),
          c1: firstNamed(index, ATOM_NAMES.c1),
          glycosidic: firstNamed(index, family === "purine" ? ["N9", "N1"] : ["N1", "N9"]),
        };
        const positions = Object.fromEntries(
          Object.entries(atomRecord).map(([key, atom]) => [key, positionFor(model, atom)]),
        );
        const ringAtoms = orderedRingAtoms(family, index);
        const ringPoints = ringAtoms.map((atom) => positionFor(model, atom)).filter(isFiniteVector);
        const baseCenter = centroid(ringPoints);
        const baseNormal = polygonNormal(ringPoints, baseCenter);
        const sugarPoint = positions.c1 ?? positions.c4 ?? positions.c3 ?? positions.c5;
        const backboneAnchor = positions.c4 ?? positions.c3 ?? positions.c5 ?? positions.p ?? positions.o3;
        const hasBackbone = Boolean(backboneAnchor);
        const hasBase = Boolean(sugarPoint && (baseCenter || positions.glycosidic));
        if (!hasBackbone && !hasBase) {
          diagnostics.skippedNucleotides += 1;
          continue;
        }
        if (!hasBackbone) diagnostics.missingBackboneAnchors += 1;
        if (!baseNormal) diagnostics.missingBasePlanes += 1;
        records.push(Object.freeze({
          chain,
          component,
          componentId: component.componentId,
          residueName: component.name,
          residueSequence: normalizedResidueSequence(component),
          family,
          atoms: Object.freeze(atomRecord),
          positions: Object.freeze(positions),
          ringAtoms: Object.freeze(ringAtoms),
          ringPoints: Object.freeze(ringPoints),
          baseCenter,
          baseNormal,
          sugarPoint,
          hasBackbone,
          hasBase,
        }));
        diagnostics.resolvedNucleotides += 1;
      }
      if (records.length === 0) continue;
      if (chain.polymerType === PolymerType.DNA_RNA_HYBRID) diagnostics.hybridChains += 1;
      chains.push(Object.freeze({ chain, records: Object.freeze(records) }));
      diagnostics.resolvedChains += 1;
    }

    return Object.freeze({
      chains: Object.freeze(chains),
      diagnostics: Object.freeze({ ...diagnostics }),
    });
  }
}
