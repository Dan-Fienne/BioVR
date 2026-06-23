import * as THREE from "three";
import { computeValidatedBounds } from "../../geometry/GeometryValidation.js";
import { componentMap, coordinateVector, isWaterComponent } from "../../primitives/PrimitiveUtilities.js";

export class LineGeometryBuilder {
  build(model, spec) {
    const atomById = new Map(model.topology.listAtoms().map((atom) => [atom.atomId, atom]));
    const components = componentMap(model.topology);
    const positions = [];
    const colors = [];
    const bonds = [];
    const colorA = new THREE.Color(0xa6bfd0);
    const colorB = new THREE.Color(0x7895aa);
    for (const bond of model.topology.listBonds()) {
      const a = atomById.get(bond.atomAId);
      const b = atomById.get(bond.atomBId);
      if (!a || !b) continue;
      const aWater = isWaterComponent(components.get(a.componentId));
      const bWater = isWaterComponent(components.get(b.componentId));
      if (!spec.filter.waterVisible && (aWater || bWater)) continue;
      const pa = coordinateVector(model, a, { representationId: spec.representationId, layer: "line" });
      const pb = coordinateVector(model, b, { representationId: spec.representationId, layer: "line" });
      positions.push(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z);
      colors.push(colorA.r, colorA.g, colorA.b, colorB.r, colorB.g, colorB.b);
      bonds.push(bond);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.userData.provrInteractionSegments = Object.freeze(bonds.map((bond) => {
      const atomA = atomById.get(bond.atomAId);
      const atomB = atomById.get(bond.atomBId);
      return Object.freeze({
        componentIds: Object.freeze([...new Set([atomA?.componentId, atomB?.componentId].filter(Boolean))]),
        chainIds: Object.freeze([...new Set([atomA?.chainId, atomB?.chainId].filter(Boolean))]),
      });
    }));
    if (positions.length) {
      computeValidatedBounds(geometry, {
        label: "Line representation geometry",
        layer: "line",
        representationId: spec.representationId,
      });
    }
    return Object.freeze({ geometry, bonds: Object.freeze(bonds) });
  }
}
