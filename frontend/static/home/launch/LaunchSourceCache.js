function requireStructureId(structure) {
  const id = String(structure?.id ?? "");
  if (!id) throw new TypeError("A server structure is required for VR launch");
  return id;
}

export class LaunchSourceCache {
  #structuresApi;
  #preloadApplicationModule;
  #loads = new Map();

  constructor({ structuresApi, preloadApplicationModule = () => {} }) {
    if (!structuresApi || typeof structuresApi.readText !== "function") {
      throw new TypeError("LaunchSourceCache requires StructureApiClient");
    }
    if (typeof preloadApplicationModule !== "function") {
      throw new TypeError("preloadApplicationModule must be a function");
    }
    this.#structuresApi = structuresApi;
    this.#preloadApplicationModule = preloadApplicationModule;
  }

  prepareStructure(structure) {
    const id = requireStructureId(structure);
    this.#preloadApplicationModule();
    if (!this.#loads.has(id)) {
      const pending = this.#structuresApi.readText(id).catch((error) => {
        this.#loads.delete(id);
        throw error;
      });
      this.#loads.set(id, pending);
    }
    return this.#loads.get(id);
  }

  clear() {
    this.#loads.clear();
  }
}

export { requireStructureId };
