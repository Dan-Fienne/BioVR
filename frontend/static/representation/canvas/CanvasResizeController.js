/**
 * Coalesces ResizeObserver delivery into a single animation-frame resize.
 * The observer callback never mutates layout synchronously, preventing resize
 * feedback loops when surrounding application panels are added or removed.
 */
export class CanvasResizeController {
  #host;
  #window;
  #apply;
  #observerFactory;
  #observer = null;
  #rafId = null;
  #pending = null;
  #applied = Object.freeze({ width: 0, height: 0 });
  #disposed = false;

  constructor({ hostElement, windowObject, applySize, observerFactory = (callback) => new ResizeObserver(callback) }) {
    if (!(hostElement instanceof HTMLElement)) throw new TypeError("CanvasResizeController requires a host HTMLElement");
    if (typeof applySize !== "function") throw new TypeError("CanvasResizeController requires applySize");
    this.#host = hostElement;
    this.#window = windowObject;
    this.#apply = applySize;
    this.#observerFactory = observerFactory;
  }

  start() {
    if (this.#disposed) throw new Error("CanvasResizeController is disposed");
    if (this.#observer) return;
    this.#observer = this.#observerFactory((entries) => this.#onResize(entries));
    this.#observer.observe(this.#host);
    this.requestCurrentSize();
  }

  requestCurrentSize() {
    if (this.#disposed) return;
    const rectangle = this.#host.getBoundingClientRect();
    this.#queue(rectangle.width, rectangle.height);
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#observer?.disconnect();
    this.#observer = null;
    if (this.#rafId != null) this.#window.cancelAnimationFrame(this.#rafId);
    this.#rafId = null;
    this.#pending = null;
  }

  diagnostics() {
    return Object.freeze({
      pending: this.#pending ? Object.freeze({ ...this.#pending }) : null,
      applied: this.#applied,
      scheduled: this.#rafId != null,
      disposed: this.#disposed,
    });
  }

  #onResize(entries) {
    const entry = entries?.[entries.length - 1];
    if (!entry) return;
    const size = this.#entrySize(entry);
    this.#queue(size.width, size.height);
  }

  #entrySize(entry) {
    const box = entry.contentBoxSize;
    const first = Array.isArray(box) ? box[0] : box;
    if (first && Number.isFinite(first.inlineSize) && Number.isFinite(first.blockSize)) {
      return { width: first.inlineSize, height: first.blockSize };
    }
    if (entry.contentRect) {
      return { width: entry.contentRect.width, height: entry.contentRect.height };
    }
    const rectangle = this.#host.getBoundingClientRect();
    return { width: rectangle.width, height: rectangle.height };
  }

  #queue(width, height) {
    const next = {
      width: Math.max(1, Math.round(Number(width) || 1)),
      height: Math.max(1, Math.round(Number(height) || 1)),
    };
    this.#pending = next;
    if (this.#rafId != null) return;
    this.#rafId = this.#window.requestAnimationFrame(() => {
      this.#rafId = null;
      const requested = this.#pending;
      this.#pending = null;
      if (!requested || this.#disposed) return;
      if (requested.width === this.#applied.width && requested.height === this.#applied.height) return;
      this.#apply(requested.width, requested.height);
      this.#applied = Object.freeze({ ...requested });
    });
  }
}
