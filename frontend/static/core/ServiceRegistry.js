/** Explicit service ownership without a global mutable singleton. */
export class ServiceRegistry {
  #services = new Map();
  #sealed = false;

  /**
   * Register one owned service and return this registry for fluent composition.
   *
   * @param {string} name
   * @param {unknown} service
   * @returns {ServiceRegistry}
   */
  register(name, service) {
    if (this.#sealed) throw new Error("Service registry is sealed");
    if (typeof name !== "string" || name.trim() === "") {
      throw new TypeError("Service name must be a non-empty string");
    }
    if (this.#services.has(name)) throw new Error(`Service is already registered: ${name}`);
    if (service == null) throw new TypeError(`Service must not be null: ${name}`);
    this.#services.set(name, service);
    return this;
  }

  get(name) {
    if (!this.#services.has(name)) throw new Error(`Required service is not registered: ${name}`);
    return this.#services.get(name);
  }

  has(name) {
    return this.#services.has(name);
  }

  seal() {
    this.#sealed = true;
    return this;
  }

  entries() {
    return [...this.#services.entries()];
  }

  clear() {
    this.#services.clear();
    this.#sealed = false;
  }
}
