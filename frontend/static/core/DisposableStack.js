/** Owns synchronous and asynchronous cleanup callbacks in reverse registration order. */
export class DisposableStack {
  #callbacks = [];
  #disposed = false;

  get disposed() {
    return this.#disposed;
  }

  add(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("Disposable callback must be a function");
    }
    if (this.#disposed) {
      void Promise.resolve().then(callback);
      return callback;
    }
    this.#callbacks.push(callback);
    return callback;
  }

  use(resource) {
    if (!resource || (typeof resource.dispose !== "function" && typeof resource.disposeAsync !== "function")) {
      throw new TypeError("Disposable resource must expose dispose() or disposeAsync()");
    }
    this.add(() => resource.disposeAsync?.() ?? resource.dispose());
    return resource;
  }

  async disposeAsync() {
    if (this.#disposed) return;
    this.#disposed = true;
    const failures = [];
    for (const callback of this.#callbacks.reverse()) {
      try {
        await callback();
      } catch (error) {
        failures.push(error);
      }
    }
    this.#callbacks.length = 0;
    if (failures.length > 0) {
      throw new AggregateError(failures, "One or more cleanup operations failed");
    }
  }

  dispose() {
    return this.disposeAsync();
  }
}
