import * as THREE from "three";
import { PickTargetKind } from "../../RepresentationConstants.js";
import { PickTarget } from "../../picking/PickTarget.js";
import { ElementVisualPolicy } from "../../style/ElementVisualPolicy.js";
import { MolecularVisualToken } from "../color/MolecularColorSystem.js";
import { assertFiniteNumericArray } from "../../geometry/GeometryValidation.js";
import { componentMap, isWaterComponent } from "../../primitives/PrimitiveUtilities.js";
import { SurfaceBuildCoordinator } from "./SurfaceBuildCoordinator.js";
import { SurfaceGeometryBuilder } from "./SurfaceGeometryBuilder.js";

const VDW_RADII = Object.freeze({
  H: 1.2, C: 1.7, N: 1.55, O: 1.52, F: 1.47, P: 1.8, S: 1.8,
  CL: 1.75, BR: 1.85, I: 1.98, ZN: 1.39, MG: 1.73, CA: 2.31,
  FE: 1.56, NA: 2.27, K: 2.75, CU: 1.4, MN: 1.61, SE: 1.9,
});

function normalizedElement(atom) {
  return String(atom?.element || "").trim().toUpperCase() || "C";
}

function colorAttribute(result, atoms, components, colorSystem, visualPolicy, intent, instanceId) {
  const colors = new Float32Array(result.ownerAtomIndices.length * 3);
  const fallback = new THREE.Color();
  for (let vertex = 0; vertex < result.ownerAtomIndices.length; vertex += 1) {
    const atom = atoms[result.ownerAtomIndices[vertex]];
    const component = atom ? components.get(atom.componentId) : null;
    let color;
    if (component?.polymerType && component.polymerType !== "non_polymer") {
      color = colorSystem.colorForPolymer(component.polymerType, intent, instanceId);
    } else if (component?.componentType) {
      color = colorSystem.colorForComponent(component.componentType, intent);
    } else {
      fallback.setHex(visualPolicy.colorFor(atom?.element));
      color = fallback;
    }
    colors[vertex * 3] = color.r;
    colors[vertex * 3 + 1] = color.g;
    colors[vertex * 3 + 2] = color.b;
  }
  return colors;
}

/**
 * Enterprise integration of the user-provided legacy ProVR molecular surface.
 *
 * Surface is a derived, optional projection. A surface failure is isolated from
 * the authoritative structure and all other Representation layers: the molecule
 * remains visible, diagnostics retain the failure, and a later rebuild can
 * recover without re-importing the document.
 */
export class SurfaceRepresentation {
  #model;
  #instance;
  #spec;
  #pickRegistry;
  #colors;
  #visualPolicy;
  #quality;
  #intent;
  #root = new THREE.Group();
  #mesh = null;
  #coordinator;
  #builder = new SurfaceGeometryBuilder();
  #abort = null;
  #generation = 0;
  #disposed = false;
  #lastBuild = null;
  #lastError = null;
  #status = "idle";
  #registrationId = null;
  #surfaceAtoms = Object.freeze([]);
  #targetPreviewId = null;
  #targetPreviewVisible = false;

  constructor({
    model,
    instance,
    spec,
    pickRegistry,
    colorSystem,
    visualPolicy = new ElementVisualPolicy(),
    qualityProfile,
    intent,
    coordinator = new SurfaceBuildCoordinator(),
  }) {
    this.#model = model;
    this.#instance = instance;
    this.#spec = spec;
    this.#pickRegistry = pickRegistry;
    this.#colors = colorSystem;
    this.#visualPolicy = visualPolicy;
    this.#quality = qualityProfile;
    this.#intent = intent;
    this.#coordinator = coordinator;
    this.#root.name = `${spec.representationId}:surface`;
  }

