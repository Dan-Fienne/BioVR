/** Dependency-aware frontend lifecycle with startup rollback and reverse cleanup. */
export class ApplicationLifecycle {
  #modules = new Map();
  #started = [];
  #sealed = false;

  register(module) {
    if (this.#sealed) throw new Error("Application lifecycle is sealed");
    if (!module || typeof module.name !== "string" || module.name.trim() === "") {
      throw new TypeError("Lifecycle module requires a non-empty name");
    }
    if (typeof module.start !== "function" || typeof module.stop !== "function") {
      throw new TypeError(`Lifecycle module ${module.name} must implement start() and stop()`);
    }
    if (this.#modules.has(module.name)) throw new Error(`Lifecycle module already exists: ${module.name}`);
    this.#modules.set(module.name, Object.freeze({ dependencies: [], ...module }));
    return module;
  }

  seal() {
    this.#resolveOrder();
    this.#sealed = true;
    return this;
  }

  async start(context) {
    if (!this.#sealed) this.seal();
    if (this.#started.length > 0) return;
    const order = this.#resolveOrder();
    try {
      for (const module of order) {
        await module.start(context);
        this.#started.push(module);
      }
    } catch (error) {
      await this.#rollback(context);
      throw error;
    }
  }

  async stop(context) {
    const failures = [];
    for (const module of [...this.#started].reverse()) {
      try {
        await module.stop(context);
      } catch (error) {
        failures.push(error);
      }
    }
    this.#started.length = 0;
    if (failures.length > 0) throw new AggregateError(failures, "Frontend lifecycle shutdown failed");
  }

  async #rollback(context) {
    try {
      await this.stop(context);
    } catch {
      // The original startup failure remains authoritative. Individual cleanup
      // failures are emitted by the diagnostics service owned by the caller.
    }
  }

  #resolveOrder() {
    const resolved = [];
    const visiting = new Set();
    const visited = new Set();
    const visit = (name) => {
      if (visited.has(name)) return;
      if (visiting.has(name)) throw new Error(`Frontend lifecycle dependency cycle: ${name}`);
      const module = this.#modules.get(name);
      if (!module) throw new Error(`Unknown frontend lifecycle dependency: ${name}`);
      visiting.add(name);
      for (const dependency of module.dependencies ?? []) visit(dependency);
      visiting.delete(name);
      visited.add(name);
      resolved.push(module);
    };
    for (const name of this.#modules.keys()) visit(name);
    return resolved;
  }
}
