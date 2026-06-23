import * as THREE from "three";
import { ComponentType, PolymerType } from "../../domain/molecular/MolecularConstants.js";
import { InteractionDiagnosticCode, MolecularTargetKind } from "../InteractionConstants.js";
import { MolecularTarget } from "./MolecularTarget.js";
import { TargetResolutionError } from "./TargetResolutionError.js";

const RESIDUE_COMPONENT_TYPES = new Set([
  ComponentType.STANDARD_AMINO_ACID,
  ComponentType.MODIFIED_AMINO_ACID,
  ComponentType.DNA_NUCLEOTIDE,
  ComponentType.RNA_NUCLEOTIDE,
  ComponentType.MODIFIED_NUCLEOTIDE,
]);

const NUCLEIC_POLYMERS = new Set([
  PolymerType.DNA,
  PolymerType.RNA,
  PolymerType.DNA_RNA_HYBRID,
]);

function finitePoint(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function chainDisplayId(chain) {
  const source = chain?.sourceIdentifiers ?? {};
  return source.sourceChainId || source.authAsymId || source.labelAsymId || chain?.chainId || "?";
}

function componentDisplayLabel(component, chain) {
  const source = component?.sourceIdentifiers ?? {};
  const sequence = source.authSeqId ?? source.labelSeqId ?? source.generatedOrdinal ?? "?";
  const insertion = source.insertionCode || "";
  return `${chainDisplayId(chain)}:${component?.name || "UNK"}${sequence}${insertion}`;
}

function atomPosition(model, atom) {
  const coordinate = model.coordinates.get(atom.atomIndex);
  return new THREE.Vector3(coordinate.x, coordinate.y, coordinate.z);
}

/**
 * Converts transient Representation hits into stable residue-first molecular targets.
 * It is read-only with respect to MolecularWorkspace and never stores Three.js identity.
 */
export class MolecularTargetResolver {
  #workspace;
  #canvasProvider;

  constructor({ workspace, canvas = null, canvasProvider = null }) {
    if (!workspace) throw new TypeError("MolecularTargetResolver requires MolecularWorkspace");
    if (!canvas && typeof canvasProvider !== "function") {
      throw new TypeError("MolecularTargetResolver requires MolecularCanvas or canvasProvider");
    }
    this.#workspace = workspace;
    this.#canvasProvider = typeof canvasProvider === "function" ? canvasProvider : () => canvas;
  }

  resolveHit(hit) {
    if (!hit?.target) return null;
    const pick = hit.target;
    const instance = this.#workspace.getInstance(pick.instanceId);
    if (!instance || instance.disposed || !instance.visible || !instance.selectable) {
      throw new TargetResolutionError(
        InteractionDiagnosticCode.TARGET_STALE,
        `Pick target references an unavailable instance: ${pick.instanceId}`,
        { instanceId: pick.instanceId },
      );
    }
    const model = this.#workspace.getModel(pick.modelId);
    if (!model || model.disposed || model.documentId !== pick.documentId || instance.modelId !== model.modelId) {
      throw new TargetResolutionError(
        InteractionDiagnosticCode.TARGET_STALE,
        "Pick target document/model/instance identity no longer matches the workspace",
        { documentId: pick.documentId, modelId: pick.modelId, instanceId: pick.instanceId },
      );
    }
    if (model.topologyRevision !== pick.topologyRevision) {
      throw new TargetResolutionError(
        InteractionDiagnosticCode.TARGET_STALE,
        "Pick target topology revision is stale",
        { expected: pick.topologyRevision, actual: model.topologyRevision, modelId: model.modelId },
      );
    }

    const topology = model.topology;
    const canvas = this.#canvasProvider();
    if (!canvas) throw new TargetResolutionError(
      InteractionDiagnosticCode.TARGET_UNRESOLVED,
      "Molecular Canvas is unavailable during target resolution",
      { instanceId: instance.instanceId },
    );
    const node = canvas.requireStructureNode(instance.instanceId);
    node.root.updateWorldMatrix(true, false);
    const hitPoint = finitePoint(hit.intersection?.point) ? hit.intersection.point : null;
    const candidateAtoms = pick.atomIds.map((atomId) => topology.getAtom(atomId)).filter(Boolean);
    const candidateComponents = pick.componentIds
      .map((componentId) => topology.getComponent(componentId))
      .filter(Boolean);

    const sourceAtom = this.#nearestAtom(candidateAtoms, model, node.root.matrixWorld, hitPoint);
    let component = sourceAtom ? topology.getComponent(sourceAtom.componentId) : null;
    if (!component) component = this.#nearestComponent(candidateComponents, model, node.root.matrixWorld, hitPoint);
    if (!component && candidateComponents.length > 0) component = candidateComponents[0];
    if (!component && sourceAtom) component = topology.getComponent(sourceAtom.componentId);

    let chain = component ? topology.getChain(component.chainId) : null;
    if (!chain) {
      chain = pick.chainIds.map((chainId) => topology.getChain(chainId)).find(Boolean) ?? null;
    }
    const anchorAtom = component
      ? this.#anchorAtom(component, chain, topology, model, node.root.matrixWorld, hitPoint)
      : sourceAtom;

    const kind = component
      ? RESIDUE_COMPONENT_TYPES.has(component.componentType)
        ? MolecularTargetKind.RESIDUE
        : MolecularTargetKind.COMPONENT
      : chain
        ? MolecularTargetKind.CHAIN
        : MolecularTargetKind.PROTEIN;

    const label = component
      ? componentDisplayLabel(component, chain)
      : chain
        ? chainDisplayId(chain)
        : instance.displayName;

    return new MolecularTarget({
      documentId: model.documentId,
      modelId: model.modelId,
      instanceId: instance.instanceId,
      kind,
      componentId: component?.componentId ?? null,
      chainId: chain?.chainId ?? null,
      atomId: sourceAtom?.atomId ?? pick.atomIds[0] ?? null,
      bondId: pick.bondIds[0] ?? null,
      anchorAtomId: anchorAtom?.atomId ?? null,
      sourceKind: pick.kind,
      sourceRepresentationId: pick.representationId,
      topologyRevision: model.topologyRevision,
      coordinateRevision: model.coordinateRevision,
      instanceRevision: instance.revision,
      label,
    });
  }

  validate(target) {
    if (!(target instanceof MolecularTarget)) return false;
    const instance = this.#workspace.getInstance(target.instanceId);
    const model = this.#workspace.getModel(target.modelId);
    if (!instance || instance.disposed || !model || model.disposed) return false;
    if (instance.modelId !== model.modelId || model.documentId !== target.documentId) return false;
    if (model.topologyRevision !== target.topologyRevision) return false;
    if (target.componentId && !model.topology.getComponent(target.componentId)) return false;
    if (target.chainId && !model.topology.getChain(target.chainId)) return false;
    if (target.atomId && !model.topology.getAtom(target.atomId)) return false;
    return true;
  }

  #nearestAtom(atoms, model, matrixWorld, hitPoint) {
    if (atoms.length === 0) return null;
    if (!hitPoint) return atoms[0];
    let nearest = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const atom of atoms) {
      const point = atomPosition(model, atom).applyMatrix4(matrixWorld);
      const distance = point.distanceToSquared(hitPoint);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = atom;
      }
    }
    return nearest;
  }

  #nearestComponent(components, model, matrixWorld, hitPoint) {
    if (components.length === 0) return null;
    if (!hitPoint) return components[0];
    const topology = model.topology;
    let nearest = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const component of components) {
      for (const atomId of component.atomIds) {
        const atom = topology.getAtom(atomId);
        if (!atom) continue;
        const point = atomPosition(model, atom).applyMatrix4(matrixWorld);
        const distance = point.distanceToSquared(hitPoint);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = component;
        }
      }
    }
    return nearest ?? components[0];
  }

  #anchorAtom(component, chain, topology, model, matrixWorld, hitPoint) {
    const atoms = component.atomIds.map((atomId) => topology.getAtom(atomId)).filter(Boolean);
    if (atoms.length === 0) return null;
    const preferredNames = chain?.polymerType === PolymerType.PROTEIN
      ? ["CA", "C", "N"]
      : NUCLEIC_POLYMERS.has(chain?.polymerType)
        ? ["P", "C4'", "C4*", "C3'", "C3*", "C1'", "C1*"]
        : [];
    for (const name of preferredNames) {
      const match = atoms.find((atom) => atom.normalizedName === name);
      if (match) return match;
    }
    return this.#nearestAtom(atoms, model, matrixWorld, hitPoint) ?? atoms[0];
  }
}
