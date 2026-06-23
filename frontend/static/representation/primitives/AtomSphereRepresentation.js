import * as THREE from "three";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";
import { PickTargetKind } from "../RepresentationConstants.js";
import { PickTarget } from "../picking/PickTarget.js";
import { TargetCoordinateCandidatePreview } from "../targeting/TargetCoordinateCandidatePreview.js";
import { MolecularVisualToken } from "../high-fidelity/color/MolecularColorSystem.js";
import {
  MolecularVisualScope,
  classifyAtomRole,
  componentMap,
  coordinateVector,
  setInstanceMatrix,
  visibleAtomRecords,
} from "./PrimitiveUtilities.js";

/**
 * Product-level atom projection using one scoped instanced sphere mesh.
 * Carbon inherits the owning molecular object's identity color while hetero
 * atoms preserve softened scientific element colors.
 */
export class AtomSphereRepresentation {
  #model;
  #instance;
  #spec;
  #visualPolicy;
  #intentProfile;
  #qualityProfile;
  #pickRegistry;
  #colors;
  #scope;
  #mesh = null;
  #geometry = null;
  #material = null;
  #atoms = [];
  #registrationId = null;
  #previewId = null;
  #previewTarget = null;
  #previewTransform = RigidTransform3D.identity();
  #coordinatePreview = new TargetCoordinateCandidatePreview();

  constructor({
    model,
    instance,
    spec,
    visualPolicy,
    intentProfile,
    pickRegistry,
    colorSystem,
    qualityProfile = null,
    scope = MolecularVisualScope.ALL,
  }) {
    this.#model = model;
    this.#instance = instance;
    this.#spec = spec;
    this.#visualPolicy = visualPolicy;
    this.#intentProfile = intentProfile;
    this.#pickRegistry = pickRegistry;
    this.#colors = colorSystem;
    this.#qualityProfile = qualityProfile;
    this.#scope = scope;
  }

