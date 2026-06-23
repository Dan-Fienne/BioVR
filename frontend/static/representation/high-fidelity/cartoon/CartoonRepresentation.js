import * as THREE from "three";
import { SecondaryStructureType } from "../../../domain/molecular/MolecularConstants.js";
import { MolecularVisualToken } from "../color/MolecularColorSystem.js";
import { PickTargetKind } from "../../RepresentationConstants.js";
import { PickTarget } from "../../picking/PickTarget.js";
import { finiteUnitVector, isFiniteVector3 } from "../../geometry/GeometryValidation.js";
import { CartoonPathBuilder } from "./CartoonPathBuilder.js";
import { SecondaryStructureResolver } from "./SecondaryStructureResolver.js";
import { adaptPathForProVRClassic } from "./classic/ProVRClassicTraceAdapter.js";
import {
  buildBackboneFrames,
  sliceBackboneFrames,
  summarizeFrameField,
} from "./classic/ProVRClassicBackboneFrameBuilder.js";
import { buildEndpointAwareLoopFrames } from "./classic/ProVRClassicLoopPathBuilder.js";
import { buildSecondaryBoundaryTubeFrames } from "./classic/ProVRClassicBoundaryTubeBuilder.js";
import {
  createLegacyHelixEllipseGeometry,
  createLegacyIsolatedResidueGeometry,
  createLegacyLoopTubeGeometry,
  createLegacySheetArrowGeometry,
  fitFramesByLegacyZigzag,
  resolveCartoonGeometryOwner,
} from "./classic/ProVRClassicGeometryBuilder.js";
import { resolveProVRClassicCartoonStyle } from "./classic/ProVRClassicCartoonStyle.js";
import { TargetRigidObjectPreview } from "../../targeting/TargetRigidObjectPreview.js";
import { TargetCoordinateCandidatePreview } from "../../targeting/TargetCoordinateCandidatePreview.js";

const CARTOON_VISUAL_STYLE = "provr_legacy_cartoon_hardened_v2";
const LEGACY_VISUAL_LINEAGE = "provr_legacy_cartoon_direct_port_v1";
const SECONDARY = new Set([SecondaryStructureType.HELIX, SecondaryStructureType.SHEET]);

function unique(values) {
  return [...new Set((values ?? []).filter(Boolean).map(String))];
}

function sourceIds(segment) {
  return Object.freeze({
    atomIds: Object.freeze(unique(segment?.points?.map((point) => point.atomId))),
    componentIds: Object.freeze(unique(segment?.points?.map((point) => point.componentId))),
  });
}

function normalizeFrame(frame) {
  if (!frame || !isFiniteVector3(frame.position)) return null;
  const tangent = finiteUnitVector(
    frame.tangent,
    new THREE.Vector3(1, 0, 0),
    "Cartoon normalized tangent",
    { layer: "cartoon" },
  );
  let normal = isFiniteVector3(frame.normal)
    ? frame.normal.clone().addScaledVector(tangent, -frame.normal.dot(tangent))
    : new THREE.Vector3();
  if (!isFiniteVector3(normal) || normal.lengthSq() < 1e-12) {
    const axis = Math.abs(tangent.y) < 0.85
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(1, 0, 0);
    normal = axis.addScaledVector(tangent, -axis.dot(tangent));
  }
  normal = finiteUnitVector(normal, new THREE.Vector3(0, 0, 1), "Cartoon normalized normal", { layer: "cartoon" });
  let binormal = new THREE.Vector3().crossVectors(tangent, normal);
  binormal = finiteUnitVector(binormal, new THREE.Vector3(0, 0, 1), "Cartoon normalized binormal", { layer: "cartoon" });
  normal = finiteUnitVector(
    new THREE.Vector3().crossVectors(binormal, tangent),
    normal,
    "Cartoon re-orthogonalized normal",
    { layer: "cartoon" },
  );
  return Object.freeze({ ...frame, tangent, normal, binormal });
}

function geometryCounts(geometry) {
  const vertices = geometry?.getAttribute("position")?.count ?? 0;
  const triangles = geometry?.index
    ? Math.floor(geometry.index.count / 3)
    : Math.floor(vertices / 3);
  return { vertices, triangles };
}

