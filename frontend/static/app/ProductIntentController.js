import { ProductIntent, normalizeProductIntent } from "./ProductIntent.js";

/** Single owner of the active Design, Refinement, or Docking product lens. */
export class ProductIntentController {
  #intent;
  #revision = 0;
  #listeners = new Set();
  #disposed = false;

  constructor(initialIntent = ProductIntent.DESIGN) {
    this.#intent = normalizeProductIntent(initialIntent);
  }

  get intent() { this.#assertActive(); return this.#intent; }
  get revision() { this.#assertActive(); return this.#revision; }
  get disposed() { return this.#disposed; }

  setIntent(nextIntent, { source = "user" } = {}) {
    this.#assertActive();
    const normalized = normalizeProductIntent(nextIntent);
    if (normalized === this.#intent) {
      return Object.freeze({ changed: false, intent: this.#intent, revision: this.#revision, source });
    }
    const previousIntent = this.#intent;
    this.#intent = normalized;
    this.#revision += 1;
    const event = Object.freeze({
      type: "product.intent_changed",
      previousIntent,
      intent: normalized,
      revision: this.#revision,
      source: String(source || "unknown"),
      occurredAt: new Date().toISOString(),
    });
    for (const listener of [...this.#listeners]) listener(event);
    return Object.freeze({ changed: true, previousIntent, intent: normalized, revision: this.#revision, source });
  }

  subscribe(listener) {
    this.#assertActive();
    if (typeof listener !== "function") throw new TypeError("Product intent listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose() {
    if (this.#disposed) return;
    this.#listeners.clear();
    this.#disposed = true;
  }

  #assertActive() {
    if (this.#disposed) throw new Error("ProductIntentController is disposed");
  }
}