  build() {
    const components = componentMap(this.#model.topology);
    this.#atoms = visibleAtomRecords(this.#model, this.#spec, { scope: this.#scope });
    this.#geometry = new THREE.SphereGeometry(
      1,
      this.#qualityProfile?.atomSegments.width ?? 14,
      this.#qualityProfile?.atomSegments.height ?? 10,
    );
    this.#material = new THREE.MeshStandardMaterial({
      roughness: this.#colors.materialToken(
        this.#scope === MolecularVisualScope.HETEROGEN
          ? MolecularVisualToken.HETEROGEN_ATOM_ROUGHNESS
          : MolecularVisualToken.ATOM_ROUGHNESS,
      ),
      metalness: 0,
      vertexColors: true,
      dithering: true,
    });
    this.#mesh = new THREE.InstancedMesh(this.#geometry, this.#material, Math.max(this.#atoms.length, 1));
    this.#mesh.name = this.#scope === MolecularVisualScope.HETEROGEN
      ? `${this.#spec.representationId}:heterogen-atoms`
      : `${this.#spec.representationId}:atoms`;
    this.#mesh.count = this.#atoms.length;
    this.#mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.#mesh.frustumCulled = true;
    this.#mesh.renderOrder = this.#scope === MolecularVisualScope.HETEROGEN ? 8 : 2;
    this.#mesh.userData.provrInteractionInstances = Object.freeze({
      kind: "atom",
      componentIds: Object.freeze(this.#atoms.map((atom) => Object.freeze([atom.componentId]))),
      chainIds: Object.freeze(this.#atoms.map((atom) => Object.freeze([atom.chainId]))),
      atomIds: Object.freeze(this.#atoms.map((atom) => Object.freeze([atom.atomId]))),
    });
    try {
      this.#updateMatrices(components);
      this.#registrationId = this.#pickRegistry.register(
        this.#mesh,
        (intersection) => this.#targetForInstance(intersection.instanceId),
        { representationId: this.#spec.representationId, instanceId: this.#instance.instanceId },
      );
      return Object.freeze({ root: this.#mesh, resources: Object.freeze([]) });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  updateCoordinates() {
    if (!this.#mesh) return;
    this.#updateMatrices(componentMap(this.#model.topology));
  }

  beginTargetRigidPreview(target, previewId) {
    if (this.#previewId && this.#previewId !== String(previewId)) throw new Error("Atom preview already active");
    this.#previewId = String(previewId);
    this.#previewTarget = target;
    this.#previewTransform = RigidTransform3D.identity();
    return true;
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    if (this.#previewId !== String(previewId)) throw new Error("Atom preview identity mismatch");
    this.#previewTarget = target;
    this.#previewTransform = RigidTransform3D.fromMatrix4(transformMatrix.elements ?? transformMatrix);
    this.#updateMatrices(componentMap(this.#model.topology));
    return true;
  }

  clearTargetRigidPreview(target, previewId, { commit = false } = {}) {
    if (this.#previewId !== String(previewId)) return false;
    this.#previewId = null;
    this.#previewTarget = null;
    this.#previewTransform = RigidTransform3D.identity();
    if (!commit) this.#updateMatrices(componentMap(this.#model.topology));
    return true;
  }

  beginTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.begin(target, previewId, preview);
    this.#updateMatrices(componentMap(this.#model.topology));
    return result;
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.update(target, previewId, preview);
    this.#updateMatrices(componentMap(this.#model.topology));
    return result;
  }

  clearTargetCoordinatePreview(target, previewId) {
    const result = this.#coordinatePreview.clear(target, previewId);
    if (result) this.#updateMatrices(componentMap(this.#model.topology));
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

  setVisible(visible) { if (this.#mesh) this.#mesh.visible = Boolean(visible); }

  diagnostics() {
    const key = this.#scope === MolecularVisualScope.HETEROGEN ? "heterogenAtoms" : "polymerAtoms";
    return Object.freeze({
      [key]: this.#atoms.length,
      [`${this.#scope}AtomMeshes`]: this.#mesh ? 1 : 0,
      [`${this.#scope}AtomDepiction`]: "provr_luminous_satin_spheres_v1",
    });
  }

  dispose() {
    if (this.#registrationId) this.#pickRegistry.unregister(this.#registrationId);
    this.#registrationId = null;
    if (this.#mesh?.parent) this.#mesh.parent.remove(this.#mesh);
    this.#geometry?.dispose();
    this.#material?.dispose();
    this.#mesh = null;
    this.#geometry = null;
    this.#material = null;
    this.#atoms = [];
  }

  #updateMatrices(components) {
    const identityColor = this.#colors.colorForStructure(this.#instance.instanceId);
    this.#atoms.forEach((atom, index) => {
      const component = components.get(atom.componentId);
      const role = classifyAtomRole(component);
      const heterogenScale = role.heterogen ? 1.08 : 1;
      const radius = this.#visualPolicy.radiusFor(atom.element, role)
        * this.#intentProfile.atomScale
        * heterogenScale;
      let position = coordinateVector(this.#model, atom, {
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
        layer: "atoms",
      });
      const candidate = this.#coordinatePreview.positionForAtom(atom, position);
      position = new THREE.Vector3(candidate.x, candidate.y, candidate.z);
      if (this.#previewTarget?.includesAtom(atom)) {
        const next = this.#previewTransform.applyToPoint([position.x, position.y, position.z]);
        position = new THREE.Vector3(next.x, next.y, next.z);
      }
      setInstanceMatrix(this.#mesh, index, position, radius, null, {
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
        layer: "atoms",
      });
      const componentColor = role.heterogen && component?.componentType
        ? this.#colors.colorForComponent(component.componentType)
        : identityColor;
      const atomColor = this.#visualPolicy.colorForAtom(atom.element, {
        identityColor,
        componentColor,
      });
      this.#mesh.setColorAt(index, atomColor);
    });
    this.#mesh.instanceMatrix.needsUpdate = true;
    if (this.#mesh.instanceColor) this.#mesh.instanceColor.needsUpdate = true;
    if (this.#mesh.count > 0) this.#mesh.computeBoundingSphere();
  }

  #targetForInstance(instanceId) {
    if (!Number.isInteger(instanceId) || instanceId < 0 || instanceId >= this.#atoms.length) return null;
    const atom = this.#atoms[instanceId];
    return new PickTarget({
      documentId: this.#model.documentId,
      modelId: this.#model.modelId,
      instanceId: this.#instance.instanceId,
      representationId: this.#spec.representationId,
      kind: PickTargetKind.ATOM,
      atomIds: [atom.atomId],
      componentIds: [atom.componentId],
      chainIds: [atom.chainId],
      topologyRevision: this.#model.topologyRevision,
    });
  }
}
