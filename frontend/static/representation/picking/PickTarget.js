import { PickTargetKind } from "../RepresentationConstants.js";

const KINDS = new Set(Object.values(PickTargetKind));
function normalizeIds(values) {
  return Object.freeze([...new Set((values ?? []).map(String).filter(Boolean))]);
}

/** Immutable semantic bridge from render primitives to molecular identity. */
export class PickTarget {
  constructor({
    documentId, modelId, instanceId, representationId, kind,
    atomIds = [], bondIds = [], componentIds = [], chainIds = [], topologyRevision,
  }) {
    for (const [label, value] of Object.entries({ documentId, modelId, instanceId, representationId })) {
      if (typeof value !== "string" || value.trim() === "") throw new TypeError(`PickTarget ${label} is required`);
    }
    if (!KINDS.has(kind)) throw new RangeError(`Unsupported PickTarget kind: ${kind}`);
    if (!Number.isInteger(topologyRevision) || topologyRevision < 1) {
      throw new RangeError("PickTarget topologyRevision must be a positive integer");
    }
    this.documentId = documentId;
    this.modelId = modelId;
    this.instanceId = instanceId;
    this.representationId = representationId;
    this.kind = kind;
    this.atomIds = normalizeIds(atomIds);
    this.bondIds = normalizeIds(bondIds);
    this.componentIds = normalizeIds(componentIds);
    this.chainIds = normalizeIds(chainIds);
    this.topologyRevision = topologyRevision;
    Object.freeze(this);
  }

  toJSON() {
    return {
      documentId: this.documentId,
      modelId: this.modelId,
      instanceId: this.instanceId,
      representationId: this.representationId,
      kind: this.kind,
      atomIds: [...this.atomIds],
      bondIds: [...this.bondIds],
      componentIds: [...this.componentIds],
      chainIds: [...this.chainIds],
      topologyRevision: this.topologyRevision,
    };
  }
}
