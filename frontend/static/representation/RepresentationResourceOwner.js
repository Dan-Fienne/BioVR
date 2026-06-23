function disposeResource(resource) {
  if (typeof resource === "function") return resource();
  if (resource && typeof resource.dispose === "function") return resource.dispose();
  if (resource && resource.parent && typeof resource.parent.remove === "function") {
    resource.parent.remove(resource);
  }
  return undefined;
}

/** Explicit reverse-order ownership for render resources, registrations, and subscriptions. */
export class RepresentationResourceOwner {
  #entries = [];
  #disposed = false;

  own(resource, label = "resource") {
    if (this.#disposed) throw new Error("RepresentationResourceOwner is disposed");
    this.#entries.push(Object.freeze({ resource, label: String(label) }));
    return resource;
  }

  get size() { return this.#entries.length; }

  async dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    const failures = [];
    for (const entry of [...this.#entries].reverse()) {
      try { await disposeResource(entry.resource); }
      catch (error) { failures.push(Object.freeze({ label: entry.label, error })); }
    }
    this.#entries.length = 0;
    if (failures.length) throw new AggregateError(failures.map((item) => item.error), "Representation resource cleanup failed");
  }
}
