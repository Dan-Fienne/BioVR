const ALLOWED_STATES = new Set([
  "created",
  "bootstrapping",
  "ready",
  "degraded",
  "failed",
  "disposing",
  "disposed",
]);

/** Owns user-visible platform state and accessible status announcements. */
export class StatusService {
  constructor({ textElement, badgeElement, stateElement }) {
    if (!(textElement instanceof HTMLElement) || !(badgeElement instanceof HTMLElement)) {
      throw new TypeError("StatusService requires valid status DOM elements");
    }
    if (!(stateElement instanceof HTMLElement)) {
      throw new TypeError("StatusService requires an application state element");
    }
    this.textElement = textElement;
    this.badgeElement = badgeElement;
    this.stateElement = stateElement;
  }

  set(state, message) {
    if (!ALLOWED_STATES.has(state)) {
      throw new RangeError(`Unsupported application state: ${state}`);
    }
    this.textElement.textContent = message;
    this.badgeElement.dataset.state = state;
    this.badgeElement.textContent = state.toUpperCase();
    this.stateElement.textContent = state[0].toUpperCase() + state.slice(1);
  }
}
