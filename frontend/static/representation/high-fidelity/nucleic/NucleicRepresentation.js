import * as THREE from "three";
import { PickTargetKind } from "../../RepresentationConstants.js";
import { PickTarget } from "../../picking/PickTarget.js";
import { MolecularVisualToken } from "../color/MolecularColorSystem.js";
import { NucleicChainResolver } from "./NucleicChainResolver.js";
import { NucleicTraceBuilder } from "./NucleicTraceBuilder.js";
import { NucleicFrameFieldBuilder } from "./NucleicFrameFieldBuilder.js";
import { NucleicBackboneGeometryBuilder } from "./NucleicBackboneGeometryBuilder.js";
import { NucleicBaseGeometryBuilder } from "./NucleicBaseGeometryBuilder.js";
import { NUCLEIC_VISUAL_SIGNATURE, NucleicStylePolicy } from "./NucleicStylePolicy.js";
import { TargetRigidObjectPreview } from "../../targeting/TargetRigidObjectPreview.js";

function targetForOwner({ model, instance, spec, chain, component, atomIds }) {
  return new PickTarget({
    documentId: model.documentId,
    modelId: model.modelId,
    instanceId: instance.instanceId,
    representationId: spec.representationId,
    kind: PickTargetKind.COMPONENT,
    atomIds,
    componentIds: component ? [component.componentId] : [],
    chainIds: [chain.chainId],
    topologyRevision: model.topologyRevision,
  });
}

function ownerResolver({ geometry, recordsByComponentId, model, instance, spec, chain }) {
  const owners = geometry.userData.provrNucleicOwners;
  return (intersection) => {
    if (!Number.isInteger(intersection.faceIndex) || intersection.faceIndex < 0) return null;
    const ownerIndex = owners?.triangleOwnerIndices?.[intersection.faceIndex];
    const componentId = owners?.componentIds?.[ownerIndex];
    const record = recordsByComponentId.get(componentId);
    if (!record) return null;
    const atomIds = [
      record.atoms.p?.atomId,
      record.atoms.c4?.atomId,
      record.atoms.c1?.atomId,
      record.atoms.glycosidic?.atomId,
      ...record.ringAtoms.map((atom) => atom.atomId),
    ].filter(Boolean);
    return targetForOwner({
      model, instance, spec, chain, component: record.component, atomIds,
    });
  };
}

/**
 * Single production DNA/RNA depiction: deposited sugar-phosphate rails, actual
 * base-ring planes, restrained bevels and residue-level semantic picking.
 */
export class NucleicRepresentation {
  #model;
  #instance;
  #spec;
  #pickRegistry;
  #colors;
  #quality;
  #intent;
  #root = new THREE.Group();
  #resources = [];
  #registrations = [];
  #resolver = new NucleicChainResolver();
  #traceBuilder = new NucleicTraceBuilder();
  #frameBuilder = new NucleicFrameFieldBuilder();
  #backboneGeometryBuilder = new NucleicBackboneGeometryBuilder();
  #baseGeometryBuilder = new NucleicBaseGeometryBuilder();
  #stylePolicy = new NucleicStylePolicy();
  #statistics = this.#emptyStatistics();
  #targetPreview = new TargetRigidObjectPreview();

  constructor({ model, instance, spec, pickRegistry, colorSystem, qualityProfile, intent }) {
    this.#model = model;
    this.#instance = instance;
    this.#spec = spec;
    this.#pickRegistry = pickRegistry;
    this.#colors = colorSystem;
    this.#quality = qualityProfile;
    this.#intent = intent;
    this.#root.name = `${spec.representationId}:nucleic`;
  }

