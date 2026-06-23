import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";
import { resolveVisibleMolecularBounds } from "../../interaction/stage/MolecularWorkspaceBounds.js";
import { ImmersiveVrEnvironment } from "../../interaction/xr/ImmersiveVrEnvironment.js";
import { XrControllerInput } from "../../interaction/xr/XrControllerInput.js";
import { XrMolecularTargetRaycaster } from "../../interaction/xr/XrMolecularTargetRaycaster.js";
import { XrScopeInteractionController } from "../../interaction/xr/XrScopeInteractionController.js";
import { XrMolecularManipulationController } from "../../interaction/xr/XrMolecularManipulationController.js";
import { WholeStructureTargetMode, WholeStructureTargetResolver } from "../../interaction/targeting/WholeStructureTargetResolver.js";
import { ImmersiveLaunchVrDomView, VrUiState } from "./ImmersiveLaunchVrDomView.js";
import { ImmersiveEmptySceneMode, createImmersiveStartupPlan } from "../../app/launch/ProVRLaunchIntent.js?v=0.15.8";

function safeErrorMessage(error) {
  if (!(error instanceof Error)) return "The immersive VR session could not be started.";
  if (error.name === "NotAllowedError" || error.name === "SecurityError") {
    return "VR access was not allowed. Use a secure HTTPS origin and confirm the headset prompt.";
  }
  if (error.name === "NotSupportedError") {
    return "This browser or device does not provide an immersive VR session.";
  }
  if (error.name === "InvalidStateError") {
    return "Another immersive session is already active. End it before entering ProVR.";
  }
  return error.message || "The immersive VR session could not be started.";
}

function viewerPoseFromFrame(xrFrame, referenceSpace) {
  const viewer = xrFrame?.getViewerPose?.(referenceSpace);
  const transform = viewer?.transform;
  if (!transform) return null;
  const { position, orientation } = transform;
  const values = [
    position?.x, position?.y, position?.z,
    orientation?.x, orientation?.y, orientation?.z, orientation?.w,
  ];
  if (!values.every(Number.isFinite)) return null;
  return Object.freeze({
    translation: Object.freeze([position.x, position.y, position.z]),
    rotation: Object.freeze([orientation.x, orientation.y, orientation.z, orientation.w]),
  });
}

function boundsSignature(bounds) {
  if (!bounds) return "none";
  return [bounds.atomCount, bounds.visibleInstanceCount, ...bounds.min, ...bounds.max]
    .map((value) => Number(value).toPrecision(12))
    .join(":");
}

function stageTargetSphere(bounds, stage) {
  const stagePose = RigidTransform3D.from({
    translation: stage.translation,
    rotation: stage.rotation,
  });
  const scaledCenter = bounds.center.map((value) => value * stage.scale);
  const center = stagePose.applyToPoint(scaledCenter);
  return Object.freeze({
    center: Object.freeze([center.x, center.y, center.z]),
    radius: Math.max(bounds.radius * stage.scale, 0.045),
  });
}

/**
 * Product feature for entering immersive VR and manipulating the whole molecular stage.
 * It adapts WebXR input into MolecularStageController intents and never mutates molecular coordinates.
 */
export class ImmersiveVrFeature {
  #workspace;
  #workspaceController;
  #stageController;
  #canvasFeature;
  #logger;
  #view;
  #controllers = [];
  #environment = null;
  #targetResolver = null;
  #scopeInteractionController = null;
  #molecularManipulationController = null;
  #unsubscribeRender = null;
  #unsubscribeProject = null;
  #session = null;
  #referenceSpace = null;
  #referenceSpaceType = null;
  #busy = false;
  #error = null;
  #placed = false;
  #placementMode = "frame";
  #currentViewerPose = null;
  #bounds = null;
  #targetAcquisitions = new Map();
  #started = false;
  #disposed = false;
  #initialSessionPromise = null;
  #onSessionEnded = null;
  #emptySceneMode = null;

