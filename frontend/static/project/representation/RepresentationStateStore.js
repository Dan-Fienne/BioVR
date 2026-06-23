import { RepresentationSpec } from "../../representation/RepresentationSpec.js";
import { CommandRevisionConflictError } from "../domain/ProjectErrors.js";

export class RepresentationStateStore {
  #specs = new Map();
  #revision = 0;
  #listeners = new Set();
  #disposed = false;

  get revision() { this.#assertActive(); return this.#revision; }
  get count() { this.#assertActive(); return this.#specs.size; }

  has(instanceId) { this.#assertActive(); return this.#specs.has(String(instanceId)); }
  get(instanceId) { this.#assertActive(); return this.#specs.get(String(instanceId)) ?? null; }

  require(instanceId) {
    const spec = this.get(instanceId);
    if (!spec) throw new RangeError(`Unknown representation state for instance: ${instanceId}`);
    return spec;
  }

  list() { this.#assertActive(); return Object.freeze([...this.#specs.values()]); }

  register(spec) {
    this.#assertActive();
    if (!(spec instanceof RepresentationSpec)) throw new TypeError("register requires RepresentationSpec");
    if (this.#specs.has(spec.instanceId)) throw new Error(`Representation state already exists: ${spec.instanceId}`);
    this.#specs.set(spec.instanceId, spec);
    this.#revision += 1;
    this.#notify("representation_state.registered", spec.instanceId, null, spec);
    return spec;
  }

  replace(instanceId, nextSpec, expectedSpecRevision) {
    this.#assertActive();
    const key = String(instanceId);
    const current = this.require(key);
    if (!(nextSpec instanceof RepresentationSpec)) throw new TypeError("nextSpec must be RepresentationSpec");
    if (nextSpec.instanceId !== key || nextSpec.representationId !== current.representationId) {
      throw new TypeError("Replacement RepresentationSpec identity must remain stable");
    }
    if (current.specRevision !== expectedSpecRevision) {
      throw new CommandRevisionConflictError(key, expectedSpecRevision, current.specRevision);
    }
    if (nextSpec.specRevision !== current.specRevision + 1) {
      throw new RangeError("Replacement spec revision must advance exactly once");
    }
    this.#specs.set(key, nextSpec);
    this.#revision += 1;
    this.#notify("representation_state.replaced", key, current, nextSpec);
    return Object.freeze({ before: current, after: nextSpec, revision: this.#revision });
  }

  remove(instanceId) {
    this.#assertActive();
    const key = String(instanceId);
    const current = this.#specs.get(key);
    if (!current) return null;
    this.#specs.delete(key);
    this.#revision += 1;
    this.#notify("representation_state.removed", key, current, null);
    return current;
  }

  subscribe(listener) {
    this.#assertActive();
    if (typeof listener !== "function") throw new TypeError("Representation state listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  snapshot() {
    this.#assertActive();
    return Object.freeze({
      revision: this.#revision,
      count: this.#specs.size,
      items: Object.freeze(this.list().map((spec) => Object.freeze({
        representationId: spec.representationId,
        instanceId: spec.instanceId,
        specRevision: spec.specRevision,
        quality: spec.quality,
        visible: spec.visible,
        filter: spec.filter,
      }))),
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#specs.clear();
    this.#listeners.clear();
    this.#disposed = true;
  }

  #notify(type, instanceId, before, after) {
    const event = Object.freeze({ type, instanceId, before, after, revision: this.#revision });
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* observers cannot break state ownership */ }
    }
  }

  #assertActive() { if (this.#disposed) throw new Error("RepresentationStateStore is disposed"); }
}
