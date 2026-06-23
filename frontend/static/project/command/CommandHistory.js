import { ProjectError, ProjectErrorCode } from "../domain/ProjectErrors.js";

export class CommandHistory {
  #entries = [];
  #cursor = 0;
  #baseStateId;
  #maxEntries;
  #maxBytes;
  #bytes = 0;

  constructor({ initialStateId, maxEntries = 100, maxBytes = 64_000_000 }) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 1000) {
      throw new RangeError("maxEntries must be in [1, 1000]");
    }
    if (!Number.isInteger(maxBytes) || maxBytes < 4096) throw new RangeError("maxBytes must be at least 4096");
    this.#baseStateId = String(initialStateId);
    this.#maxEntries = maxEntries;
    this.#maxBytes = maxBytes;
  }

  get canUndo() { return this.#cursor > 0; }
  get canRedo() { return this.#cursor < this.#entries.length; }
  get cursor() { return this.#cursor; }
  get length() { return this.#entries.length; }
  get bytes() { return this.#bytes; }

  assertCanAccept(estimatedBytes) {
    if (!Number.isFinite(estimatedBytes) || estimatedBytes < 0) {
      throw new TypeError("estimatedBytes must be a non-negative number");
    }
    if (estimatedBytes > this.#maxBytes) {
      throw new ProjectError(
        ProjectErrorCode.HISTORY_BUDGET_EXCEEDED,
        "Command history entry exceeds the configured memory budget",
        { estimatedBytes, maxBytes: this.#maxBytes },
      );
    }
  }

  push(entry) {
    this.assertCanAccept(entry.byteLength);
    if (this.canRedo) {
      const removed = this.#entries.splice(this.#cursor);
      this.#bytes -= removed.reduce((total, item) => total + item.byteLength, 0);
    }
    this.#entries.push(entry);
    this.#cursor = this.#entries.length;
    this.#bytes += entry.byteLength;
    this.#evictOldest();
    return entry;
  }

  peekUndo() { return this.canUndo ? this.#entries[this.#cursor - 1] : null; }
  peekRedo() { return this.canRedo ? this.#entries[this.#cursor] : null; }

  commitUndo() {
    if (!this.canUndo) throw new ProjectError(ProjectErrorCode.HISTORY_UNDO_EMPTY, "There is no command to undo");
    this.#cursor -= 1;
    return this.#entries[this.#cursor];
  }

  commitRedo() {
    if (!this.canRedo) throw new ProjectError(ProjectErrorCode.HISTORY_REDO_EMPTY, "There is no command to redo");
    const entry = this.#entries[this.#cursor];
    this.#cursor += 1;
    return entry;
  }

  reset(stateId) {
    this.#entries = [];
    this.#cursor = 0;
    this.#bytes = 0;
    this.#baseStateId = String(stateId);
  }

  snapshot() {
    return Object.freeze({
      baseStateId: this.#baseStateId,
      length: this.#entries.length,
      cursor: this.#cursor,
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      bytes: this.#bytes,
      maxEntries: this.#maxEntries,
      maxBytes: this.#maxBytes,
      undoCommandType: this.peekUndo()?.commandType ?? null,
      redoCommandType: this.peekRedo()?.commandType ?? null,
    });
  }

  #evictOldest() {
    while (this.#entries.length > this.#maxEntries || this.#bytes > this.#maxBytes) {
      const removed = this.#entries.shift();
      if (!removed) break;
      this.#bytes -= removed.byteLength;
      this.#baseStateId = removed.afterStateId;
      this.#cursor = Math.max(0, this.#cursor - 1);
    }
  }
}
