import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";

const MIN_SCALE = 0.000001;
const MAX_SCALE = 10_000;

function normalizeScale(value) {
  const scale = Number(value);
  if (!Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) {
    throw new RangeError(`Molecular stage scale must be in [${MIN_SCALE}, ${MAX_SCALE}]`);
  }
  return scale;
}

/** View-only state for positioning and magnifying the whole molecular world. */
export class MolecularStageState {
  #pose = RigidTransform3D.identity();
  #scale = 1;
  #revision = 0;
  #listeners = new Set();
  #disposed = false;

  get revision() { this.#assertActive(); return this.#revision; }
  get scale() { this.#assertActive(); return this.#scale; }
  get pose() { this.#assertActive(); return this.#pose; }

  setTransform(
    { translation = this.#pose.translation, rotation = this.#pose.rotation, scale = this.#scale } = {},
    { source = "stage" } = {},
  ) {
    this.#assertActive();
    const nextPose = new RigidTransform3D({ translation, rotation });
    const nextScale = normalizeScale(scale);
    if (this.#pose.approximatelyEquals(nextPose) && this.#scale === nextScale) return this.snapshot();
    const before = this.snapshot();
    this.#pose = nextPose;
    this.#scale = nextScale;
    this.#revision += 1;
    const after = this.snapshot();
    this.#notify(Object.freeze({ type: "molecular_stage.changed", source, before, after }));
    return after;
  }

  reset(options = {}) {
    return this.setTransform({ translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 }, options);
  }

  observationToWorkspacePose(observationPose) {
    this.#assertActive();
    const relative = this.#pose.inverse().multiply(RigidTransform3D.from(observationPose));
    return new RigidTransform3D({
      translation: Array.from(relative.translation, (value) => value / this.#scale),
      rotation: relative.rotation,
    });
  }

  workspaceToObservationPose(workspacePose) {
    this.#assertActive();
    const normalized = RigidTransform3D.from(workspacePose);
    return this.#pose.multiply(new RigidTransform3D({
      translation: Array.from(normalized.translation, (value) => value * this.#scale),
      rotation: normalized.rotation,
    }));
  }

  subscribe(listener) {
    this.#assertActive();
    if (typeof listener !== "function") throw new TypeError("MolecularStageState listener must be a function");
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  snapshot() {
    this.#assertActive();
    return Object.freeze({
      revision: this.#revision,
      translation: Object.freeze(Array.from(this.#pose.translation)),
      rotation: Object.freeze(Array.from(this.#pose.rotation)),
      scale: this.#scale,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#listeners.clear();
    this.#disposed = true;
  }

  #notify(event) {
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch { /* view listeners cannot break stage ownership */ }
    }
  }

  #assertActive() { if (this.#disposed) throw new Error("MolecularStageState is disposed"); }
}