  get root() { return this.#root; }

  build() {
    this.#rebuild();
    return Object.freeze({ root: this.#root, resources: Object.freeze([...this.#resources]) });
  }

  updateCoordinates() { this.#rebuild(); }

  beginTargetRigidPreview(target, previewId) {
    return this.#targetPreview.begin(
      previewId,
      this.#root.children.filter((object) => target.includesChain(object.userData.provrChainId)),
    );
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    return this.#targetPreview.update(previewId, transformMatrix);
  }

  clearTargetRigidPreview(target, previewId, options = {}) {
    return this.#targetPreview.clear(previewId, options);
  }

  commitTargetCoordinateChange(target, transformMatrix, { previewId = null } = {}) {
    if (previewId) {
      this.#targetPreview.clear(previewId, { commit: true });
      return Object.freeze({ updated: true, rebuildRequired: false });
    }
    this.#rebuild();
    return Object.freeze({ updated: true, rebuildRequired: true });
  }

  setVisible(visible) { this.#root.visible = Boolean(visible); }

  diagnostics() {
    return Object.freeze({
      nucleicBackbones: this.#statistics.backboneMeshes,
      nucleicBases: this.#statistics.bases,
      nucleicChains: this.#statistics.chains,
      nucleicSegments: this.#statistics.segments,
      nucleicBackboneVertices: this.#statistics.backboneVertices,
      nucleicBackboneTriangles: this.#statistics.backboneTriangles,
      nucleicBaseVertices: this.#statistics.baseVertices,
      nucleicBaseTriangles: this.#statistics.baseTriangles,
      nucleicNaturalFrames: this.#statistics.naturalFrames,
      nucleicTransportedFrames: this.#statistics.transportedFrames,
      nucleicFrameSignCorrections: this.#statistics.frameSignCorrections,
      nucleicBaseSignCorrections: this.#statistics.baseSignCorrections,
      nucleicFallbackBasePlanes: this.#statistics.fallbackBasePlanes,
      nucleicSkippedComponents: this.#statistics.skippedComponents,
      nucleicChainBreaks: this.#statistics.chainBreaks,
      nucleicDepiction: NUCLEIC_VISUAL_SIGNATURE,
      nucleicScientificBasis: "deposited_sugar_phosphate_and_base_ring_planes",
      nucleicPairingInference: false,
      nucleicSingleProductionPath: true,
      artDirection: "provr_luminous_spatial_studio_v1",
    });
  }

  dispose() {
    this.#clear();
    if (this.#root.parent) this.#root.parent.remove(this.#root);
  }

  #rebuild() {
    const stagedObjects = [];
    const stagedResources = [];
    const stagedRegistrations = [];
    const statistics = this.#emptyStatistics();
    const style = this.#stylePolicy.resolve(this.#quality);
    try {
      const resolved = this.#resolver.resolve(this.#model);
      statistics.chains = resolved.diagnostics.resolvedChains;
      statistics.skippedComponents = resolved.diagnostics.skippedNucleotides;
      statistics.fallbackBasePlanes = resolved.diagnostics.missingBasePlanes;

      for (let chainOrdinal = 0; chainOrdinal < resolved.chains.length; chainOrdinal += 1) {
        const chainRecord = resolved.chains[chainOrdinal];
        const recordsByComponentId = new Map(
          chainRecord.records.map((record) => [record.componentId, record]),
        );
        const color = this.#colors.colorForNucleicStrand(
          chainRecord.chain.polymerType,
          chainOrdinal,
        );
        const backboneMaterial = new THREE.MeshStandardMaterial({
          color,
          roughness: this.#colors.materialToken(MolecularVisualToken.NUCLEIC_BACKBONE_ROUGHNESS),
          metalness: 0,
        });
        const baseMaterial = new THREE.MeshStandardMaterial({
          color: color.clone().lerp(new THREE.Color(0xffffff), 0.18),
          roughness: this.#colors.materialToken(MolecularVisualToken.NUCLEIC_BASE_ROUGHNESS),
          metalness: 0,
          side: THREE.FrontSide,
        });
        stagedResources.push(backboneMaterial, baseMaterial);

        const traces = this.#traceBuilder.build(chainRecord, {
          samplesPerAnchor: style.samplesPerAnchor,
        });
        statistics.segments += traces.length;
        statistics.chainBreaks += Math.max(0, traces.length - 1);
        for (let segmentIndex = 0; segmentIndex < traces.length; segmentIndex += 1) {
          const frameField = this.#frameBuilder.build(traces[segmentIndex]);
          statistics.naturalFrames += frameField.diagnostics.naturalFrames;
          statistics.transportedFrames += frameField.diagnostics.transportedFrames;
          statistics.frameSignCorrections += frameField.diagnostics.signCorrections;
          const geometry = this.#backboneGeometryBuilder.build(frameField, {
            radius: style.backboneRadius,
            radialSegments: style.backboneRadialSegments,
            capSegments: style.backboneCapSegments,
          });
          if (!geometry) continue;
          const mesh = new THREE.Mesh(geometry, backboneMaterial);
          mesh.name = `${this.#spec.representationId}:nucleic-backbone:${chainRecord.chain.chainId}:${segmentIndex}`;
          mesh.userData.provrChainId = chainRecord.chain.chainId;
          stagedObjects.push(mesh);
          stagedResources.push(geometry);
          stagedRegistrations.push(this.#pickRegistry.register(
            mesh,
            ownerResolver({
              geometry,
              recordsByComponentId,
              model: this.#model,
              instance: this.#instance,
              spec: this.#spec,
              chain: chainRecord.chain,
            }),
            { representationId: this.#spec.representationId, instanceId: this.#instance.instanceId },
          ));
          statistics.backboneMeshes += 1;
          statistics.backboneVertices += geometry.getAttribute("position")?.count ?? 0;
          statistics.backboneTriangles += geometry.index?.count / 3 ?? 0;
        }

        const baseResult = this.#baseGeometryBuilder.build(chainRecord, style);
        statistics.bases += baseResult.diagnostics.bases;
        statistics.baseSignCorrections += baseResult.diagnostics.signCorrections;
        if (baseResult.geometry) {
          const mesh = new THREE.Mesh(baseResult.geometry, baseMaterial);
          mesh.name = `${this.#spec.representationId}:nucleic-bases:${chainRecord.chain.chainId}`;
          mesh.userData.provrChainId = chainRecord.chain.chainId;
          stagedObjects.push(mesh);
          stagedResources.push(baseResult.geometry);
          stagedRegistrations.push(this.#pickRegistry.register(
            mesh,
            ownerResolver({
              geometry: baseResult.geometry,
              recordsByComponentId,
              model: this.#model,
              instance: this.#instance,
              spec: this.#spec,
              chain: chainRecord.chain,
            }),
            { representationId: this.#spec.representationId, instanceId: this.#instance.instanceId },
          ));
          statistics.baseVertices += baseResult.geometry.getAttribute("position")?.count ?? 0;
          statistics.baseTriangles += baseResult.geometry.index?.count / 3 ?? 0;
        }

      }
    } catch (error) {
      for (const id of stagedRegistrations.reverse()) this.#pickRegistry.unregister(id);
      for (const resource of stagedResources.reverse()) resource.dispose?.();
      throw error;
    }

    this.#clear();
    for (const object of stagedObjects) this.#root.add(object);
    this.#resources.push(...stagedResources);
    this.#registrations.push(...stagedRegistrations);
    this.#statistics = statistics;
  }

  #clear() {
    for (const id of this.#registrations) this.#pickRegistry.unregister(id);
    this.#registrations.length = 0;
    for (const resource of [...this.#resources].reverse()) resource.dispose?.();
    this.#resources.length = 0;
    this.#root.clear();
    this.#statistics = this.#emptyStatistics();
  }

  #emptyStatistics() {
    return {
      chains: 0,
      segments: 0,
      backboneMeshes: 0,
      bases: 0,
      backboneVertices: 0,
      backboneTriangles: 0,
      baseVertices: 0,
      baseTriangles: 0,
      naturalFrames: 0,
      transportedFrames: 0,
      frameSignCorrections: 0,
      baseSignCorrections: 0,
      fallbackBasePlanes: 0,
      skippedComponents: 0,
      chainBreaks: 0,
    };
  }
}
