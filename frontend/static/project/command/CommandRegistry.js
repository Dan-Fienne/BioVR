import { ProjectError, ProjectErrorCode } from "../domain/ProjectErrors.js";

export class CommandRegistry {
  #handlers = new Map();
  #sealed = false;

  register(commandType, handler) {
    if (this.#sealed) throw new Error("CommandRegistry is sealed");
    const key = String(commandType);
    if (!key) throw new TypeError("commandType must be non-empty");
    const requiredMethods = [
      "expectedRevisions",
      "targets",
      "validate",
      "prepare",
      "describe",
      "apply",
      "rollback",
      "project",
      "discard",
    ];
    const missing = requiredMethods.filter((method) => typeof handler?.[method] !== "function");
    if (missing.length > 0) {
      throw new TypeError(`Command handler ${key} is missing contract methods: ${missing.join(", ")}`);
    }
    if (this.#handlers.has(key)) throw new Error(`Command handler already registered: ${key}`);
    this.#handlers.set(key, handler);
    return this;
  }

  seal() { this.#sealed = true; return this; }

  require(commandType) {
    const key = String(commandType);
    const handler = this.#handlers.get(key);
    if (!handler) {
      throw new ProjectError(
        ProjectErrorCode.COMMAND_UNKNOWN_TYPE,
        `Unknown project command type: ${key}`,
        { commandType: key },
      );
    }
    return handler;
  }

  listTypes() { return Object.freeze([...this.#handlers.keys()]); }
}