  constructor({
    documentObject = document,
    workspace,
    workspaceController,
    stageController,
    canvasFeature,
    logger,
    view = null,
    initialSessionPromise = null,
    onSessionEnded = null,
    startupPlan = null,
  }) {
    if (!workspace || !workspaceController || !stageController || !canvasFeature || !logger) {
      throw new TypeError("ImmersiveVrFeature requires workspace, controllers, canvas feature, and logger");
    }
    this.#workspace = workspace;
    this.#workspaceController = workspaceController;
    this.#stageController = stageController;
    this.#canvasFeature = canvasFeature;
    if (onSessionEnded != null && typeof onSessionEnded !== "function") {
      throw new TypeError("onSessionEnded must be a function");
    }
    this.#logger = logger;
    this.#view = view ?? new ImmersiveLaunchVrDomView({ documentObject });
    this.#initialSessionPromise = initialSessionPromise;
    this.#onSessionEnded = onSessionEnded;
    this.#emptySceneMode = createImmersiveStartupPlan(startupPlan?.startupDocument).emptySceneMode;
  }

  get presenting() { return this.#session != null; }

  async start() {
    this.#assertNotDisposed();
    if (this.#started) return;
    const canvas = this.#canvasFeature.canvas;
    if (!canvas?.renderer || !canvas.scene) throw new Error("Immersive VR requires an active MolecularCanvas");
    this.#view.resolve();
    this.#environment = new ImmersiveVrEnvironment({ scene: canvas.scene });
    this.#targetResolver = new WholeStructureTargetResolver({
      targetRoot: canvas.molecularStageLayer,
    });
    const targetRaycaster = new XrMolecularTargetRaycaster({
      pickRoot: canvas.molecularStageLayer,
      pickRegistry: this.#canvasFeature.pickRegistry,
    });
    this.#scopeInteractionController = new XrScopeInteractionController({
      targetRaycaster,
      scopeRingPresenter: this.#canvasFeature.interactionRuntime.scopeRingPresenter,
      interactionCoordinator: this.#canvasFeature.interactionCoordinator,
      selectionManager: this.#canvasFeature.selectionManager,
      logger: this.#logger.child("xr_scope_interaction"),
    });
    this.#molecularManipulationController = new XrMolecularManipulationController({
      workspace: this.#workspace,
      workspaceController: this.#workspaceController,
      selectionManager: this.#canvasFeature.selectionManager,
      logger: this.#logger.child("xr_molecular_manipulation"),
      announce: (message, state = "ready") => this.#canvasFeature.announce(message, state),
    });
    this.#controllers = [0, 1].map((index) => new XrControllerInput({
      renderer: canvas.renderer,
      scene: canvas.scene,
      index,
      onGrabStart: (controller) => this.#handleGrabStart(controller),
      onGrabEnd: (controller) => this.#handleGrabEnd(controller),
      onPrimarySelect: (controller) => this.#handlePrimarySelect(controller),
      onDisconnect: (controller, sourceId) => this.#handleControllerDisconnect(controller, sourceId),
    }));
    this.#unsubscribeRender = canvas.subscribeRender(({ xrFrame, immersive }) => {
      if (immersive && xrFrame) this.#handleImmersiveFrame(xrFrame);
    });
    this.#unsubscribeProject = this.#workspaceController.subscribe(() => {
      this.#handleWorkspaceProjectionChanged();
    });
    this.#started = true;
    const initialSessionPromise = this.#initialSessionPromise;
    this.#initialSessionPromise = null;
    try {
      if (!initialSessionPromise) {
        throw new Error("ImmersiveVrFeature requires the Home launch XRSession promise");
      }
      this.#syncView(VrUiState.ENTERING);
      await this.#enterWithSessionPromise(initialSessionPromise);
      this.#logger.info("immersive_vr.ready", "Immersive VR feature is ready", this.diagnostics());
    } catch (error) {
      this.#releaseRuntimeAdapters();
      throw error;
    }
  }

  async #enterWithSessionPromise(sessionPromise) {
    this.#assertStarted();
    if (this.#session || this.#busy) return;
    if (!sessionPromise || typeof sessionPromise.then !== "function") {
      throw new TypeError("An immersive XRSession promise is required");
    }

    this.#busy = true;
    this.#error = null;
    this.#syncView(VrUiState.ENTERING);

    let session = null;
    try {
      session = await sessionPromise;
      if (!this.#hasVisibleStructure() && !this.#emptySceneMode) {
        throw new Error("Load a molecular structure before entering VR");
      }
      session.addEventListener("end", this.#handleSessionEnd, { once: true });
      const reference = await this.#resolveReferenceSpace(session);
      this.#session = session;
      this.#referenceSpace = reference.space;
      this.#referenceSpaceType = reference.type;
      this.#placed = false;
      this.#currentViewerPose = null;
      this.#placementMode = this.#emptySceneMode && !this.#hasVisibleStructure() ? this.#emptySceneMode : "frame";
      this.#canvasFeature.setDesktopPickingEnabled(false);
      this.#canvasFeature.setSpatialInteractionUiEnabled(true);
      this.#environment.setVisible(true);
      await this.#canvasFeature.canvas.beginImmersiveSession(session, {
        referenceSpaceType: reference.type,
      });
      this.#referenceSpace = this.#canvasFeature.canvas.renderer.xr.getReferenceSpace?.()
        ?? this.#referenceSpace;
      this.#busy = false;
      this.#syncView(VrUiState.PRESENTING);
      this.#canvasFeature.announce(
        this.#emptySceneMode && !this.#hasVisibleStructure()
          ? this.#emptySceneNotice()
          : "VR 已启动。将控制器指向蛋白质并按住 Grip；双手 Grip 可调整观察尺度。",
        this.#emptySceneMode === ImmersiveEmptySceneMode.STRUCTURE_LOADING ? "working" : "ready",
      );
      this.#logger.info("immersive_vr.session_started", "Immersive VR session started", {
        referenceSpaceType: reference.type,
        placementMode: this.#placementMode,
      });
    } catch (error) {
      if (session) {
        session.removeEventListener("end", this.#handleSessionEnd);
        try { await session.end(); } catch { /* startup rollback continues locally */ }
      }
      await this.#finishSession(session, { startupError: error });
      throw error;
    }
  }


  #emptySceneNotice() {
    if (this.#emptySceneMode === ImmersiveEmptySceneMode.STRUCTURE_LOADING) {
      return "VR 已启动。正在准备结构，完成后蛋白质会自动出现在前方。";
    }
    return "空白 Design VR 场景已启动。当前未加载结构，用于验证 Pico 沉浸式渲染链路。";
  }

  diagnostics() {
    return Object.freeze({
      started: this.#started,
      presenting: this.presenting,
      busy: this.#busy,
      referenceSpaceType: this.#referenceSpaceType,
      placed: this.#placed,
      placementMode: this.#placementMode,
      visibleStructure: this.#hasVisibleStructure(),
      emptySceneMode: this.#emptySceneMode,
      connectedControllers: this.#controllers.filter((controller) => controller.connected).length,
      grabbedControllers: this.#controllers.filter((controller) => controller.grabbed).length,
      stage: this.#stageController.diagnostics(),
      scopeInteraction: this.#scopeInteractionController?.diagnostics() ?? null,
      molecularManipulation: this.#molecularManipulationController?.diagnostics() ?? null,
      selection: this.#canvasFeature.selectionManager.snapshot(),
      error: this.#error,
    });
  }

  async dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    const session = this.#session;
    if (session) {
      session.removeEventListener("end", this.#handleSessionEnd);
      try { await session.end(); } catch { /* local cleanup remains authoritative */ }
      await this.#finishSession(session);
    }
    this.#releaseRuntimeAdapters();
  }

  #releaseRuntimeAdapters() {
    this.#unsubscribeProject?.();
    this.#unsubscribeRender?.();
    this.#unsubscribeProject = null;
    this.#unsubscribeRender = null;
    for (const controller of this.#controllers) controller.dispose();
    this.#controllers = [];
    this.#environment?.dispose();
    this.#environment = null;
    this.#targetResolver = null;
    this.#scopeInteractionController = null;
    this.#molecularManipulationController?.cancel(null, { reason: "runtime_released" });
    this.#molecularManipulationController = null;
    this.#targetAcquisitions.clear();
    this.#bounds = null;
    this.#started = false;
  }

  async #resolveReferenceSpace(session) {
    try {
      return Object.freeze({
        type: "local-floor",
        space: await session.requestReferenceSpace("local-floor"),
      });
    } catch {
      return Object.freeze({
        type: "local",
        space: await session.requestReferenceSpace("local"),
      });
    }
  }

  #handleImmersiveFrame(xrFrame) {
    if (!this.#session || !this.#referenceSpace) return;
    const viewerPose = viewerPoseFromFrame(xrFrame, this.#referenceSpace);
    if (!viewerPose) return;
    this.#currentViewerPose = viewerPose;
    let bounds = this.#bounds ?? resolveVisibleMolecularBounds(this.#workspace);
    this.#bounds = bounds;
    if (!bounds) {
      if (!this.#emptySceneMode) return;
      this.#placed = true;
      this.#placementMode = this.#emptySceneMode;
      for (const controller of this.#controllers) {
        controller.setTargetFeedback(null);
        if (controller.grabbed) {
          this.#stageController.endViewManipulation(controller.id, { source: "empty-scene-no-target" });
          this.#molecularManipulationController?.clearForController(controller.id, { reason: "empty-scene-no-target" });
          controller.setGrabbed(false);
        }
      }
      this.#targetAcquisitions.clear();
      this.#scopeInteractionController?.cancel({ source: "empty-scene-no-target" });
      return;
    }

    if (!this.#placed || this.#placementMode !== "frame") {
      this.#stageController.frameForViewer(bounds, viewerPose);
      this.#placed = true;
      this.#placementMode = "frame";
    }

    bounds = this.#requireBounds();
    const sphere = stageTargetSphere(bounds, this.#stageController.snapshot);
    let resetRequested = false;
    for (const controller of this.#controllers) {
      if (!controller.connected) continue;
      const previous = this.#targetAcquisitions.get(controller.id) ?? null;
      const molecularDragActive = this.#molecularManipulationController?.hasActive(controller.id) ?? false;
      const scopeUpdate = molecularDragActive ? null : (this.#scopeInteractionController?.updateController(controller) ?? null);
      const target = controller.grabbed
        ? Object.freeze({ targeted: true, mode: WholeStructureTargetMode.GRABBED, rayDistance: null, hitPoint: null })
        : this.#targetResolver.resolve({
          gripPose: controller.gripPose(),
          rayPose: controller.targetRayPose(),
          sphere,
        });
      this.#targetAcquisitions.set(controller.id, target);
      const displayedFeedback = scopeUpdate?.feedback ?? target;
      controller.setTargetFeedback(displayedFeedback);
      if (displayedFeedback?.targeted && !previous?.targeted) controller.pulse(0.1, 22);
      if (controller.pollResetIntent()) resetRequested = true;
      if (controller.pollCancelIntent()) {
        const cancelledManipulation = this.#molecularManipulationController?.cancel(controller, { reason: "immersive-vr-cancel-button" }) ?? false;
        this.#scopeInteractionController?.cancel({ source: "immersive-vr-cancel-button" });
        controller.setGrabbed(false);
        controller.pulse(cancelledManipulation ? 0.18 : 0.12, cancelledManipulation ? 34 : 24);
      }
    }

    if (resetRequested) {
      this.#resetForViewer(viewerPose, bounds);
      return;
    }

    const poses = [];
    let stageGrabbedCount = 0;
    for (const controller of this.#controllers) {
      if (!controller.grabbed) continue;
      if (this.#molecularManipulationController?.hasActive(controller.id)) {
        this.#molecularManipulationController.update(controller);
        continue;
      }
      stageGrabbedCount += 1;
      const inputPose = controller.gripPose();
      if (inputPose) poses.push([controller.id, inputPose]);
    }
    if (poses.length > 0 && poses.length === stageGrabbedCount) {
      this.#stageController.updateViewManipulation(poses);
    }
  }

  #handleWorkspaceProjectionChanged() {
    const previousSignature = boundsSignature(this.#bounds);
    const nextBounds = resolveVisibleMolecularBounds(this.#workspace);
    const changed = previousSignature !== boundsSignature(nextBounds);
    this.#bounds = nextBounds;
    if (this.#session && changed) {
      this.#molecularManipulationController?.cancel(null, { reason: "workspace-projection-changed" });
      this.#stageController.cancelViewManipulation();
      for (const controller of this.#controllers) {
        controller.setGrabbed(false);
        controller.setTargetFeedback(null);
      }
      this.#targetAcquisitions.clear();
      if (!nextBounds) {
        if (this.#emptySceneMode) {
          this.#placementMode = this.#emptySceneMode;
          this.#placed = true;
          this.#molecularManipulationController?.cancel(null, { reason: "workspace-empty" });
          this.#scopeInteractionController?.cancel({ source: "workspace-empty" });
        } else {
          void this.#session.end().catch((error) => {
            this.#logger.warn(
              "immersive_vr.empty_workspace_end_failed",
              "The immersive session could not be ended after the workspace became empty",
              { error },
            );
          });
        }
      } else {
        this.#placementMode = "frame";
        this.#placed = false;
      }
    }
    this.#syncView();
  }

  #handlePrimarySelect(controller) {
    if (!this.#session || !this.#placed || !this.#hasVisibleStructure()) {
      controller?.pulse?.(0.045, 18);
      return;
    }
    this.#scopeInteractionController?.activate(controller);
  }

  #handleGrabStart(controller) {
    if (!this.#session || !this.#placed || controller.grabbed) return;
    if (!this.#hasVisibleStructure()) {
      if (this.#emptySceneMode) controller.pulse(0.04, 18);
      return;
    }
    const molecularStart = this.#molecularManipulationController?.begin(controller) ?? Object.freeze({ outcome: "view" });
    if (molecularStart.outcome === "started") {
      controller.setGrabbed(true);
      controller.pulse(0.3, 46);
      return;
    }
    if (molecularStart.outcome === "unsupported") {
      controller.pulse(0.075, 28);
      return;
    }
    const bounds = this.#requireBounds();
    const sphere = stageTargetSphere(bounds, this.#stageController.snapshot);
    const target = this.#targetResolver.resolve({
      gripPose: controller.gripPose(),
      rayPose: controller.targetRayPose(),
      sphere,
    });
    this.#targetAcquisitions.set(controller.id, target);
    controller.setTargetFeedback(target);
    if (!target.targeted) {
      controller.pulse(0.08, 24);
      return;
    }
    const inputPose = controller.gripPose();
    if (!inputPose) return;
    this.#stageController.beginViewManipulation(controller.id, inputPose);
    controller.setGrabbed(true);
    controller.pulse(0.28, 42);
  }

  #handleGrabEnd(controller) {
    if (!controller.grabbed) return;
    if (this.#molecularManipulationController?.hasActive(controller.id)) {
      void this.#molecularManipulationController.release(controller).then((committed) => {
        controller.pulse(committed ? 0.2 : 0.08, committed ? 38 : 24);
      });
      controller.setGrabbed(false);
      return;
    }
    this.#stageController.endViewManipulation(controller.id);
    controller.setGrabbed(false);
    controller.pulse(0.16, 28);
  }

  #handleControllerDisconnect(controller, sourceId) {
    if (this.#stageController.manipulationActive) {
      this.#stageController.endViewManipulation(sourceId, { source: "immersive-vr-controller-disconnected" });
    }
    this.#molecularManipulationController?.clearForController(sourceId, { reason: "immersive-vr-controller-disconnected" });
    this.#targetAcquisitions.delete(sourceId);
    this.#scopeInteractionController?.clearController(sourceId);
    controller.setTargetFeedback(null);
    controller.setGrabbed(false);
  }

  #resetForViewer(viewerPose, bounds) {
    this.#molecularManipulationController?.cancel(null, { reason: "immersive-vr-recenter" });
    this.#stageController.cancelViewManipulation();
    for (const controller of this.#controllers) {
      controller.setGrabbed(false);
      controller.setTargetFeedback(null);
      if (controller.connected) controller.pulse(0.24, 52);
    }
    this.#targetAcquisitions.clear();
    this.#stageController.frameForViewer(bounds, viewerPose, { source: "immersive-vr-recenter" });
    this.#canvasFeature.announce("蛋白质已恢复到舒适观察位置。", "ready");
  }

  #handleSessionEnd = (event) => {
    void this.#finishSession(event.target);
  };

  async #finishSession(session, { startupError = null } = {}) {
    if (session && this.#session && session !== this.#session) return;
    const activeSession = this.#session;
    if (!activeSession && !startupError) return;
    this.#molecularManipulationController?.cancel(null, { reason: "immersive-vr-session-ended" });
    this.#stageController.cancelViewManipulation();
    for (const controller of this.#controllers) {
      controller.setGrabbed(false);
      controller.setTargetFeedback(null);
    }
    this.#targetAcquisitions.clear();
    this.#scopeInteractionController?.cancel({ source: "immersive-vr-session-ended" });
    this.#environment?.setVisible(false);
    this.#canvasFeature.canvas?.endImmersivePresentation(activeSession ?? session);
    this.#session = null;
    this.#referenceSpace = null;
    this.#referenceSpaceType = null;
    this.#placed = false;
    this.#currentViewerPose = null;
    this.#busy = false;
    this.#error = startupError ? safeErrorMessage(startupError) : null;
    this.#syncView(startupError ? VrUiState.ERROR : null);
    this.#logger.info("immersive_vr.session_ended", "Immersive VR session ended", {
      startupFailed: Boolean(startupError),
      stagePreserved: false,
    });
    if (!startupError && !this.#disposed && this.#onSessionEnded) {
      queueMicrotask(() => {
        try {
          this.#onSessionEnded();
        } catch (error) {
          this.#logger.error(
            "immersive_vr.session_end_callback_failed",
            "The immersive session end callback failed",
            { error },
          );
        }
      });
    }
  }

  #requireBounds() {
    this.#bounds ??= resolveVisibleMolecularBounds(this.#workspace);
    if (!this.#bounds) throw new Error("No visible molecular structure is available for VR");
    return this.#bounds;
  }

  #hasVisibleStructure() {
    return this.#workspace.listInstances().some((instance) => instance.visible);
  }

  #syncView(forcedState = null) {
    if (!this.#started || this.#disposed) return;
    let state = forcedState;
    if (!state) {
      if (this.#session) state = VrUiState.PRESENTING;
      else if (this.#error) state = VrUiState.ERROR;
      else state = VrUiState.ENTERING;
    }
    this.#view.render(state, { message: this.#error, error: this.#error });
  }

  #assertStarted() {
    if (!this.#started || this.#disposed) throw new Error("ImmersiveVrFeature is not started");
  }

  #assertNotDisposed() {
    if (this.#disposed) throw new Error("ImmersiveVrFeature is disposed");
  }
}
