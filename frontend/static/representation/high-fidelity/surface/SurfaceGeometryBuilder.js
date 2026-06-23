import * as THREE from "three";
import {
  assertFiniteNumericArray,
  assertValidIndexBuffer,
  computeValidatedBounds,
} from "../../geometry/GeometryValidation.js";

/** Converts a validated implicit-surface worker result into owned Three.js geometry. */
export class SurfaceGeometryBuilder {
  fromWorkerResult(result, {
    vertexColors = null,
    representationId = null,
    instanceId = null,
  } = {}) {
    const context = {
      representationId,
      instanceId,
      layer: "surface",
      source: result?.algorithm ?? "surface-worker",
    };
    if (!(result?.positions instanceof Float32Array) || result.positions.length % 3 !== 0) {
      throw new TypeError("Surface result positions must be a Float32Array of xyz triples");
    }
    if (!(result.indices instanceof Uint16Array) && !(result.indices instanceof Uint32Array)) {
      throw new TypeError("Surface result indices must be Uint16Array or Uint32Array");
    }
    if (!(result.ownerAtomIndices instanceof Uint32Array)) {
      throw new TypeError("Surface result must include per-vertex atom ownership");
    }
    const vertexCount = result.positions.length / 3;
    if (result.ownerAtomIndices.length !== vertexCount) {
      throw new RangeError("Surface ownership count must match the vertex count");
    }
    if (vertexColors && (!(vertexColors instanceof Float32Array) || vertexColors.length !== vertexCount * 3)) {
      throw new RangeError("Surface vertex colors must match the vertex count");
    }

    assertFiniteNumericArray(result.positions, "Surface positions", context);
    assertValidIndexBuffer(result.indices, vertexCount, "Surface indices", context);
    if (vertexColors) assertFiniteNumericArray(vertexColors, "Surface vertex colors", context);
    const atomCount = Number(result.metadata?.atomCount ?? 0);
    for (let vertex = 0; vertex < result.ownerAtomIndices.length; vertex += 1) {
      const owner = result.ownerAtomIndices[vertex];
      if (!Number.isInteger(owner) || owner < 0 || (atomCount > 0 && owner >= atomCount)) {
        throw new RangeError(`Surface ownership contains an invalid atom index at vertex ${vertex}: ${owner}`);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(result.positions, 3));
    if (vertexColors) geometry.setAttribute("color", new THREE.BufferAttribute(vertexColors, 3));
    geometry.setIndex(new THREE.BufferAttribute(result.indices, 1));
    geometry.computeVertexNormals();
    computeValidatedBounds(geometry, {
      label: "Molecular surface geometry",
      requireNormals: true,
      ...context,
    });
    geometry.userData.provrSurface = Object.freeze({
      algorithm: result.algorithm,
      ...result.metadata,
    });
    geometry.userData.surfaceOwnerAtomIndices = result.ownerAtomIndices;
    return geometry;
  }
}
