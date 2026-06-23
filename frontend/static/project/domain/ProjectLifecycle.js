import { ProjectLifecycleError } from "./ProjectErrors.js";

export const ProjectLifecycleState = Object.freeze({
  CREATED: "created",
  STARTING: "starting",
  ACTIVE: "active",
  CLOSING: "closing",
  FAILED: "failed",
  DISPOSED: "disposed",
});

const TRANSITIONS = Object.freeze({
  [ProjectLifecycleState.CREATED]: new Set([ProjectLifecycleState.STARTING, ProjectLifecycleState.DISPOSED]),
  [ProjectLifecycleState.STARTING]: new Set([ProjectLifecycleState.ACTIVE, ProjectLifecycleState.FAILED, ProjectLifecycleState.CLOSING]),
  [ProjectLifecycleState.ACTIVE]: new Set([ProjectLifecycleState.CLOSING, ProjectLifecycleState.FAILED]),
  [ProjectLifecycleState.FAILED]: new Set([ProjectLifecycleState.CLOSING, ProjectLifecycleState.DISPOSED]),
  [ProjectLifecycleState.CLOSING]: new Set([ProjectLifecycleState.DISPOSED, ProjectLifecycleState.FAILED]),
  [ProjectLifecycleState.DISPOSED]: new Set(),
});

export class ProjectLifecycle {
  #state = ProjectLifecycleState.CREATED;
  #revision = 0;

  get state() { return this.#state; }
  get revision() { return this.#revision; }

  transition(nextState) {
    if (nextState === this.#state) return false;
    if (!TRANSITIONS[this.#state]?.has(nextState)) {
      throw new ProjectLifecycleError(this.#state, `transition to ${nextState}`);
    }
    this.#state = nextState;
    this.#revision += 1;
    return true;
  }

  assertActive(operation) {
    if (this.#state !== ProjectLifecycleState.ACTIVE) {
      throw new ProjectLifecycleError(this.#state, operation);
    }
  }

  snapshot() {
    return Object.freeze({ state: this.#state, revision: this.#revision });
  }
}