function freezeProvenance(segment, depiction, extra = {}) {
  return Object.freeze({
    implementation: CARTOON_VISUAL_STYLE,
    visualLineage: LEGACY_VISUAL_LINEAGE,
    depiction,
    secondaryStructure: segment?.sse ?? SecondaryStructureType.LOOP,
    sourceStartIndex: segment?.startIndex ?? null,
    sourceEndIndex: segment?.endIndex ?? null,
    framePolicy: "continuous_chain_natural_frame",
    orientationPolicy: "carbonyl_c_to_o_then_parallel_transport",
    ...extra,
  });
}

/**
 * Production Cartoon projection for the shared Molecular Canvas.
 *
 * The approved legacy ProVR visual language is retained.  The geometry is driven
 * by one chain-global natural frame field, explicit peptide-orientation fallback,
 * rotation-minimising loop frames, hard beta-sheet normals and residue-owned faces.
 */
export class CartoonRepresentation {
  #model;
  #instance;
  #spec;
  #pickRegistry;
  #colors;
  #quality;
  #intent;
  #root = new THREE.Group();
  #records = [];
  #materials = new Set();
  #registrations = [];
  #pathBuilder = new CartoonPathBuilder();
  #resolver = new SecondaryStructureResolver();
  #assignmentDiagnostics = null;
  #frameDiagnostics = [];
  #disposed = false;
  #targetPreview = new TargetRigidObjectPreview();
  #coordinatePreview = new TargetCoordinateCandidatePreview();
  #coordinatePreviewLine = null;
  #coordinatePreviewMaterial = null;
  #coordinatePreviewHiddenMeshes = new Set();

  constructor({ model, instance, spec, pickRegistry, colorSystem, qualityProfile, intent }) {
    this.#model = model;
    this.#instance = instance;
    this.#spec = spec;
    this.#pickRegistry = pickRegistry;
    this.#colors = colorSystem;
    this.#quality = qualityProfile;
    this.#intent = intent;
    this.#root.name = `${spec.representationId}:cartoon`;
  }

  get root() { return this.#root; }

  build() {
    this.#assertActive("build");
    this.#rebuild();
    return Object.freeze({ root: this.#root, resources: Object.freeze([]) });
  }

  updateCoordinates() {
    this.#assertActive("updateCoordinates");
    this.#rebuild();
  }

  beginTargetRigidPreview(target, previewId) {
    const objects = this.#records
      .filter((record) => target.includesChain(record.chain.chainId))
      .map((record) => record.mesh);
    return this.#targetPreview.begin(previewId, objects);
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    return this.#targetPreview.update(previewId, transformMatrix);
  }

  clearTargetRigidPreview(target, previewId, options = {}) {
    return this.#targetPreview.clear(previewId, options);
  }

  beginTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.begin(target, previewId, preview);
    this.#renderCoordinatePreview(preview);
    return result;
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.update(target, previewId, preview);
    this.#renderCoordinatePreview(preview);
    return result;
  }

  clearTargetCoordinatePreview(target, previewId) {
    const result = this.#coordinatePreview.clear(target, previewId);
    if (result) this.#clearCoordinatePreviewVisual();
    return result;
  }

  commitTargetCoordinateChange(target, transformMatrix, { previewId = null, coordinateCandidate = false } = {}) {
    if (coordinateCandidate) {
      if (previewId) this.#coordinatePreview.clear(target, previewId);
      this.#clearCoordinatePreviewVisual();
      this.#rebuild();
      return Object.freeze({ updated: true, rebuildRequired: true, coordinateCandidate: true });
    }
    if (previewId) {
      this.#targetPreview.clear(previewId, { commit: true });
      return Object.freeze({ updated: true, rebuildRequired: false });
    }
    this.#rebuild();
    return Object.freeze({ updated: true, rebuildRequired: true });
  }

  setVisible(visible) {
    this.#assertActive("setVisible");
    this.#root.visible = Boolean(visible);
  }

  diagnostics() {
    const byType = {};
    let sampledFrames = 0;
    let boundaryTubes = 0;
    let endpointAwareLoops = 0;
    let vertices = 0;
    let triangles = 0;
    let ownedTriangles = 0;
    for (const record of this.#records) {
      byType[record.type] = (byType[record.type] ?? 0) + 1;
      sampledFrames += record.frameCount;
      boundaryTubes += record.boundaryTube ? 1 : 0;
      endpointAwareLoops += record.endpointAwareLoop ? 1 : 0;
      vertices += record.vertexCount;
      triangles += record.triangleCount;
      ownedTriangles += record.ownedTriangleCount;
    }
    const frameTotals = this.#frameDiagnostics.reduce((total, item) => ({
      frames: total.frames + item.frames,
      natural: total.natural + item.natural,
      transported: total.transported + item.transported,
      fallback: total.fallback + item.fallback,
      turnovers: total.turnovers + item.turnovers,
      maxAdjacentNormalAngleRadians: Math.max(
        total.maxAdjacentNormalAngleRadians,
        item.maxAdjacentNormalAngleRadians,
      ),
    }), {
      frames: 0,
      natural: 0,
      transported: 0,
      fallback: 0,
      turnovers: 0,
      maxAdjacentNormalAngleRadians: 0,
    });

