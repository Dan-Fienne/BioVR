/**
 * Minimal DOM projection used when Home launches the unified Molecular Workspace
 * directly into an already-requested immersive WebXR session.
 *
 * It deliberately exposes no desktop controls, menus, selection UI, or diagnostics.
 * The molecular domain, project state, representation system, and Molecular Canvas
 * remain the same production services used by the full workspace.
 */
export class ImmersiveLaunchMolecularCanvasDomView {
  #document;
  #elements = null;

  constructor({ documentObject = document } = {}) {
    this.#document = documentObject;
  }

  get desktopControlsEnabled() { return false; }

  get elements() {
    if (!this.#elements) throw new Error("ImmersiveLaunchMolecularCanvasDomView is not resolved");
    return this.#elements;
  }

  resolve() {
    if (this.#elements) return this.#elements;
    const requireElement = (selector) => {
      const element = this.#document.querySelector(selector);
      if (!(element instanceof HTMLElement)) {
        throw new Error(`Required direct-VR element is missing: ${selector}`);
      }
      return element;
    };
    this.#elements = Object.freeze({
      root: requireElement("[data-provr-root]"),
      canvasHost: requireElement("[data-molecular-canvas-host]"),
      canvasFallback: requireElement("[data-canvas-fallback]"),
      canvasNotice: requireElement("[data-canvas-notice]"),
    });
    return this.#elements;
  }

  setBusy(busy, message = "") {
    this.elements.root.dataset.canvasBusy = String(Boolean(busy));
    if (message) this.setNotice(message, "working");
  }

  setNotice(message, state = "ready") {
    const notice = this.elements.canvasNotice;
    notice.textContent = String(message ?? "");
    notice.dataset.state = String(state);
  }

  showFallback(message) {
    const fallback = this.elements.canvasFallback;
    fallback.hidden = false;
    fallback.textContent = `Molecular Canvas unavailable: ${message}`;
  }

  setContextState(state) {
    this.elements.root.dataset.canvasContext = String(state);
  }

  setHoverTarget() {}
  syncIntent() {}
  populateFixtures() {}
  renderWorkspace() {}
  renderDiagnostics() {}
}
