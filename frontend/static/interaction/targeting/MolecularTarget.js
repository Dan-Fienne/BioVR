import { MolecularTargetKind } from "../InteractionConstants.js";

const KINDS = new Set(Object.values(MolecularTargetKind));

function optionalId(value, label) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${label} must be a non-empty string when provided`);
  }
  return value;
}

/**
 * Immutable, serializable interaction identity resolved from a transient PickTarget.
 * Three.js objects, face indexes and intersection records are intentionally excluded.
 */
export class MolecularTarget {
  constructor({
    documentId,
    modelId,
    instanceId,
    kind,
    componentId = null,
    chainId = null,
    atomId = null,
    bondId = null,
    anchorAtomId = null,
    sourceKind,
    sourceRepresentationId,
    topologyRevision,
    coordinateRevision,
    instanceRevision,
    label,
  }) {
    for (const [name, value] of Object.entries({ documentId, modelId, instanceId, sourceRepresentationId })) {
      if (typeof value !== "string" || value.trim() === "") {
        throw new TypeError(`MolecularTarget ${name} is required`);
      }
    }
    if (!KINDS.has(kind)) throw new RangeError(`Unsupported MolecularTarget kind: ${kind}`);
    if (!Number.isInteger(topologyRevision) || topologyRevision < 1) {
      throw new RangeError("MolecularTarget topologyRevision must be a positive integer");
    }
    if (!Number.isInteger(coordinateRevision) || coordinateRevision < 0) {
      throw new RangeError("MolecularTarget coordinateRevision must be a non-negative integer");
    }
    if (!Number.isInteger(instanceRevision) || instanceRevision < 0) {
      throw new RangeError("MolecularTarget instanceRevision must be a non-negative integer");
    }
    if (typeof sourceKind !== "string" || sourceKind.trim() === "") {
      throw new TypeError("MolecularTarget sourceKind is required");
    }
    if (typeof label !== "string" || label.trim() === "") {
      throw new TypeError("MolecularTarget label is required");
    }

    this.documentId = documentId;
    this.modelId = modelId;
    this.instanceId = instanceId;
    this.kind = kind;
    this.componentId = optionalId(componentId, "componentId");
    this.chainId = optionalId(chainId, "chainId");
    this.atomId = optionalId(atomId, "atomId");
    this.bondId = optionalId(bondId, "bondId");
    this.anchorAtomId = optionalId(anchorAtomId, "anchorAtomId");
    this.sourceKind = sourceKind;
    this.sourceRepresentationId = sourceRepresentationId;
    this.topologyRevision = topologyRevision;
    this.coordinateRevision = coordinateRevision;
    this.instanceRevision = instanceRevision;
    this.label = label;
    this.identityKey = MolecularTarget.#identityKey({
      kind,
      instanceId,
      componentId: this.componentId,
      chainId: this.chainId,
    });
    Object.freeze(this);
  }

  sameIdentity(other) {
    return other instanceof MolecularTarget && other.identityKey === this.identityKey;
  }

  static #identityKey({ kind, instanceId, componentId, chainId }) {
    if (kind === MolecularTargetKind.RESIDUE || kind === MolecularTargetKind.COMPONENT) {
      if (!componentId) throw new TypeError(`${kind} MolecularTarget requires componentId`);
      return `${kind}|${instanceId}|${componentId}`;
    }
    if (kind === MolecularTargetKind.CHAIN) {
      if (!chainId) throw new TypeError("chain MolecularTarget requires chainId");
      return `${kind}|${instanceId}|${chainId}`;
    }
    return `${kind}|${instanceId}`;
  }

  toJSON() {
    return Object.freeze({
      documentId: this.documentId,
      modelId: this.modelId,
      instanceId: this.instanceId,
      kind: this.kind,
      componentId: this.componentId,
      chainId: this.chainId,
      atomId: this.atomId,
      bondId: this.bondId,
      anchorAtomId: this.anchorAtomId,
      sourceKind: this.sourceKind,
      sourceRepresentationId: this.sourceRepresentationId,
      topologyRevision: this.topologyRevision,
      coordinateRevision: this.coordinateRevision,
      instanceRevision: this.instanceRevision,
      label: this.label,
      identityKey: this.identityKey,
    });
  }
}