    return Object.freeze({
      cartoonSegments: this.#records.length,
      cartoonMeshes: this.#records.length,
      cartoonMaterials: this.#materials.size,
      cartoonByType: Object.freeze(byType),
      cartoonVisualStyle: CARTOON_VISUAL_STYLE,
      cartoonVisualLineage: LEGACY_VISUAL_LINEAGE,
      cartoonSampledFrames: sampledFrames,
      cartoonChainFrameCount: frameTotals.frames,
      cartoonNaturalNormalFrames: frameTotals.natural,
      cartoonTransportedNormalFrames: frameTotals.transported,
      cartoonFallbackNormalFrames: frameTotals.fallback,
      cartoonNormalTurnovers: frameTotals.turnovers,
      cartoonMaxAdjacentNormalAngleRadians: frameTotals.maxAdjacentNormalAngleRadians,
      cartoonVertices: vertices,
      cartoonTriangles: triangles,
      cartoonResidueOwnedTriangles: ownedTriangles,
      cartoonBoundaryTubes: boundaryTubes,
      cartoonEndpointAwareLoops: endpointAwareLoops,
      cartoonAssignmentSource: this.#assignmentDiagnostics?.source ?? null,
      cartoonExplicitRangeCount: this.#assignmentDiagnostics?.explicitRangeCount ?? 0,
      cartoonInferredResidueCount: this.#assignmentDiagnostics?.inferredResidueCount ?? 0,
      cartoonResiduesByType: this.#assignmentDiagnostics?.counts ?? Object.freeze({}),
      cartoonLegacyGeometryPort: true,
      cartoonSingleProductionPath: true,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#clearCoordinatePreviewVisual();
    this.#clearActive();
    if (this.#root.parent) this.#root.parent.remove(this.#root);
    this.#root.clear();
    this.#disposed = true;
  }

  #renderCoordinatePreview(preview) {
    this.#clearCoordinatePreviewVisual();
    const affectedIndexes = new Set(Array.from(preview?.affectedAtomIndexes ?? [], Number));
    const affectedComponentIds = new Set(
      this.#model.topology.listAtoms()
        .filter((atom) => affectedIndexes.has(atom.atomIndex))
        .map((atom) => atom.componentId),
    );
    for (const record of this.#records) {
      const componentIds = record.segment?.componentIds ?? record.fallbackIds?.componentIds ?? [];
      if (componentIds.some((componentId) => affectedComponentIds.has(componentId))) {
        record.mesh.visible = false;
        this.#coordinatePreviewHiddenMeshes.add(record.mesh);
      }
    }

    const positions = [];
    for (const chain of this.#model.topology.proteinChains) {
      let previous = null;
      for (const componentId of chain.componentIds) {
        if (!affectedComponentIds.has(componentId)) {
          previous = null;
          continue;
        }
        const component = this.#model.topology.requireComponent(componentId);
        const ca = component.atomIds
          .map((atomId) => this.#model.topology.requireAtom(atomId))
          .find((atom) => String(atom.normalizedName ?? atom.atomName ?? "").toUpperCase() === "CA");
        if (!ca) {
          previous = null;
          continue;
        }
        const source = this.#model.coordinates.get(ca.atomIndex);
        const point = this.#coordinatePreview.positionForAtom(ca, source);
        if (previous) positions.push(previous.x, previous.y, previous.z, point.x, point.y, point.z);
        previous = point;
      }
    }
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.#coordinatePreviewMaterial = new THREE.LineBasicMaterial({
      color: this.#colors.colorForSecondary(SecondaryStructureType.LOOP, this.#intent, this.#instance.instanceId),
      transparent: true,
      opacity: 0.9,
    });
    this.#coordinatePreviewLine = new THREE.LineSegments(geometry, this.#coordinatePreviewMaterial);
    this.#coordinatePreviewLine.name = `${this.#spec.representationId}:cartoon:coordinate-preview`;
    this.#coordinatePreviewLine.renderOrder = 20;
    this.#root.add(this.#coordinatePreviewLine);
  }

