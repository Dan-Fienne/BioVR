import * as THREE from "three";
import { RigidTransform3D } from "../../../domain/molecular/RigidTransform3D.js";
import { PickTargetKind } from "../../RepresentationConstants.js";
import { PickTarget } from "../../picking/PickTarget.js";
import { TargetCoordinateCandidatePreview } from "../../targeting/TargetCoordinateCandidatePreview.js";
import { LineGeometryBuilder } from "./LineGeometryBuilder.js";

/** Dense, low-cost bond projection with explicit resource and pick ownership. */
export class LineRepresentation {
  #model;
  #instance;
  #spec;
  #pickRegistry;
  #line = null;
  #material = null;
  #bonds = [];
  #registration = null;
  #builder = new LineGeometryBuilder();
  #previewId = null;
  #previewTarget = null;
  #previewTransform = RigidTransform3D.identity();
  #coordinatePreview = new TargetCoordinateCandidatePreview();

  constructor({ model, instance, spec, pickRegistry }) {
    this.#model = model;
    this.#instance = instance;
    this.#spec = spec;
    this.#pickRegistry = pickRegistry;
  }

  get root() { return this.#line; }

  build() {
    const { geometry, bonds } = this.#builder.build(this.#model, this.#spec);
    this.#bonds = bonds;
    this.#material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
    });
    this.#line = new THREE.LineSegments(geometry, this.#material);
    this.#line.name = `${this.#spec.representationId}:line`;
    try {
      this.#registration = this.#pickRegistry.register(
        this.#line,
        (hit) => this.#target(hit),
        { representationId: this.#spec.representationId, instanceId: this.#instance.instanceId },
      );
      return Object.freeze({ root: this.#line, resources: Object.freeze([]) });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  updateCoordinates() {
    if (!this.#line) return;
    const next = this.#builder.build(this.#model, this.#spec);
    const previous = this.#line.geometry;
    this.#line.geometry = next.geometry;
    this.#bonds = next.bonds;
    previous.dispose();
  }

  beginTargetRigidPreview(target, previewId) {
    if (this.#previewId && this.#previewId !== String(previewId)) throw new Error("Line preview already active");
    this.#previewId = String(previewId);
    this.#previewTarget = target;
    this.#previewTransform = RigidTransform3D.identity();
    return true;
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    if (this.#previewId !== String(previewId)) throw new Error("Line preview identity mismatch");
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
    if (!commit) this.updateCoordinates();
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
    if (result) this.updateCoordinates();
    return result;
  }

  commitTargetCoordinateChange(target, transformMatrix, { previewId = null, coordinateCandidate = false } = {}) {
    if (coordinateCandidate) {
      if (previewId) this.#coordinatePreview.clear(target, previewId);
      this.updateCoordinates();
      return Object.freeze({ updated: true, rebuildRequired: false, coordinateCandidate: true });
    }
    if (previewId) this.clearTargetRigidPreview(target, previewId, { commit: true });
    else this.updateCoordinates();
    return Object.freeze({ updated: true, rebuildRequired: false });
  }

  setVisible(visible) { if (this.#line) this.#line.visible = Boolean(visible); }
  diagnostics() { return Object.freeze({ lineSegments: this.#bonds.length }); }

  dispose() {
    if (this.#registration) this.#pickRegistry.unregister(this.#registration);
    this.#registration = null;
    if (this.#line?.parent) this.#line.parent.remove(this.#line);
    this.#line?.geometry?.dispose();
    this.#material?.dispose();
    this.#line = null;
    this.#material = null;
    this.#bonds = [];
  }


  #updateCandidatePositions() {
    const attribute = this.#line?.geometry?.getAttribute("position");
    if (!attribute) return;
    for (let index = 0; index < this.#bonds.length; index += 1) {
      const bond = this.#bonds[index];
      const atoms = [this.#model.topology.getAtom(bond.atomAId), this.#model.topology.getAtom(bond.atomBId)];
      atoms.forEach((atom, endpoint) => {
        if (!atom) return;
        const source = this.#model.coordinates.get(atom.atomIndex);
        const point = this.#coordinatePreview.positionForAtom(atom, source);
        attribute.setXYZ(index * 2 + endpoint, point.x, point.y, point.z);
      });
    }
    attribute.needsUpdate = true;
    this.#line.geometry.boundingBox = null;
    this.#line.geometry.boundingSphere = null;
    this.#line.geometry.computeBoundingSphere();
  }

  #updatePreviewPositions() {
    const attribute = this.#line?.geometry?.getAttribute("position");
    if (!attribute || !this.#previewTarget) return;
    for (let index = 0; index < this.#bonds.length; index += 1) {
      const bond = this.#bonds[index];
      const atoms = [this.#model.topology.getAtom(bond.atomAId), this.#model.topology.getAtom(bond.atomBId)];
      atoms.forEach((atom, endpoint) => {
        if (!atom) return;
        const point = this.#model.coordinates.get(atom.atomIndex);
        const projected = this.#previewTarget.includesAtom(atom)
          ? this.#previewTransform.applyToPoint([point.x, point.y, point.z])
          : point;
        const offset = index * 2 + endpoint;
        attribute.setXYZ(offset, projected.x, projected.y, projected.z);
      });
    }
    attribute.needsUpdate = true;
    this.#line.geometry.boundingBox = null;
    this.#line.geometry.boundingSphere = null;
    this.#line.geometry.computeBoundingSphere();
  }

  #target(hit) {
    const index = Math.floor((Number(hit?.index) || 0) / 2);
    const bond = this.#bonds[index];
    if (!bond) return null;
    return new PickTarget({
      documentId: this.#model.documentId,
      modelId: this.#model.modelId,
      instanceId: this.#instance.instanceId,
      representationId: this.#spec.representationId,
      kind: PickTargetKind.BOND,
      bondIds: [bond.bondId],
      atomIds: [bond.atomAId, bond.atomBId],
      topologyRevision: this.#model.topologyRevision,
    });
  }
}
