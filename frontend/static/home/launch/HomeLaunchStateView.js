const LAUNCH_BUTTON_SELECTOR = "[data-start-design], [data-open-in-vr], [data-open-snapshot]";
const LAUNCH_LABEL_SELECTOR = "[data-start-design-label], [data-open-in-vr-label], [data-open-snapshot-label]";

export class HomeLaunchStateView {
  #document;
  #runtime;
  #activeButton = null;

  constructor({ documentObject = document }) {
    const runtime = documentObject.querySelector("[data-home-vr-runtime]");
    if (!(runtime instanceof HTMLElement)) throw new Error("Home direct-VR runtime host is missing");
    this.#document = documentObject;
    this.#runtime = runtime;
  }

  get runtime() { return this.#runtime; }

  setStarting(button) {
    this.#activeButton = button instanceof HTMLElement ? button : null;
    this.#setState("starting");
  }

  setRuntimeActive() {
    this.#runtime.dataset.active = "true";
  }

  setPresenting() {
    this.#setState("presenting");
  }

  reset() {
    delete this.#runtime.dataset.active;
    delete this.#runtime.dataset.launchState;
    for (const candidate of this.#buttons()) {
      candidate.disabled = false;
      delete candidate.dataset.launchState;
      candidate.removeAttribute("aria-busy");
      const designLabel = candidate.querySelector("[data-start-design-label]");
      if (designLabel) designLabel.textContent = "Start a New Design";
      const openLabel = candidate.querySelector("[data-open-in-vr-label]");
      if (openLabel) openLabel.textContent = "Open in VR";
      const snapshotLabel = candidate.querySelector("[data-open-snapshot-label]");
      if (snapshotLabel) snapshotLabel.textContent = "Open Snapshot";
    }
    this.#activeButton = null;
  }

  #setState(state) {
    this.#runtime.dataset.launchState = state;
    for (const candidate of this.#buttons()) {
      candidate.disabled = true;
      candidate.dataset.launchState = candidate === this.#activeButton ? state : "blocked";
      if (candidate === this.#activeButton) {
        candidate.setAttribute("aria-busy", String(state === "starting"));
        const label = candidate.querySelector(LAUNCH_LABEL_SELECTOR);
        if (label) label.textContent = state === "starting" ? "Entering VR…" : "In VR";
      }
    }
  }

  #buttons() {
    return [...this.#document.querySelectorAll(LAUNCH_BUTTON_SELECTOR)]
      .filter((candidate) => candidate instanceof HTMLButtonElement);
  }
}
