export const ApplicationState = Object.freeze({
  CREATED: "created",
  BOOTSTRAPPING: "bootstrapping",
  READY: "ready",
  DEGRADED: "degraded",
  FAILED: "failed",
  DISPOSING: "disposing",
  DISPOSED: "disposed",
});

const TRANSITIONS = Object.freeze({
  [ApplicationState.CREATED]: new Set([ApplicationState.BOOTSTRAPPING, ApplicationState.DISPOSING]),
  [ApplicationState.BOOTSTRAPPING]: new Set([
    ApplicationState.READY,
    ApplicationState.DEGRADED,
    ApplicationState.FAILED,
    ApplicationState.DISPOSING,
  ]),
  [ApplicationState.READY]: new Set([
    ApplicationState.DEGRADED,
    ApplicationState.FAILED,
    ApplicationState.DISPOSING,
  ]),
  [ApplicationState.DEGRADED]: new Set([
    ApplicationState.READY,
    ApplicationState.FAILED,
    ApplicationState.DISPOSING,
  ]),
  [ApplicationState.FAILED]: new Set([ApplicationState.DISPOSING]),
  [ApplicationState.DISPOSING]: new Set([ApplicationState.DISPOSED]),
  [ApplicationState.DISPOSED]: new Set(),
});

/** Owns legal application-state transitions and state observers. */
export class ApplicationStateMachine {
  #state = ApplicationState.CREATED;
  #listeners = new Set();

  get state() {
    return this.#state;
  }

  transition(nextState, details = {}) {
    if (nextState === this.#state) return;
    const allowed = TRANSITIONS[this.#state];
    if (!allowed?.has(nextState)) {
      throw new Error(`Illegal application state transition: ${this.#state} -> ${nextState}`);
    }
    const previousState = this.#state;
    this.#state = nextState;
    const event = Object.freeze({ previousState, state: nextState, details: Object.freeze({ ...details }) });
    for (const listener of [...this.#listeners]) listener(event);
  }

  subscribe(listener) {
    if (typeof listener !== "function") throw new TypeError("State listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  clear() {
    this.#listeners.clear();
  }
}
