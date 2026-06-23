/** Owns render-object to semantic-target registrations for desktop . */
export class PickRegistry {
  #objects = new WeakMap();
  #registrations = new Map();
  #nextId = 1;
  #disposed = false;

  register(object3d, resolver, { representationId, instanceId } = {}) {
    this.#assertActive();
    if (!object3d || typeof object3d !== "object") throw new TypeError("Pick registration requires an Object3D");
    if (typeof resolver !== "function") throw new TypeError("Pick registration resolver must be a function");
    const registrationId = `pick-registration:${this.#nextId++}`;
    const record = Object.freeze({ registrationId, object3d, resolver, representationId: String(representationId || ""), instanceId: String(instanceId || "") });
    this.#objects.set(object3d, record);
    this.#registrations.set(registrationId, record);
    return registrationId;
  }

  resolve(intersection) {
    this.#assertActive();
    let current = intersection?.object ?? null;
    while (current) {
      const record = this.#objects.get(current);
      if (record) return record.resolver(intersection);
      current = current.parent ?? null;
    }
    return null;
  }

  unregister(registrationId) {
    this.#assertActive();
    const record = this.#registrations.get(registrationId);
    if (!record) return false;
    this.#objects.delete(record.object3d);
    this.#registrations.delete(registrationId);
    return true;
  }

  unregisterInstance(instanceId) {
    return this.#removeMatching((record) => record.instanceId === instanceId);
  }

  diagnostics() {
    this.#assertActive();
    return Object.freeze({ registrations: this.#registrations.size });
  }

  dispose() {
    if (this.#disposed) return;
    this.#objects = new WeakMap();
    this.#registrations.clear();
    this.#disposed = true;
  }

  #removeMatching(predicate) {
    this.#assertActive();
    let removed = 0;
    for (const [id, record] of [...this.#registrations]) {
      if (predicate(record) && this.unregister(id)) removed += 1;
    }
    return removed;
  }

  #assertActive() { if (this.#disposed) throw new Error("PickRegistry is disposed"); }
}
