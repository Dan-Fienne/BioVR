import { createOpaqueId } from "../shared/ImmutableJson.js";
import { ProjectAuditEvent } from "./ProjectAuditEvent.js";

export class ProjectAuditTrail {
  #projectId;
  #capacity;
  #events = [];
  #sequence = 0;
  #disposed = false;

  constructor({ projectId, capacity = 500 }) {
    if (!Number.isInteger(capacity) || capacity < 10 || capacity > 10000) {
      throw new RangeError("Audit capacity must be in [10, 10000]");
    }
    this.#projectId = String(projectId);
    this.#capacity = capacity;
  }

  get count() { this.#assertActive(); return this.#events.length; }
  get latestSequence() { return this.#sequence; }

  append({ type, status = "committed", source = "system", details = {} }) {
    this.#assertActive();
    const event = new ProjectAuditEvent({
      sequence: ++this.#sequence,
      eventId: createOpaqueId("audit"),
      type,
      status,
      projectId: this.#projectId,
      source,
      occurredAt: new Date().toISOString(),
      details,
    });
    this.#events.push(event);
    if (this.#events.length > this.#capacity) this.#events.splice(0, this.#events.length - this.#capacity);
    return event;
  }

  list({ limit = this.#capacity } = {}) {
    this.#assertActive();
    const normalized = Math.max(0, Math.min(Number(limit) || 0, this.#capacity));
    return Object.freeze(this.#events.slice(-normalized));
  }

  diagnostics() {
    this.#assertActive();
    return Object.freeze({
      count: this.#events.length,
      capacity: this.#capacity,
      latestSequence: this.#sequence,
      latest: this.#events.at(-1) ?? null,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#events = [];
    this.#disposed = true;
  }

  #assertActive() {
    if (this.#disposed) throw new Error("ProjectAuditTrail is disposed");
  }
}
