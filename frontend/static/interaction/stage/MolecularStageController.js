import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";
import { frameMolecularStageForViewer } from "./MolecularStageFramingPolicy.js";
import { MolecularStageGestureSession } from "./MolecularStageGestureSession.js";

/** Application-facing controller for view-only Molecular Stage operations. */
export class MolecularStageController {
  #state;
  #projection;
  #unsubscribe;
  #gesture = new MolecularStageGestureSession();
  #lastViewerFrame = null;
  #disposed = false;

  constructor({ state, projection }) {
    if (!state || !projection) throw new TypeError("MolecularStageController requires state and projection");
    this.#state = state;
    this.#projection = projection;
    this.#unsubscribe = state.subscribe((event) => this.#projection.apply(event.after));
  }

  get snapshot() { return this.#state.snapshot(); }
  get manipulationActive() { return this.#gesture.active; }

  setTransform(transform, options = {}) {
    this.#assertActive();
    return this.#state.setTransform(transform, options);
  }

  reset(options = {}) {
    this.#assertActive();
    this.cancelViewManipulation();
    this.#lastViewerFrame = null;
    return this.#state.reset(options);
  }

  frameForViewer(bounds, viewerPose, options = {}) {
    this.#assertActive();
    this.cancelViewManipulation();
    const frame = frameMolecularStageForViewer({ bounds, viewerPose, ...options });
    this.#gesture.setScaleRange(frame.scaleRange);
    this.#lastViewerFrame = frame;
    const snapshot = this.#state.setTransform(frame.transform, {
      source: options.source ?? "immersive-vr-framing",
    });
    return Object.freeze({ snapshot, frame });
  }

  rebaseForViewer(previousViewerPose, currentViewerPose, { source = "immersive-vr-reentry" } = {}) {
    this.#assertActive();
    this.cancelViewManipulation();
    const previous = RigidTransform3D.from(previousViewerPose);
    const current = RigidTransform3D.from(currentViewerPose);
    const delta = current.multiply(previous.inverse());
    const stage = this.#state.snapshot();
    const rebased = delta.multiply(RigidTransform3D.from({
      translation: stage.translation,
      rotation: stage.rotation,
    }));
    return this.#state.setTransform({
      translation: rebased.translation,
      rotation: rebased.rotation,
      scale: stage.scale,
    }, { source });
  }

  beginViewManipulation(sourceId, inputPose, { source = "immersive-vr-grip" } = {}) {
    this.#assertActive();
    const result = this.#gesture.begin(sourceId, inputPose, this.#state.snapshot());
    return Object.freeze({ ...result, source });
  }

  updateViewManipulation(sourcePoses, { source = "immersive-vr-grip" } = {}) {
    this.#assertActive();
    const transform = this.#gesture.update(sourcePoses);
    if (!transform) return this.#state.snapshot();
    return this.#state.setTransform(transform, { source });
  }

  endViewManipulation(sourceId, { source = "immersive-vr-grip" } = {}) {
    this.#assertActive();
    const result = this.#gesture.end(sourceId, this.#state.snapshot());
    return Object.freeze({ ...result, source });
  }

  cancelViewManipulation() {
    this.#gesture.cancel();
  }

  observationToWorkspacePose(observationPose) {
    this.#assertActive();
    return this.#state.observationToWorkspacePose(observationPose);
  }

  workspaceToObservationPose(workspacePose) {
    this.#assertActive();
    return this.#state.workspaceToObservationPose(workspacePose);
  }

  synchronize() {
    this.#assertActive();
    const snapshot = this.#state.snapshot();
    this.#projection.apply(snapshot);
    return snapshot;
  }

  diagnostics() {
    this.#assertActive();
    return Object.freeze({
      ...this.#state.snapshot(),
      viewManipulation: this.#gesture.snapshot(),
      framedForViewer: this.#lastViewerFrame != null,
      scaleRange: this.#lastViewerFrame?.scaleRange ?? null,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.cancelViewManipulation();
    this.#unsubscribe?.();
    this.#state.dispose();
    this.#disposed = true;
  }

  #assertActive() {
    if (this.#disposed) throw new Error("MolecularStageController is disposed");
  }
}