  #clearCoordinatePreviewVisual() {
    for (const mesh of this.#coordinatePreviewHiddenMeshes) mesh.visible = true;
    this.#coordinatePreviewHiddenMeshes.clear();
    if (this.#coordinatePreviewLine?.parent) this.#coordinatePreviewLine.parent.remove(this.#coordinatePreviewLine);
    this.#coordinatePreviewLine?.geometry?.dispose();
    this.#coordinatePreviewMaterial?.dispose();
    this.#coordinatePreviewLine = null;
    this.#coordinatePreviewMaterial = null;
  }

  #rebuild() {
    const assignmentDiagnostics = this.#resolver.resolve(this.#model);
    const style = resolveProVRClassicCartoonStyle(this.#quality);
    const paths = this.#pathBuilder.build(this.#model, assignmentDiagnostics.assignments);
    const staged = {
      records: [],
      materials: new Set(),
      registrations: [],
      frameDiagnostics: [],
    };

    try {
      const materialCache = new Map();
      for (const path of paths) {
        const chain = adaptPathForProVRClassic(path);
        const chainFrames = buildBackboneFrames(chain.points, {
          smoothSegment: style.smoothSegment,
          smoothCurvature: style.smoothCurvature,
          sourceIndexOffset: 0,
        });
        if (chainFrames.length === 0) continue;
        staged.frameDiagnostics.push(summarizeFrameField(chainFrames));

        const recordBySegmentIndex = new Map();
        for (let segmentIndex = 0; segmentIndex < chain.segments.length; segmentIndex += 1) {
          const segment = chain.segments[segmentIndex];
          const record = this.#createSegment({
            chain,
            chainFrames,
            segment,
            segmentIndex,
            style,
            materialCache,
            staged,
          });
          if (!record) continue;
          recordBySegmentIndex.set(segmentIndex, record);
          staged.records.push(record);
        }

        for (let segmentIndex = 0; segmentIndex < chain.segments.length - 1; segmentIndex += 1) {
          const left = recordBySegmentIndex.get(segmentIndex);
          const right = recordBySegmentIndex.get(segmentIndex + 1);
          if (!left || !right) continue;
          const boundary = this.#createBoundaryTube({
            left,
            right,
            chainFrames,
            style,
            materialCache,
            staged,
          });
          if (boundary) staged.records.push(boundary);
        }
      }

      // Register staged meshes before replacing the active projection.  If any
      // registration fails, the old projection remains authoritative and visible.
      for (const record of staged.records) {
        const registration = this.#stageRegistration(record);
        if (registration) staged.registrations.push(registration);
      }
    } catch (error) {
      this.#disposeStaged(staged);
      throw error;
    }

    this.#clearActive();
    for (const record of staged.records) this.#root.add(record.mesh);
    this.#records = staged.records;
    this.#materials = staged.materials;
    this.#registrations = staged.registrations;
    this.#frameDiagnostics = staged.frameDiagnostics;
    this.#assignmentDiagnostics = assignmentDiagnostics;
  }

  #createSegment({ chain, chainFrames, segment, segmentIndex, style, materialCache, staged }) {
    let frames;
    let endpointMeta = null;
    if (segment.sse === SecondaryStructureType.LOOP && style.endpointBridgeEnabled) {
      const endpoint = buildEndpointAwareLoopFrames({
        chain,
        segment,
        segmentIndex,
        style,
        chainFrames,
      });
      frames = endpoint.frames;
      endpointMeta = endpoint.meta;
    } else {
      frames = sliceBackboneFrames(
        chainFrames,
        segment.startIndex,
        segment.endIndex,
        style.smoothSegment,
      );
    }
    if (frames.length === 0) return null;

    let geometry = null;
    let visualFrames = frames;
    let depiction;
    if (frames.length === 1) {
      depiction = "legacy_isolated_residue_sphere";
      geometry = createLegacyIsolatedResidueGeometry(frames[0], {
        radius: style.loopRadius,
        widthSegments: style.isolatedResidueWidthSegments,
        heightSegments: style.isolatedResidueHeightSegments,
      });
    } else if (segment.sse === SecondaryStructureType.HELIX) {
      depiction = "legacy_ellipse_helix";
      geometry = createLegacyHelixEllipseGeometry(frames, {
        radius: style.helixEllipseRadius,
        widthMultiple: style.helixEllipseWidthMultiple,
        segments: style.helixEllipseSegments,
      });
    } else if (segment.sse === SecondaryStructureType.SHEET) {
      depiction = "legacy_fixed_sheet_arrow";
      visualFrames = fitFramesByLegacyZigzag(frames, style.smoothSegment);
      geometry = createLegacySheetArrowGeometry(frames, {
        bodyWidth: style.sheetBodyWidth,
        thickness: style.sheetThickness,
        arrowBaseWidth: style.sheetArrowBaseWidth,
        arrowTipWidth: style.sheetArrowTipWidth,
        arrowHeight: style.sheetArrowHeight,
        smoothSegment: style.smoothSegment,
      });
    } else {
      depiction = "legacy_endpoint_aware_loop_tube";
      geometry = createLegacyLoopTubeGeometry(frames, {
        radius: style.loopRadius,
        radialSegments: style.loopRadialSegments,
        capStart: !endpointMeta?.startUsesSecondaryEndpoint,
        capEnd: !endpointMeta?.endUsesSecondaryEndpoint,
      });
    }
    if (!geometry?.getAttribute("position")?.count) {
      geometry?.dispose();
      return null;
    }

    geometry.userData.provrCartoon = freezeProvenance(segment, depiction, {
      endpointAware: Boolean(endpointMeta?.endpointAware),
      twistPolicy: endpointMeta?.twistPolicy ?? null,
    });
    const material = this.#materialFor(segment.sse, materialCache, staged);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `${this.#spec.representationId}:cartoon:${segment.sse}:${chain.chainId}:${segmentIndex}`;
    mesh.renderOrder = SECONDARY.has(segment.sse) ? 10 : 0;
    mesh.userData.provrChainId = chain.chainId;
    const counts = geometryCounts(geometry);
    const ownerMetadata = geometry.userData.provrCartoonOwners;
    return Object.freeze({
      mesh,
      geometry,
      material,
      type: segment.sse,
      frameCount: frames.length,
      firstFrame: normalizeFrame(visualFrames[0]),
      lastFrame: normalizeFrame(visualFrames.at(-1)),
      visualFrames: Object.freeze(visualFrames.map(normalizeFrame)),
      segment,
      segmentIndex,
      chain,
      sse: segment.sse,
      fallbackIds: sourceIds(segment),
      endpointAwareLoop: Boolean(endpointMeta?.endpointAware),
      boundaryTube: false,
      vertexCount: counts.vertices,
      triangleCount: counts.triangles,
      ownedTriangleCount: ownerMetadata?.triangleOwnerIndices?.length ?? 0,
    });
  }

  #createBoundaryTube({ left, right, chainFrames, style, materialCache, staged }) {
    if (!SECONDARY.has(left.type) || !SECONDARY.has(right.type)) return null;
    const built = buildSecondaryBoundaryTubeFrames({
      leftRecord: left,
      rightRecord: right,
      style,
      chainFrames,
    });
    if (!built?.meta?.enabled || built.frames.length < 2) return null;
    const geometry = createLegacyLoopTubeGeometry(built.frames, {
      radius: style.loopRadius * style.secondaryBoundaryTubeRadiusScale,
      radialSegments: style.loopRadialSegments,
      capStart: false,
      capEnd: false,
    });
    if (!geometry?.getAttribute("position")?.count) {
      geometry?.dispose();
      return null;
    }

    geometry.userData.provrCartoon = freezeProvenance(null, "legacy_secondary_boundary_tube", {
      secondaryStructure: SecondaryStructureType.LOOP,
      boundaryMeta: built.meta,
    });
    const material = this.#materialFor(SecondaryStructureType.LOOP, materialCache, staged);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `${this.#spec.representationId}:cartoon:boundary:${left.chain.chainId}:${left.segmentIndex}-${right.segmentIndex}`;
    mesh.userData.provrChainId = left.chain.chainId;
    const ids = Object.freeze({
      componentIds: Object.freeze(unique([
        left.segment.componentIds?.at(-1),
        right.segment.componentIds?.[0],
      ])),
      atomIds: Object.freeze(unique([
        left.segment.atomIds?.at(-1),
        right.segment.atomIds?.[0],
      ])),
    });
    const counts = geometryCounts(geometry);
    return Object.freeze({
      mesh,
      geometry,
      material,
      type: SecondaryStructureType.LOOP,
      frameCount: built.frames.length,
      firstFrame: normalizeFrame(built.frames[0]),
      lastFrame: normalizeFrame(built.frames.at(-1)),
      visualFrames: Object.freeze(built.frames.map(normalizeFrame)),
      segment: null,
      segmentIndex: left.segmentIndex,
      chain: left.chain,
      sse: SecondaryStructureType.LOOP,
      fallbackIds: ids,
      endpointAwareLoop: false,
      boundaryTube: true,
      vertexCount: counts.vertices,
      triangleCount: counts.triangles,
      ownedTriangleCount: geometry.userData.provrCartoonOwners?.triangleOwnerIndices?.length ?? 0,
    });
  }

  #materialFor(sse, cache, staged) {
    if (cache.has(sse)) return cache.get(sse);
    const material = new THREE.MeshStandardMaterial({
      color: this.#colors.colorForSecondary(sse, this.#intent, this.#instance.instanceId),
      roughness: this.#colors.materialToken(MolecularVisualToken.CARTOON_ROUGHNESS),
      metalness: 0,
      side: THREE.DoubleSide,
    });
    material.name = `${this.#spec.representationId}:cartoon-material:${sse}`;
    cache.set(sse, material);
    staged.materials.add(material);
    return material;
  }

  #stageRegistration(record) {
    if (!this.#spec.pickable) return null;
    return this.#pickRegistry.register(record.mesh, (intersection) => {
      const owner = resolveCartoonGeometryOwner(record.geometry, intersection?.faceIndex);
      if (owner?.componentId) {
        return this.#pickTarget({
          kind: PickTargetKind.COMPONENT,
          atomIds: owner.atomId ? [owner.atomId] : [],
          componentIds: [owner.componentId],
          chainIds: owner.chainId ? [owner.chainId] : [record.chain.chainId],
        });
      }
      return this.#pickTarget({
        kind: PickTargetKind.CHAIN,
        atomIds: record.fallbackIds.atomIds,
        componentIds: record.fallbackIds.componentIds,
        chainIds: [record.chain.chainId],
      });
    }, {
      representationId: this.#spec.representationId,
      instanceId: this.#instance.instanceId,
    });
  }

  #pickTarget({ kind, atomIds, componentIds, chainIds }) {
    return new PickTarget({
      documentId: this.#model.documentId,
      modelId: this.#model.modelId,
      instanceId: this.#instance.instanceId,
      representationId: this.#spec.representationId,
      kind,
      atomIds,
      componentIds,
      chainIds,
      topologyRevision: this.#model.topologyRevision,
    });
  }

  #disposeStaged(staged) {
    for (const registration of [...staged.registrations].reverse()) {
      try { this.#pickRegistry.unregister(registration); } catch { /* preserve build failure */ }
    }
    for (const record of staged.records) record.geometry.dispose();
    for (const material of staged.materials) material.dispose();
  }

  #clearActive() {
    for (const registration of [...this.#registrations].reverse()) {
      this.#pickRegistry.unregister(registration);
    }
    this.#registrations = [];
    for (const record of this.#records) {
      if (record.mesh.parent === this.#root) this.#root.remove(record.mesh);
      record.geometry.dispose();
    }
    for (const material of this.#materials) material.dispose();
    this.#records = [];
    this.#materials = new Set();
    this.#frameDiagnostics = [];
  }

  #assertActive(operation) {
    if (this.#disposed) throw new Error(`CartoonRepresentation is disposed; cannot ${operation}`);
  }
}
