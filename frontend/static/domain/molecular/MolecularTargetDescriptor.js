import { assertMolecularCoordinateTargetKind, MolecularCoordinateTargetKind } from "./MolecularCoordinateTargetKind.js";

function requiredId(value, label) {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new TypeError(`${label} is required`);
  if (normalized.length > 256) throw new RangeError(`${label} exceeds 256 characters`);
  return normalized;
}

function entityIdFor(kind, value) {
  if (kind === MolecularCoordinateTargetKind.STRUCTURE) return null;
  return requiredId(value, "entityId");
}

/** Stable, serializable identity of a molecular coordinate target. */
export class MolecularTargetDescriptor {
  constructor({ kind, instanceId, modelId, entityId = null }) {
    this.kind = assertMolecularCoordinateTargetKind(kind);
    this.instanceId = requiredId(instanceId, "instanceId");
    this.modelId = requiredId(modelId, "modelId");
    this.entityId = entityIdFor(this.kind, entityId);
    this.identityKey = this.entityId
      ? `${this.kind}|${this.instanceId}|${this.modelId}|${this.entityId}`
      : `${this.kind}|${this.instanceId}|${this.modelId}`;
    Object.freeze(this);
  }

  static structure({ instanceId, modelId }) {
    return new MolecularTargetDescriptor({ kind: MolecularCoordinateTargetKind.STRUCTURE, instanceId, modelId });
  }

  static chain({ instanceId, modelId, chainId }) {
    return new MolecularTargetDescriptor({
      kind: MolecularCoordinateTargetKind.CHAIN,
      instanceId,
      modelId,
      entityId: chainId,
    });
  }

  static residue({ instanceId, modelId, componentId }) {
    return new MolecularTargetDescriptor({
      kind: MolecularCoordinateTargetKind.RESIDUE,
      instanceId,
      modelId,
      entityId: componentId,
    });
  }

  static component({ instanceId, modelId, componentId }) {
    return new MolecularTargetDescriptor({
      kind: MolecularCoordinateTargetKind.COMPONENT,
      instanceId,
      modelId,
      entityId: componentId,
    });
  }

  static atom({ instanceId, modelId, atomId }) {
    return new MolecularTargetDescriptor({
      kind: MolecularCoordinateTargetKind.ATOM,
      instanceId,
      modelId,
      entityId: atomId,
    });
  }

  static from(value) {
    return value instanceof MolecularTargetDescriptor ? value : new MolecularTargetDescriptor(value ?? {});
  }

  toJSON() {
    return Object.freeze({
      kind: this.kind,
      instanceId: this.instanceId,
      modelId: this.modelId,
      entityId: this.entityId,
      identityKey: this.identityKey,
    });
  }
}
