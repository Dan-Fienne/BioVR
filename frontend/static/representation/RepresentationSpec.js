import { RepresentationQuality, RepresentationType } from "./RepresentationConstants.js";
import { InvalidRepresentationSpecError } from "./RepresentationErrors.js";

const TYPES = new Set(Object.values(RepresentationType));
const QUALITIES = new Set(Object.values(RepresentationQuality));

function cloneAndFreeze(value, label) {
  if (value == null) return Object.freeze({});
  if (Array.isArray(value)) return Object.freeze(value.map((item) => cloneAndFreeze(item, label)));
  if (typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new InvalidRepresentationSpecError(`${label} must contain only plain JSON-compatible values`);
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) result[key] = cloneAndFreeze(item, `${label}.${key}`);
  return Object.freeze(result);
}

/** Persistable, renderer-neutral request describing how an instance should be projected. */
export class RepresentationSpec {
  constructor({
    representationId,
    instanceId,
    type = RepresentationType.COMPOSITE,
    visible = true,
    pickable = true,
    filter = {},
    style = {},
    quality = RepresentationQuality.BALANCED,
    specRevision = 1,
  }) {
    if (typeof representationId !== "string" || representationId.trim() === "") {
      throw new InvalidRepresentationSpecError("representationId must be a non-empty string");
    }
    if (typeof instanceId !== "string" || instanceId.trim() === "") {
      throw new InvalidRepresentationSpecError("instanceId must be a non-empty string");
    }
    if (!TYPES.has(type)) throw new InvalidRepresentationSpecError(`Unsupported representation type: ${type}`);
    if (!QUALITIES.has(quality)) throw new InvalidRepresentationSpecError(`Unsupported representation quality: ${quality}`);
    if (!Number.isInteger(specRevision) || specRevision < 1) {
      throw new InvalidRepresentationSpecError("specRevision must be a positive integer");
    }
    this.representationId = representationId;
    this.instanceId = instanceId;
    this.type = type;
    this.visible = Boolean(visible);
    this.pickable = Boolean(pickable);
    this.filter = cloneAndFreeze(filter, "filter");
    this.style = cloneAndFreeze(style, "style");
    this.quality = quality;
    this.specRevision = specRevision;
    Object.freeze(this);
  }

  withChanges(changes = {}) {
    return new RepresentationSpec({ ...this, ...changes, specRevision: this.specRevision + 1 });
  }
}
