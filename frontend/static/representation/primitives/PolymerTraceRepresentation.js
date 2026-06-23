import * as THREE from "three";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";
import { PolymerType } from "../../domain/molecular/MolecularConstants.js";
import { PickTargetKind } from "../RepresentationConstants.js";
import { PickTarget } from "../picking/PickTarget.js";
import { TargetCoordinateCandidatePreview } from "../targeting/TargetCoordinateCandidatePreview.js";
import { computeValidatedBounds } from "../geometry/GeometryValidation.js";
import { atomMap, coordinateVector } from "./PrimitiveUtilities.js";

const PROTEIN_MARKERS = new Set(["CA"]);
const NUCLEIC_MARKERS = new Set(["P", "C4'", "C4*"]);

function markerForComponent(component, atomsById) {
  const accepted = component.polymerType === PolymerType.PROTEIN ? PROTEIN_MARKERS : NUCLEIC_MARKERS;
  for (const atomId of component.atomIds) {
    const atom = atomsById.get(atomId);
    if (atom && accepted.has(atom.normalizedName)) return atom;
  }
  return null;
}

/** Permanent low-complexity polymer trace for overview, fallback, and diagnostics. */
export class PolymerTraceRepresentation {
  #model; #instance; #spec; #intentProfile; #pickRegistry;
  #line = null; #material = null; #segments = []; #registrationId = null;
  #previewId = null; #previewTarget = null; #previewTransform = RigidTransform3D.identity();
  #coordinatePreview = new TargetCoordinateCandidatePreview();

