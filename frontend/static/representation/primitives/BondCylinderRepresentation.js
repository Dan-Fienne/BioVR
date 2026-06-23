import * as THREE from "three";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";
import { PickTargetKind } from "../RepresentationConstants.js";
import { PickTarget } from "../picking/PickTarget.js";
import { TargetCoordinateCandidatePreview } from "../targeting/TargetCoordinateCandidatePreview.js";
import { MolecularVisualToken } from "../high-fidelity/color/MolecularColorSystem.js";
import {
  MolecularVisualScope,
  atomMap,
  classifyAtomRole,
  componentMap,
  coordinateVector,
  setInstanceMatrix,
  visibleBondRecords,
} from "./PrimitiveUtilities.js";

const EPSILON = 1e-8;

/**
 * Product-level Ball-and-Stick bonds.
 * Each chemical bond is rendered as two endpoint-colored satin half-bonds in a
 * single InstancedMesh, preserving one draw call per visual scope and semantic
 * bond picking for both halves.
 */
export class BondCylinderRepresentation {
  #model;
  #instance;
  #spec;
  #visualPolicy;
  #intentProfile;
  #pickRegistry;
  #qualityProfile;
  #colors;
  #scope;
  #mesh = null;
  #geometry = null;
  #material = null;
  #bonds = [];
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
    this.#qualityProfile = qualityProfile;
    this.#colors = colorSystem;
    this.#scope = scope;
  }

  build() {
    const atoms = atomMap(this.#model.topology);
    const components = componentMap(this.#model.topology);
    this.#bonds = visibleBondRecords(this.#model, this.#spec, { scope: this.#scope });
    this.#geometry = new THREE.CylinderGeometry(
      1,
      1,
      1,
      this.#qualityProfile?.bondRadialSegments ?? 10,
      1,
      false,
    );
    this.#material = new THREE.MeshStandardMaterial({
      roughness: this.#colors.materialToken(MolecularVisualToken.BOND_ROUGHNESS),
      metalness: 0,
      vertexColors: true,
      dithering: true,
    });
    const capacity = Math.max(this.#bonds.length * 2, 1);
    this.#mesh = new THREE.InstancedMesh(this.#geometry, this.#material, capacity);
    this.#mesh.name = this.#scope === MolecularVisualScope.HETEROGEN
      ? `${this.#spec.representationId}:heterogen-bonds`
      : `${this.#spec.representationId}:bonds`;
    this.#mesh.count = this.#bonds.length * 2;
    this.#mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.#mesh.renderOrder = this.#scope === MolecularVisualScope.HETEROGEN ? 7 : 1;
    const interactionComponents = [];
    const interactionChains = [];
    const interactionAtoms = [];
    for (const bond of this.#bonds) {
      const atomA = atoms.get(bond.atomAId);
      const atomB = atoms.get(bond.atomBId);
      const componentIds = Object.freeze([...new Set([atomA?.componentId, atomB?.componentId].filter(Boolean))]);
      const chainIds = Object.freeze([...new Set([atomA?.chainId, atomB?.chainId].filter(Boolean))]);
      const atomIds = Object.freeze([bond.atomAId, bond.atomBId]);
      interactionComponents.push(componentIds, componentIds);
      interactionChains.push(chainIds, chainIds);
      interactionAtoms.push(atomIds, atomIds);
    }
    this.#mesh.userData.provrInteractionInstances = Object.freeze({
      kind: "bond",
      componentIds: Object.freeze(interactionComponents),
      chainIds: Object.freeze(interactionChains),
      atomIds: Object.freeze(interactionAtoms),
    });
    try {
      this.#updateMatrices(atoms, components);
      this.#registrationId = this.#pickRegistry.register(
        this.#mesh,
        (intersection) => this.#targetForInstance(intersection.instanceId, atoms),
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
    this.#updateMatrices(atomMap(this.#model.topology), componentMap(this.#model.topology));
  }

  beginTargetRigidPreview(target, previewId) {
    if (this.#previewId && this.#previewId !== String(previewId)) throw new Error("Bond preview already active");
    this.#previewId = String(previewId);
    this.#previewTarget = target;
    this.#previewTransform = RigidTransform3D.identity();
    return true;
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    if (this.#previewId !== String(previewId)) throw new Error("Bond preview identity mismatch");
    this.#previewTarget = target;
    this.#previewTransform = RigidTransform3D.fromMatrix4(transformMatrix.elements ?? transformMatrix);
    this.#updateMatrices(atomMap(this.#model.topology), componentMap(this.#model.topology));
    return true;
  }

  clearTargetRigidPreview(target, previewId, { commit = false } = {}) {
    if (this.#previewId !== String(previewId)) return false;
    this.#previewId = null;
    this.#previewTarget = null;
    this.#previewTransform = RigidTransform3D.identity();
    if (!commit) this.#updateMatrices(atomMap(this.#model.topology), componentMap(this.#model.topology));
    return true;
  }

  beginTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.begin(target, previewId, preview);
    this.#updateMatrices(atomMap(this.#model.topology), componentMap(this.#model.topology));
    return result;
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    const result = this.#coordinatePreview.update(target, previewId, preview);
    this.#updateMatrices(atomMap(this.#model.topology), componentMap(this.#model.topology));
    return result;
  }

  clearTargetCoordinatePreview(target, previewId) {
    const result = this.#coordinatePreview.clear(target, previewId);
    if (result) this.#updateMatrices(atomMap(this.#model.topology), componentMap(this.#model.topology));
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
    const key = this.#scope === MolecularVisualScope.HETEROGEN ? "heterogenBonds" : "polymerBonds";
    return Object.freeze({
      [key]: this.#bonds.length,
      [`${this.#scope}BondMeshes`]: this.#mesh ? 1 : 0,
      [`${this.#scope}BondInstances`]: this.#bonds.length * 2,
      [`${this.#scope}BondDepiction`]: "provr_endpoint_colored_half_bonds_v1",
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
    this.#bonds = [];
  }

  #updateMatrices(atoms, components) {
    const up = new THREE.Vector3(0, 1, 0);
    const direction = new THREE.Vector3();
    const midpoint = new THREE.Vector3();
    const firstCenter = new THREE.Vector3();
    const secondCenter = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const zeroScale = new THREE.Vector3(0, 0, 0);
    const identityColor = this.#colors.colorForStructure(this.#instance.instanceId);
    const scopeScale = this.#scope === MolecularVisualScope.HETEROGEN ? 1.12 : 1;
    const radius = this.#visualPolicy.bondRadius() * this.#intentProfile.bondScale * scopeScale;

    this.#bonds.forEach((bond, bondIndex) => {
      const firstInstance = bondIndex * 2;
      const secondInstance = firstInstance + 1;
      const atomA = atoms.get(bond.atomAId);
      const atomB = atoms.get(bond.atomBId);
      if (!atomA || !atomB) {
        setInstanceMatrix(this.#mesh, firstInstance, midpoint.set(0, 0, 0), zeroScale, null, {
          representationId: this.#spec.representationId,
          instanceId: this.#instance.instanceId,
          layer: "bonds",
        });
        setInstanceMatrix(this.#mesh, secondInstance, midpoint, zeroScale, null, {
          representationId: this.#spec.representationId,
          instanceId: this.#instance.instanceId,
          layer: "bonds",
        });
        return;
      }

      let a = coordinateVector(this.#model, atomA, {
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
        layer: "bonds",
      });
      let b = coordinateVector(this.#model, atomB, {
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
        layer: "bonds",
      });
      const candidateA = this.#coordinatePreview.positionForAtom(atomA, a);
      const candidateB = this.#coordinatePreview.positionForAtom(atomB, b);
      a = new THREE.Vector3(candidateA.x, candidateA.y, candidateA.z);
      b = new THREE.Vector3(candidateB.x, candidateB.y, candidateB.z);
      if (this.#previewTarget?.includesAtom(atomA)) {
        const next = this.#previewTransform.applyToPoint([a.x, a.y, a.z]);
        a = new THREE.Vector3(next.x, next.y, next.z);
      }
      if (this.#previewTarget?.includesAtom(atomB)) {
        const next = this.#previewTransform.applyToPoint([b.x, b.y, b.z]);
        b = new THREE.Vector3(next.x, next.y, next.z);
      }
      direction.copy(b).sub(a);
      const length = direction.length();
      midpoint.copy(a).add(b).multiplyScalar(0.5);
      if (!Number.isFinite(length) || length < EPSILON) {
        setInstanceMatrix(this.#mesh, firstInstance, midpoint, zeroScale, null, {
          representationId: this.#spec.representationId,
          instanceId: this.#instance.instanceId,
          layer: "bonds",
        });
        setInstanceMatrix(this.#mesh, secondInstance, midpoint, zeroScale, null, {
          representationId: this.#spec.representationId,
          instanceId: this.#instance.instanceId,
          layer: "bonds",
        });
        return;
      }

      direction.multiplyScalar(1 / length);
      quaternion.setFromUnitVectors(up, direction);
      firstCenter.copy(a).add(midpoint).multiplyScalar(0.5);
      secondCenter.copy(midpoint).add(b).multiplyScalar(0.5);
      const halfScale = new THREE.Vector3(radius, length * 0.5, radius);
      setInstanceMatrix(this.#mesh, firstInstance, firstCenter, halfScale, quaternion, {
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
        layer: "bonds",
      });
      setInstanceMatrix(this.#mesh, secondInstance, secondCenter, halfScale, quaternion, {
        representationId: this.#spec.representationId,
        instanceId: this.#instance.instanceId,
        layer: "bonds",
      });

      const componentA = components.get(atomA.componentId);
      const componentB = components.get(atomB.componentId);
      const roleA = classifyAtomRole(componentA);
      const roleB = classifyAtomRole(componentB);
      const componentColorA = roleA.heterogen && componentA?.componentType
        ? this.#colors.colorForComponent(componentA.componentType)
        : identityColor;
      const componentColorB = roleB.heterogen && componentB?.componentType
        ? this.#colors.colorForComponent(componentB.componentType)
        : identityColor;
      this.#mesh.setColorAt(firstInstance, this.#visualPolicy.colorForBondEndpoint(atomA.element, {
        identityColor,
        componentColor: componentColorA,
      }));
      this.#mesh.setColorAt(secondInstance, this.#visualPolicy.colorForBondEndpoint(atomB.element, {
        identityColor,
        componentColor: componentColorB,
      }));
    });

    this.#mesh.instanceMatrix.needsUpdate = true;
    if (this.#mesh.instanceColor) this.#mesh.instanceColor.needsUpdate = true;
    if (this.#mesh.count > 0) this.#mesh.computeBoundingSphere();
  }

  #targetForInstance(instanceId, atoms) {
    if (!Number.isInteger(instanceId) || instanceId < 0) return null;
    const bondIndex = Math.floor(instanceId / 2);
    if (bondIndex >= this.#bonds.length) return null;
    const bond = this.#bonds[bondIndex];
    const atomA = atoms.get(bond.atomAId);
    const atomB = atoms.get(bond.atomBId);
    return new PickTarget({
      documentId: this.#model.documentId,
      modelId: this.#model.modelId,
      instanceId: this.#instance.instanceId,
      representationId: this.#spec.representationId,
      kind: PickTargetKind.BOND,
      atomIds: [bond.atomAId, bond.atomBId],
      bondIds: [bond.bondId],
      componentIds: [atomA?.componentId, atomB?.componentId].filter(Boolean),
      chainIds: [atomA?.chainId, atomB?.chainId].filter(Boolean),
      topologyRevision: this.#model.topologyRevision,
    });
  }
}
