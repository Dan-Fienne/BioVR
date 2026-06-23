import * as THREE from "three";
import { ComponentType, PolymerType } from "../../domain/molecular/MolecularConstants.js";
import { assertFiniteMatrix4, assertFiniteVector3 } from "../geometry/GeometryValidation.js";

export const MolecularVisualScope = Object.freeze({
  ALL: "all",
  POLYMER: "polymer",
  HETEROGEN: "heterogen",
});

export function componentMap(topology) {
  return new Map(topology.listComponents().map((component) => [component.componentId, component]));
}

export function atomMap(topology) {
  return new Map(topology.listAtoms().map((atom) => [atom.atomId, atom]));
}

export function isWaterComponent(component) {
  return component?.componentType === ComponentType.WATER;
}

export function isHeterogenComponent(component) {
  if (!component) return true;
  return component.polymerType === PolymerType.NON_POLYMER
    || component.polymerType === PolymerType.UNKNOWN;
}

export function componentMatchesScope(component, scope) {
  if (scope === MolecularVisualScope.ALL) return true;
  const heterogen = isHeterogenComponent(component);
  if (scope === MolecularVisualScope.HETEROGEN) return heterogen;
  if (scope === MolecularVisualScope.POLYMER) return !heterogen;
  throw new RangeError(`Unknown molecular visual scope: ${scope}`);
}

export function visibleAtomRecords(model, spec, { scope = MolecularVisualScope.ALL } = {}) {
  const components = componentMap(model.topology);
  const waterVisible = Boolean(spec.filter.waterVisible);
  return model.topology.listAtoms().filter((atom) => {
    const component = components.get(atom.componentId);
    if (!componentMatchesScope(component, scope)) return false;
    return waterVisible || !isWaterComponent(component);
  });
}

export function visibleBondRecords(model, spec, { scope = MolecularVisualScope.ALL } = {}) {
  const atoms = atomMap(model.topology);
  const components = componentMap(model.topology);
  const waterVisible = Boolean(spec.filter.waterVisible);
  return model.topology.listBonds().filter((bond) => {
    const atomA = atoms.get(bond.atomAId);
    const atomB = atoms.get(bond.atomBId);
    if (!atomA || !atomB) return false;
    const componentA = components.get(atomA.componentId);
    const componentB = components.get(atomB.componentId);
    if (!waterVisible && (isWaterComponent(componentA) || isWaterComponent(componentB))) return false;
    if (scope === MolecularVisualScope.ALL) return true;
    const heterogenBond = isHeterogenComponent(componentA) || isHeterogenComponent(componentB);
    return scope === MolecularVisualScope.HETEROGEN ? heterogenBond : !heterogenBond;
  });
}

export function setInstanceMatrix(mesh, index, position, scale, quaternion = null, context = {}) {
  assertFiniteVector3(position, "instance position", context);
  const resolvedScale = scale instanceof THREE.Vector3
    ? scale
    : new THREE.Vector3(scale, scale, scale);
  assertFiniteVector3(resolvedScale, "instance scale", context);
  const resolvedQuaternion = quaternion ?? new THREE.Quaternion();
  if (![resolvedQuaternion.x, resolvedQuaternion.y, resolvedQuaternion.z, resolvedQuaternion.w].every(Number.isFinite)) {
    throw new TypeError("instance quaternion must contain finite values");
  }
  const matrix = new THREE.Matrix4();
  matrix.compose(position, resolvedQuaternion, resolvedScale);
  assertFiniteMatrix4(matrix, "instance matrix", context);
  mesh.setMatrixAt(index, matrix);
}

export function coordinateVector(model, atom, context = {}) {
  if (!model?.coordinates || !atom || !Number.isInteger(atom.atomIndex)) {
    throw new TypeError("coordinateVector requires a molecular model and indexed atom");
  }
  const value = model.coordinates.get(atom.atomIndex);
  const vector = new THREE.Vector3(value.x, value.y, value.z);
  return assertFiniteVector3(vector, "atom coordinate", {
    atomId: atom.atomId ?? null,
    atomIndex: atom.atomIndex,
    ...context,
  });
}

export function classifyAtomRole(component) {
  return Object.freeze({
    water: isWaterComponent(component),
    ion: component?.componentType === ComponentType.ION,
    heterogen: isHeterogenComponent(component),
    componentType: component?.componentType ?? ComponentType.UNKNOWN,
  });
}