  constructor({ model, instance, spec, intentProfile, pickRegistry }) {
    this.#model = model; this.#instance = instance; this.#spec = spec;
    this.#intentProfile = intentProfile; this.#pickRegistry = pickRegistry;
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    this.#material = new THREE.LineBasicMaterial({ color: 0x8bf0dc, transparent: true, opacity: this.#intentProfile.traceOpacity });
    this.#line = new THREE.LineSegments(geometry, this.#material);
    this.#line.name = `${this.#spec.representationId}:polymer-trace`;
    try {
      this.#rebuildGeometry();
      this.#registrationId = this.#pickRegistry.register(
        this.#line,
        (intersection) => this.#targetForIntersection(intersection),
        { representationId: this.#spec.representationId, instanceId: this.#instance.instanceId },
      );
      return Object.freeze({ root: this.#line, resources: Object.freeze([]) });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  updateCoordinates() { this.#rebuildGeometry(); }

  beginTargetRigidPreview(target, previewId) {
    if (this.#previewId && this.#previewId !== String(previewId)) throw new Error("Trace preview already active");
    this.#previewId = String(previewId);
    this.#previewTarget = target;
    this.#previewTransform = RigidTransform3D.identity();
    return true;
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    if (this.#previewId !== String(previewId)) throw new Error("Trace preview identity mismatch");
    this.#previewTarget = target;
    this.#previewTransform = RigidTransform3D.fromMatrix4(transformMatrix.elements ?? transformMatrix);
    this.#updatePreviewPositions();
    return true;
  }

  clearTargetRigidPreview(target, previewId, { commit = false } = {}) {
    if (this.#previewId !== String(previewId)) return false;
    this.#previewId = null;
    this.#previewTarget = null;
    this.#previewTransform = RigidTransform3D.identity();
    if (!commit) this.#rebuildGeometry();
    return true;
  }

  beginTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.begin(target, previewId, preview);
    this.#updateCandidatePositions();
    return result;
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.update(target, previewId, preview);
    this.#updateCandidatePositions();
    return result;
  }

  clearTargetCoordinatePreview(target, previewId) {
    const result = this.#coordinatePreview.clear(target, previewId);
    if (result) this.#rebuildGeometry();
    return result;
  }

  commitTargetCoordinateChange(target, transformMatrix, { previewId = null, coordinateCandidate = false } = {}) {
    if (coordinateCandidate) {
      if (previewId) this.#coordinatePreview.clear(target, previewId);
      this.#rebuildGeometry();
      return Object.freeze({ updated: true, rebuildRequired: false, coordinateCandidate: true });
    }
    if (previewId) this.clearTargetRigidPreview(target, previewId, { commit: true });
    else this.#rebuildGeometry();
    return Object.freeze({ updated: true, rebuildRequired: false });
  }

  setVisible(visible) { if (this.#line) this.#line.visible = Boolean(visible); }
  diagnostics() { return Object.freeze({ traceSegments: this.#segments.length, lines: this.#line ? 1 : 0 }); }
  dispose() {
    if (this.#registrationId) this.#pickRegistry.unregister(this.#registrationId);
    this.#registrationId = null;
    if (this.#line?.parent) this.#line.parent.remove(this.#line);
    this.#line?.geometry?.dispose();
    this.#material?.dispose();
    this.#line = null; this.#material = null; this.#segments = [];
  }


  #updateCandidatePositions() {
    const attribute = this.#line?.geometry?.getAttribute("position");
    if (!attribute) return;
    this.#segments.forEach((segment, segmentIndex) => {
      segment.atomIds.forEach((atomId, endpoint) => {
        const atom = this.#model.topology.getAtom(atomId);
        if (!atom) return;
        const source = this.#model.coordinates.get(atom.atomIndex);
        const point = this.#coordinatePreview.positionForAtom(atom, source);
        attribute.setXYZ(segmentIndex * 2 + endpoint, point.x, point.y, point.z);
      });
    });
    attribute.needsUpdate = true;
    this.#line.geometry.boundingBox = null;
    this.#line.geometry.boundingSphere = null;
    this.#line.geometry.computeBoundingSphere();
  }

  #updatePreviewPositions() {
    const attribute = this.#line?.geometry?.getAttribute("position");
    if (!attribute || !this.#previewTarget) return;
    this.#segments.forEach((segment, segmentIndex) => {
      segment.atomIds.forEach((atomId, endpoint) => {
        const atom = this.#model.topology.getAtom(atomId);
        if (!atom) return;
        const point = this.#model.coordinates.get(atom.atomIndex);
        const projected = this.#previewTarget.includesAtom(atom)
          ? this.#previewTransform.applyToPoint([point.x, point.y, point.z])
          : point;
        attribute.setXYZ(segmentIndex * 2 + endpoint, projected.x, projected.y, projected.z);
      });
    });
    attribute.needsUpdate = true;
    this.#line.geometry.boundingBox = null;
    this.#line.geometry.boundingSphere = null;
    this.#line.geometry.computeBoundingSphere();
  }

  #rebuildGeometry() {
    if (!this.#line) return;
    const atoms = atomMap(this.#model.topology);
    const components = new Map(this.#model.topology.listComponents().map((component) => [component.componentId, component]));
    const positions = [];
    this.#segments = [];
    for (const chain of this.#model.topology.listChains()) {
      if (![PolymerType.PROTEIN, PolymerType.DNA, PolymerType.RNA, PolymerType.DNA_RNA_HYBRID].includes(chain.polymerType)) continue;
      let previous = null;
      for (const componentId of chain.componentIds) {
        const component = components.get(componentId);
        const marker = component ? markerForComponent(component, atoms) : null;
        if (!marker) { previous = null; continue; }
        if (previous) {
          const a = coordinateVector(this.#model, previous.atom);
          const b = coordinateVector(this.#model, marker);
          positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
          this.#segments.push(Object.freeze({
            atomIds: Object.freeze([previous.atom.atomId, marker.atomId]),
            componentIds: Object.freeze([previous.component.componentId, component.componentId]),
            chainId: chain.chainId,
          }));
        }
        previous = { atom: marker, component };
      }
    }
    this.#line.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.#line.geometry.userData.provrInteractionSegments = Object.freeze(this.#segments.map((segment) => Object.freeze({
      componentIds: segment.componentIds,
      chainIds: Object.freeze([segment.chainId]),
    })));
    this.#line.geometry.boundingBox = null;
    this.#line.geometry.boundingSphere = null;
    if (positions.length) {
      computeValidatedBounds(this.#line.geometry, {
        label: "Polymer trace geometry",
        layer: "polymer-trace",
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
      });
    }
  }

  #targetForIntersection(intersection) {
    const segmentIndex = Number.isInteger(intersection?.index) ? Math.floor(intersection.index / 2) : 0;
    const segment = this.#segments[Math.max(0, Math.min(segmentIndex, this.#segments.length - 1))];
    if (!segment) return null;
    return new PickTarget({
      documentId: this.#model.documentId,
      modelId: this.#model.modelId,
      instanceId: this.#instance.instanceId,
      representationId: this.#spec.representationId,
      kind: PickTargetKind.CHAIN,
      atomIds: segment.atomIds,
      componentIds: segment.componentIds,
      chainIds: [segment.chainId],
      topologyRevision: this.#model.topologyRevision,
    });
  }
}
