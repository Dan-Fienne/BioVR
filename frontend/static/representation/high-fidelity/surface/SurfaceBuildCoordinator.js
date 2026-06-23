import { SurfaceAlgorithm } from "./SurfaceAlgorithm.js";
import { SURFACE_BUILD_WORKER_SOURCE } from "./SurfaceBuildWorker.js";

let sequence = 0;

function createBlobWorker() {
  const blobUrl = URL.createObjectURL(new Blob([SURFACE_BUILD_WORKER_SOURCE], { type: "text/javascript" }));
  const worker = new Worker(blobUrl);
  const terminate = worker.terminate.bind(worker);
  worker.terminate = () => {
    URL.revokeObjectURL(blobUrl);
    terminate();
  };
  return worker;
}

/** Owns one cancellable molecular-surface worker with bounded execution. */
export class SurfaceBuildCoordinator {
  #worker = null;
  #pending = new Map();
  #disposed = false;
  #timeoutMs;

  constructor({ workerFactory = createBlobWorker, timeoutMs = 30000 } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) throw new RangeError("Surface build timeout must be at least 1000 ms");
    this.workerFactory = workerFactory;
    this.#timeoutMs = timeoutMs;
  }

  build({ coordinates, radii, gridSpacing, maxGridPoints, maxTriangles, probeRadius, signal, metadata }) {
    if (this.#disposed) return Promise.reject(new Error("SurfaceBuildCoordinator is disposed"));
    this.#ensureWorker();
    const id = `surface-build:${++sequence}`;
    return new Promise((resolve, reject) => {
      const settleAbort = () => {
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        clearTimeout(pending.timer);
        pending.signal?.removeEventListener("abort", pending.abort);
        reject(new DOMException("Surface build aborted", "AbortError"));
        this.#terminateWorker(new DOMException("Surface worker restarted after abort", "AbortError"));
      };
      if (signal?.aborted) {
        reject(new DOMException("Surface build aborted", "AbortError"));
        return;
      }
      signal?.addEventListener("abort", settleAbort, { once: true });
      const timer = setTimeout(() => {
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        pending.signal?.removeEventListener("abort", pending.abort);
        const error = new Error(`Surface build exceeded ${this.#timeoutMs} ms`);
        reject(error);
        this.#terminateWorker(error);
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, signal, abort: settleAbort, metadata, timer });
      try {
        const coordinateCopy = Float64Array.from(coordinates);
        const radiusCopy = Float32Array.from(radii);
        this.#worker.postMessage(
          { id, coordinates: coordinateCopy, radii: radiusCopy, gridSpacing, maxGridPoints, maxTriangles, probeRadius, bboxPadding: 0.15 },
          [coordinateCopy.buffer, radiusCopy.buffer],
        );
      } catch (error) {
        const pending = this.#pending.get(id);
        if (pending) {
          this.#pending.delete(id);
          clearTimeout(pending.timer);
          pending.signal?.removeEventListener("abort", pending.abort);
        }
        reject(error);
      }
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#terminateWorker(new DOMException("Surface coordinator disposed", "AbortError"));
  }

  #ensureWorker() {
    if (this.#worker) return;
    this.#worker = this.workerFactory();
    this.#worker.addEventListener("message", (event) => this.#handle(event.data));
    this.#worker.addEventListener("error", (event) => {
      this.#terminateWorker(event.error ?? new Error(event.message || "Surface worker failed"));
    });
    this.#worker.addEventListener("messageerror", () => {
      this.#terminateWorker(new Error("Surface worker returned an unreadable message"));
    });
  }

  #handle(payload) {
    if (!payload || typeof payload.id !== "string") {
      this.#terminateWorker(new Error("Surface worker returned a malformed response"));
      return;
    }
    const pending = this.#pending.get(payload.id);
    if (!pending) return;
    this.#pending.delete(payload.id);
    clearTimeout(pending.timer);
    pending.signal?.removeEventListener("abort", pending.abort);
    if (payload.error) pending.reject(new Error(payload.error));
    else pending.resolve(Object.freeze({
      ...payload,
      algorithm: payload.algorithm ?? SurfaceAlgorithm.LEGACY_PROVR_SPATIAL_DISTANCE_FIELD_MARCHING_TETRAHEDRA,
      metadata: Object.freeze({ ...pending.metadata, ...payload.metadata }),
    }));
  }

  #terminateWorker(error) {
    this.#worker?.terminate();
    this.#worker = null;
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.signal?.removeEventListener("abort", pending.abort);
      pending.reject(error);
    }
  }
}
