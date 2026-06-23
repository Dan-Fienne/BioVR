export const VrUiState = Object.freeze({
  ENTERING: "entering",
  PRESENTING: "presenting",
  ERROR: "error",
});

/** Hidden Home-document status projection for the one direct immersive launch path. */
export class ImmersiveLaunchVrDomView {
  #document;
  #elements = null;

  constructor({ documentObject = document } = {}) {
    this.#document = documentObject;
  }

  get elements() {
    if (!this.#elements) throw new Error("ImmersiveLaunchVrDomView is not resolved");
    return this.#elements;
  }

  resolve() {
    if (this.#elements) return this.#elements;
    const root = this.#document.querySelector("[data-provr-root]");
    const runtime = this.#document.querySelector("[data-runtime-capability]");
    if (!(root instanceof HTMLElement) || !(runtime instanceof HTMLElement)) {
      throw new Error("Direct immersive runtime status elements are missing");
    }
    this.#elements = Object.freeze({ root, runtime });
    return this.#elements;
  }

  render(state, { message = "" } = {}) {
    const normalized = Object.values(VrUiState).includes(state) ? state : VrUiState.ERROR;
    this.elements.root.dataset.vrState = normalized;
    this.elements.runtime.textContent = {
      [VrUiState.ENTERING]: "Starting immersive VR",
      [VrUiState.PRESENTING]: "Immersive VR active",
      [VrUiState.ERROR]: message || "Immersive VR error",
    }[normalized];
  }
}
