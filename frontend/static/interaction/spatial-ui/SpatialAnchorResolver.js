import * as THREE from "three";
import { PolymerType } from "../../domain/molecular/MolecularConstants.js";

const NUCLEIC_POLYMERS = new Set([
  PolymerType.DNA,
  PolymerType.RNA,
  PolymerType.DNA_RNA_HYBRID,
]);

const PROTEIN_ANCHOR_NAMES = Object.freeze(["CA", "C", "N"]);
const NUCLEIC_ANCHOR_NAMES = Object.freeze(["P", "C4'", "C4*", "C3'", "C3*", "C1'", "C1*"]);

function isFiniteVector(vector) {
  return vector && Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z);
}

function assertAnchorBuffer(buffer) {
  if (!buffer || !isFiniteVector(buffer.worldPosition) || !isFiniteVector(buffer.molecularPosition)) {
    throw new TypeError("Spatial anchor output requires finite worldPosition and molecularPosition Vector3 values");
  }
}

/**
 * Resolves authoritative molecular coordinates into spatial UI anchors.
 * `resolveInto` is allocation-free and is the only method permitted from a
 * render observer; `resolve` creates a buffer for state-transition code.
 */
export class SpatialAnchorResolver {
  #workspace;
  #canvas;
  #workspaceInverse = new THREE.Matrix4();
  #coordinate = { x: 0, y: 0, z: 0 };

  constructor({ workspace, canvas }) {
    if (!workspace) throw new TypeError("SpatialAnchorResolver requires MolecularWorkspace");
    if (!canvas) throw new TypeError("SpatialAnchorResolver requires MolecularCanvas");
    this.#workspace = workspace;
    this.#canvas = canvas;
  }

  createBuffer() {
    return {
      targetIdentityKey: null,
      worldPosition: new THREE.Vector3(),
      molecularPosition: new THREE.Vector3(),
      anchorAtomId: null,
      coordinateRevision: 0,
      instanceRevision: 0,
    };
  }

  resolve(target) {
    if (!target) return null;
    return this.resolveInto(target, this.createBuffer());
  }

  resolveInto(target, output) {
    if (!target) return null;
    assertAnchorBuffer(output);
    const instance = this.#workspace.getInstance(target.instanceId);
    const model = this.#workspace.getModel(target.modelId);
    if (!instance || !model || instance.modelId !== model.modelId || !instance.visible) return null;

    const topology = model.topology;
    const component = target.componentId ? topology.getComponent(target.componentId) : null;
    const chain = target.chainId ? topology.getChain(target.chainId) : null;
    const atomIds = component?.atomIds ?? chain?.atomIds ?? (target.atomId ? [target.atomId] : []);
    const anchorAtom = this.#chooseAnchorAtom(target, chain, atomIds, topology);
    if (!anchorAtom) return null;

    model.coordinates.getInto(anchorAtom.atomIndex, this.#coordinate);
    output.worldPosition
      .set(this.#coordinate.x, this.#coordinate.y, this.#coordinate.z);
    if (!isFiniteVector(output.worldPosition)) return null;

    const node = this.#canvas.requireStructureNode(target.instanceId);
    node.root.updateWorldMatrix(true, false);
    output.worldPosition.applyMatrix4(node.root.matrixWorld);
    if (!isFiniteVector(output.worldPosition)) return null;

    this.#canvas.molecularStageLayer.updateWorldMatrix(true, false);
    this.#workspaceInverse.copy(this.#canvas.molecularStageLayer.matrixWorld).invert();
    output.molecularPosition.copy(output.worldPosition).applyMatrix4(this.#workspaceInverse);
    if (!isFiniteVector(output.molecularPosition)) return null;

    output.targetIdentityKey = target.identityKey;
    output.anchorAtomId = anchorAtom.atomId;
    output.coordinateRevision = model.coordinateRevision;
    output.instanceRevision = instance.revision;
    return output;
  }

  #chooseAnchorAtom(target, chain, atomIds, topology) {
    if (!atomIds || atomIds.length === 0) return null;
    if (target.anchorAtomId) {
      const exact = topology.getAtom(target.anchorAtomId);
      if (exact && atomIds.includes(exact.atomId)) return exact;
    }

    const preferred = chain?.polymerType === PolymerType.PROTEIN
      ? PROTEIN_ANCHOR_NAMES
      : NUCLEIC_POLYMERS.has(chain?.polymerType)
        ? NUCLEIC_ANCHOR_NAMES
        : [];
    for (const name of preferred) {
      for (const atomId of atomIds) {
        const atom = topology.getAtom(atomId);
        if (atom?.normalizedName === name) return atom;
      }
    }
    for (const atomId of atomIds) {
      const atom = topology.getAtom(atomId);
      if (atom) return atom;
    }
    return null;
  }
}
