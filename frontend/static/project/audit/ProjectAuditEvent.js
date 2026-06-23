import { immutableJson, normalizeNonEmptyString } from "../shared/ImmutableJson.js";

export class ProjectAuditEvent {
  constructor({ sequence, eventId, type, status, projectId, source, occurredAt, details = {} }) {
    if (!Number.isInteger(sequence) || sequence < 1) throw new RangeError("Audit sequence must be positive");
    this.sequence = sequence;
    this.eventId = normalizeNonEmptyString(eventId, "eventId", { maxLength: 192 });
    this.type = normalizeNonEmptyString(type, "type", { maxLength: 128 });
    this.status = normalizeNonEmptyString(status, "status", { maxLength: 64 });
    this.projectId = normalizeNonEmptyString(projectId, "projectId", { maxLength: 192 });
    this.source = normalizeNonEmptyString(source || "system", "source", { maxLength: 96 });
    if (!Number.isFinite(Date.parse(occurredAt))) throw new TypeError("occurredAt must be an ISO date-time string");
    this.occurredAt = new Date(occurredAt).toISOString();
    this.details = immutableJson(details, "audit details");
    Object.freeze(this);
  }
}