  get root() { return this.#root; }

  async build() {
    try {
      await this.#rebuild();
    } catch (error) {
      if (error?.name !== "AbortError") this.#recordFailure(error, { preserveCurrent: false });
    }
    return Object.freeze({ root: this.#root, resources: Object.freeze([]) });
  }

  updateCoordinates() {
    void this.#rebuild({ resetRootOnCommit: true, preserveCurrentOnFailure: true }).catch((error) => {
      if (error?.name !== "AbortError") this.#recordFailure(error, { preserveCurrent: true });
    });
  }

  applyRigidCoordinateTransform(transformMatrix) {
    const matrix = transformMatrix instanceof THREE.Matrix4
      ? transformMatrix
      : new THREE.Matrix4().fromArray(transformMatrix);
    this.#root.updateMatrix();
    this.#root.matrix.premultiply(matrix);
    this.#root.matrixAutoUpdate = false;
    this.#root.matrixWorldNeedsUpdate = true;
    void this.#rebuild({ resetRootOnCommit: true, preserveCurrentOnFailure: true }).catch((error) => {
      if (error?.name !== "AbortError") this.#recordFailure(error, { preserveCurrent: true });
    });
  }

  beginTargetRigidPreview(target, previewId) {
    if (this.#targetPreviewId && this.#targetPreviewId !== String(previewId)) {
      throw new Error("Surface target preview already active");
    }
    this.#targetPreviewId = String(previewId);
    this.#targetPreviewVisible = this.#root.visible;
    this.#root.visible = false;
    return true;
  }

  updateTargetRigidPreview() { return true; }

  clearTargetRigidPreview(target, previewId, { commit = false } = {}) {
    if (this.#targetPreviewId !== String(previewId)) return false;
    const visible = this.#targetPreviewVisible;
    this.#targetPreviewId = null;
    this.#targetPreviewVisible = false;
    if (!commit) this.#root.visible = visible;
    return true;
  }

  beginTargetCoordinatePreview(target, previewId) {
    return this.beginTargetRigidPreview(target, previewId);
  }

  updateTargetCoordinatePreview() { return true; }

  clearTargetCoordinatePreview(target, previewId) {
    return this.clearTargetRigidPreview(target, previewId, { commit: false });
  }

  async commitTargetCoordinateChange(target, transformMatrix, { previewId = null } = {}) {
    const visible = this.#targetPreviewId === String(previewId)
      ? this.#targetPreviewVisible
      : this.#root.visible;
    if (previewId) this.clearTargetRigidPreview(target, previewId, { commit: true });
    this.#root.visible = false;
    try {
      await this.#rebuild({ resetRootOnCommit: true, preserveCurrentOnFailure: true });
      this.#root.visible = visible;
      return Object.freeze({ updated: true, rebuildRequired: true, status: this.#status });
    } catch (error) {
      if (error?.name !== "AbortError") this.#recordFailure(error, { preserveCurrent: true });
      this.#root.visible = false;
      throw error;
    }
  }

  setVisible(visible) {
    this.#root.visible = Boolean(visible);
  }

  diagnostics() {
    return Object.freeze({
      surfaceMeshes: this.#mesh ? 1 : 0,
      surfaceStatus: this.#status,
      surfaceDegraded: this.#status === "failed",
      surfaceAlgorithm: this.#lastBuild?.algorithm ?? null,
      surfaceGeneration: this.#generation,
      surfaceAtomCount: this.#lastBuild?.atomCount ?? 0,
      surfaceEligibleAtomCount: this.#lastBuild?.atomCount ?? 0,
      surfaceSampled: false,
      surfaceProbeRadius: this.#lastBuild?.probeRadius ?? null,
      surfaceApproximationLevel: this.#lastBuild?.approximationLevel ?? null,
      surfaceGridSpacing: this.#lastBuild?.gridSpacingEffective ?? null,
      surfaceGridPoints: this.#lastBuild?.gridPoints ?? 0,
      surfaceVertices: this.#lastBuild?.vertices ?? 0,
      surfaceTriangles: this.#lastBuild?.triangles ?? 0,
      surfaceBuildDurationMs: this.#lastBuild?.buildDurationMs ?? null,
      surfaceSpatialCells: this.#lastBuild?.spatialCells ?? 0,
      surfaceLegacyFastPolygonizer: this.#lastBuild?.legacyFastPolygonizer ?? false,
      surfaceFiniteValidation: this.#lastBuild?.finiteValidation ?? false,
      surfaceSourceTopologyRevision: this.#lastBuild?.topologyRevision ?? null,
      surfaceSourceCoordinateRevision: this.#lastBuild?.coordinateRevision ?? null,
      surfaceLastError: this.#lastError,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#status = "disposed";
    this.#abort?.abort();
    this.#coordinator.dispose();
    this.#commitMesh(null, null, Object.freeze([]));
    if (this.#root.parent) this.#root.parent.remove(this.#root);
  }

  async #rebuild({ resetRootOnCommit = false, preserveCurrentOnFailure = false } = {}) {
    if (this.#disposed) return;
    const startedAt = performance.now();
    const generation = ++this.#generation;
    this.#status = "building";
    this.#lastError = null;
    this.#abort?.abort();
    this.#abort = new AbortController();

    const components = componentMap(this.#model.topology);
    const atoms = this.#model.topology.listAtoms()
      .filter((atom) => this.#spec.filter.waterVisible || !isWaterComponent(components.get(atom.componentId)));
    if (!atoms.length) {
      if (resetRootOnCommit) this.#resetRootTransform();
      this.#commitMesh(null, null, Object.freeze([]));
      this.#lastBuild = null;
      this.#status = "empty";
      return;
    }

    const probeRadius = 1.4;
    const coordinates = new Float64Array(atoms.length * 3);
    const radii = new Float32Array(atoms.length);
    atoms.forEach((atom, index) => {
      const position = this.#model.coordinates.get(atom.atomIndex);
      coordinates[index * 3] = position.x;
      coordinates[index * 3 + 1] = position.y;
      coordinates[index * 3 + 2] = position.z;
      radii[index] = (VDW_RADII[normalizedElement(atom)] ?? 1.7) + probeRadius;
    });
    const context = {
      representationId: this.#spec.representationId,
      instanceId: this.#instance.instanceId,
      layer: "surface",
    };
    assertFiniteNumericArray(coordinates, "Surface input coordinates", context);
    assertFiniteNumericArray(radii, "Surface input radii", context);
    for (let index = 0; index < radii.length; index += 1) {
      if (radii[index] <= 0) throw new RangeError(`Surface radius must be positive at atom index ${index}`);
    }

    const source = Object.freeze({
      topologyRevision: this.#model.topologyRevision,
      coordinateRevision: this.#model.coordinateRevision,
      specRevision: this.#spec.specRevision,
      atomCount: atoms.length,
      probeRadius,
      depiction: "legacy_provr_spatial_distance_field_surface",
      implementation: "legacy_provr_surface_direct_port_v1",
      approximationLevel: "legacy_grid_discretized_distance_field",
    });
    const result = await this.#coordinator.build({
      coordinates,
      radii,
      gridSpacing: this.#quality.surfaceGridSpacing,
      maxGridPoints: this.#quality.surfaceMaxGridPoints,
      maxTriangles: this.#quality.surfaceMaxTriangles,
      probeRadius,
      signal: this.#abort.signal,
      metadata: source,
    });
    if (!this.#isCurrent(generation, source)) return;

    const colorMode = this.#spec.style.surfaceColorMode ?? "range";
    const useVertexColors = colorMode === "atom" || colorMode === "semantic";
    let geometry = null;
    let material = null;
    let mesh = null;
    let registrationId = null;
    try {
      geometry = this.#builder.fromWorkerResult(result, {
        vertexColors: useVertexColors
          ? colorAttribute(
            result,
            atoms,
            components,
            this.#colors,
            this.#visualPolicy,
            this.#intent,
            this.#instance.instanceId,
          )
          : null,
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
      });
      geometry.userData.provrSurfaceOwners = Object.freeze({
        ownerAtomIndices: geometry.userData.surfaceOwnerAtomIndices,
        componentIds: Object.freeze(atoms.map((atom) => atom.componentId)),
        chainIds: Object.freeze(atoms.map((atom) => atom.chainId)),
      });
      material = new THREE.MeshStandardMaterial({
        color: useVertexColors
          ? 0xffffff
          : (this.#spec.style.surfaceColor ?? this.#colors.colorForStructure(this.#instance.instanceId)),
        vertexColors: useVertexColors,
        transparent: true,
        opacity: Number(this.#spec.style.surfaceOpacity ?? 0.38),
        roughness: Number(this.#spec.style.surfaceRoughness ?? this.#colors.materialToken(MolecularVisualToken.SURFACE_ROUGHNESS)),
        metalness: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        dithering: true,
      });
      mesh = new THREE.Mesh(geometry, material);
      mesh.name = `${this.#spec.representationId}:molecular-surface`;
      mesh.renderOrder = 5;
      registrationId = this.#pickRegistry.register(
        mesh,
        (intersection) => this.#pickTarget(intersection, geometry, atoms),
        { representationId: this.#spec.representationId, instanceId: this.#instance.instanceId },
      );
      if (!this.#isCurrent(generation, source)) {
        this.#pickRegistry.unregister(registrationId);
        geometry.dispose();
        material.dispose();
        return;
      }
      if (resetRootOnCommit) this.#resetRootTransform();
      this.#commitMesh(mesh, registrationId, Object.freeze([...atoms]));
    } catch (error) {
      if (registrationId) this.#pickRegistry.unregister(registrationId);
      geometry?.dispose();
      material?.dispose();
      throw error;
    }

    this.#lastBuild = Object.freeze({
      ...source,
      ...result.metadata,
      algorithm: result.algorithm,
      buildDurationMs: Math.max(0, performance.now() - startedAt),
    });
    this.#status = "ready";
  }

  #isCurrent(generation, source) {
    return !this.#disposed
      && generation === this.#generation
      && this.#model.topologyRevision === source.topologyRevision
      && this.#model.coordinateRevision === source.coordinateRevision
      && this.#spec.specRevision === source.specRevision;
  }

  #recordFailure(error, { preserveCurrent = false } = {}) {
    this.#lastError = error instanceof Error ? error.message : String(error);
    this.#status = "failed";
    if (!preserveCurrent || !this.#mesh) {
      this.#lastBuild = null;
      this.#commitMesh(null, null, Object.freeze([]));
    }
  }

  #resetRootTransform() {
    this.#root.matrixAutoUpdate = false;
    this.#root.matrix.identity();
    this.#root.matrixWorldNeedsUpdate = true;
  }

  #pickTarget(intersection, geometry = this.#mesh?.geometry, atoms = this.#surfaceAtoms) {
    const owners = geometry?.userData?.surfaceOwnerAtomIndices;
    const faceIndex = Number.isInteger(intersection?.faceIndex) ? intersection.faceIndex : -1;
    let atom = null;
    if (owners instanceof Uint32Array && faceIndex >= 0 && geometry.index) {
      const vertexIndex = geometry.index.getX(faceIndex * 3);
      atom = atoms[owners[vertexIndex]] ?? null;
    }
    const component = atom ? this.#model.topology.getComponent(atom.componentId) : null;
    return new PickTarget({
      documentId: this.#model.documentId,
      modelId: this.#model.modelId,
      instanceId: this.#instance.instanceId,
      representationId: this.#spec.representationId,
      kind: PickTargetKind.SURFACE,
      atomIds: atom ? [atom.atomId] : [],
      componentIds: component ? [component.componentId] : [],
      chainIds: component?.chainId ? [component.chainId] : [],
      topologyRevision: this.#model.topologyRevision,
    });
  }

  #commitMesh(next, nextRegistrationId, atoms) {
    if (this.#registrationId) this.#pickRegistry.unregister(this.#registrationId);
    if (this.#mesh) {
      this.#root.remove(this.#mesh);
      this.#mesh.geometry.dispose();
      this.#mesh.material.dispose();
    }
    this.#mesh = next;
    this.#registrationId = nextRegistrationId;
    this.#surfaceAtoms = atoms;
    if (next) this.#root.add(next);
  }
}
