import * as THREE from "three";
import { PolymerType, SecondaryStructureType } from "../../../domain/molecular/MolecularConstants.js";
import { assertFiniteVector3, isFiniteVector3 } from "../../geometry/GeometryValidation.js";

const MARKER_NAME = "CA";
const CARBONYL_C = "C";
const CARBONYL_O = "O";
const EPSILON = 1e-10;

function componentMap(topology) {
  return new Map(topology.listComponents().map((component) => [component.componentId, component]));
}
function atomMap(topology) {
  return new Map(topology.listAtoms().map((atom) => [atom.atomId, atom]));
}
function coordinate(model, atom) {
  const value = model.coordinates.get(atom.atomIndex);
  return assertFiniteVector3(
    new THREE.Vector3(value.x, value.y, value.z),
    "Cartoon atom coordinate",
    { layer: "cartoon" },
  );
}
function atomsByName(component, atoms) {
  const result = new Map();
  for (const atomId of component.atomIds) {
    const atom = atoms.get(atomId);
    if (atom) result.set(atom.normalizedName, atom);
  }
  return result;
}
function normalHint(model, namedAtoms, center) {
  const carbon = namedAtoms.get(CARBONYL_C);
  const oxygen = namedAtoms.get(CARBONYL_O);
  if (carbon && oxygen) {
    const hint = coordinate(model, oxygen).sub(coordinate(model, carbon));
    if (isFiniteVector3(hint) && hint.lengthSq() > EPSILON) {
      return Object.freeze({ vector: hint, provenance: "carbonyl_c_to_o" });
    }
  }
  // A missing carbonyl C is uncommon but a CA->O direction still encodes the
  // deposited peptide orientation.  C/CA or N/CA are deliberately not used as
  // fallbacks because they can rotate the ribbon into the backbone direction.
  if (oxygen) {
    const hint = coordinate(model, oxygen).sub(center);
    if (isFiniteVector3(hint) && hint.lengthSq() > EPSILON) {
      return Object.freeze({ vector: hint, provenance: "ca_to_carbonyl_o_fallback" });
    }
  }
  return null;
}
function sequenceValue(component) {
  return component.sourceIdentifiers?.authSeqId
    ?? component.sourceIdentifiers?.labelSeqId
    ?? component.sourceOrder;
}
function isBreak(previous, next, previousPoint, nextPoint) {
  if (!previous || !next) return true;
  const left = Number(sequenceValue(previous));
  const right = Number(sequenceValue(next));
  const sequenceGap = Number.isFinite(left) && Number.isFinite(right) && Math.abs(right - left) > 1;
  return sequenceGap || previousPoint.distanceTo(nextPoint) > 5.1;
}

/** Creates chain-aware protein control paths without crossing missing residues or chain boundaries. */
export class CartoonPathBuilder {
  build(model, assignments = null) {
    if (!model?.topology || !model?.coordinates) {
      throw new TypeError("CartoonPathBuilder requires a molecular model with topology and coordinates");
    }
    const components = componentMap(model.topology);
    const atoms = atomMap(model.topology);
    const paths = [];
    for (const chain of model.topology.listChains()) {
      if (chain.polymerType !== PolymerType.PROTEIN) continue;
      let current = [];
      let previousComponent = null;
      let previousPoint = null;
      for (const componentId of chain.componentIds) {
        const component = components.get(componentId);
        const namedAtoms = component ? atomsByName(component, atoms) : null;
        const atom = namedAtoms?.get(MARKER_NAME) ?? null;
        if (!component || !atom) {
          if (current.length) paths.push(Object.freeze({ chain, points: Object.freeze(current) }));
          current = [];
          previousComponent = null;
          previousPoint = null;
          continue;
        }
        const point = coordinate(model, atom);
        if (previousPoint && isBreak(previousComponent, component, previousPoint, point)) {
          if (current.length) paths.push(Object.freeze({ chain, points: Object.freeze(current) }));
          current = [];
        }
        const orientation = normalHint(model, namedAtoms, point);
        current.push(Object.freeze({
          point,
          normalHint: orientation?.vector ?? null,
          normalHintProvenance: orientation?.provenance ?? "missing_carbonyl_orientation",
          atom,
          component,
          secondaryStructure: assignments?.get(component.componentId)
            ?? component.secondaryStructure
            ?? SecondaryStructureType.LOOP,
        }));
        previousComponent = component;
        previousPoint = point;
      }
      if (current.length) paths.push(Object.freeze({ chain, points: Object.freeze(current) }));
    }
    return Object.freeze(paths);
  }
}
