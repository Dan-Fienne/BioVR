export class ImmersiveApplicationHost {
  #applicationFactory;
  #applicationModulePromise = null;
  #application = null;

  constructor({ applicationFactory = null } = {}) {
    if (applicationFactory != null && typeof applicationFactory !== "function") {
      throw new TypeError("applicationFactory must be a function");
    }
    this.#applicationFactory = applicationFactory;
  }

  get application() { return this.#application; }
  get active() { return this.#application != null; }

  preload() {
    if (this.#applicationFactory || this.#applicationModulePromise) return;
    this.#applicationModulePromise = import("../../app/ProVRApplication.js?v=0.15.8").catch((error) => {
      this.#applicationModulePromise = null;
      throw error;
    });
  }

  async create(options) {
    const application = this.#applicationFactory
      ? await this.#applicationFactory(options)
      : await this.#createFromModule(options);
    this.#application = application;
    return application;
  }

  async disposeCurrent({ logError = null } = {}) {
    const application = this.#application;
    this.#application = null;
    if (!application) return;
    try {
      await application.dispose();
    } catch (error) {
      if (typeof logError === "function") logError(error);
      else throw error;
    }
  }

  clearReference(application) {
    if (!application || this.#application === application) this.#application = null;
  }

  async #createFromModule(options) {
    this.preload();
    const module = await this.#applicationModulePromise;
    return new module.ProVRApplication(options);
  }
}
