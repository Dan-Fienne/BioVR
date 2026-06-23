import { ApplicationLifecycle } from "../core/ApplicationLifecycle.js";
import { ApplicationState, ApplicationStateMachine } from "../core/ApplicationState.js";
import { DisposableStack } from "../core/DisposableStack.js";
import { ServiceRegistry } from "../core/ServiceRegistry.js";
import { MolecularWorkspace } from "../domain/molecular/MolecularWorkspace.js";
import { MolecularCoordinateTargetResolver } from "../domain/molecular/MolecularCoordinateTargetResolver.js";
import { MolecularCanvasFeature } from "../features/molecular-canvas/MolecularCanvasFeature.js?v=0.15.8";
import { ImmersiveLaunchMolecularCanvasDomView } from "../features/molecular-canvas/ImmersiveLaunchMolecularCanvasDomView.js";
import { ImmersiveVrFeature } from "../features/immersive-vr/ImmersiveVrFeature.js?v=0.15.8";
import { MolecularWorkspaceController } from "../features/molecular-canvas/MolecularWorkspaceController.js";
import { InteractionCoordinator } from "../interaction/InteractionCoordinator.js";
import { SelectionManager } from "../interaction/selection/SelectionManager.js";
import { MolecularTargetResolver } from "../interaction/targeting/MolecularTargetResolver.js";
import { ScopeHierarchyResolver } from "../interaction/targeting/ScopeHierarchyResolver.js";
import { DiagnosticsLogger } from "../services/DiagnosticsLogger.js";
import { DocumentVisibilityService } from "../services/DocumentVisibilityService.js";
import { GlobalErrorService } from "../services/GlobalErrorService.js";
import { StatusService } from "../services/StatusService.js";
import { ProductIntentController } from "./ProductIntentController.js";
import { ProjectSession } from "../project/application/ProjectSession.js";
import { RepresentationStateStore } from "../project/representation/RepresentationStateStore.js";
import { RepresentationProjectionGateway } from "../project/representation/RepresentationProjectionGateway.js";
import { SpatialManipulationManager } from "../interaction/manipulation/SpatialManipulationManager.js";
import { MolecularManipulationTargetFactory } from "../interaction/manipulation/MolecularManipulationTargetFactory.js";
import { MolecularStageState } from "../interaction/stage/MolecularStageState.js";
import { MolecularStageController } from "../interaction/stage/MolecularStageController.js";
import { MolecularStageProjectionGateway } from "../representation/canvas/MolecularStageProjectionGateway.js";
import { createImmersiveStartupPlan } from "./launch/ProVRLaunchIntent.js?v=0.15.8";

/** Production browser composition root for the ProVR platform. */
export class ProVRApplication {
  constructor({
    documentObject = document,
    windowObject = window,
    logger = new DiagnosticsLogger("provr.app"),
    startupDocument = Object.freeze({ kind: "none" }),
    initialImmersiveSessionPromise = null,
    onImmersiveSessionEnded = null,
  } = {}) {
    this.documentObject = documentObject;
    this.windowObject = windowObject;
    this.logger = logger;
    this.startupPlan = createImmersiveStartupPlan(startupDocument);
    this.startupDocument = this.startupPlan.startupDocument;
    if (onImmersiveSessionEnded != null && typeof onImmersiveSessionEnded !== "function") {
      throw new TypeError("onImmersiveSessionEnded must be a function");
    }
    if (!initialImmersiveSessionPromise || typeof initialImmersiveSessionPromise.then !== "function") {
      throw new TypeError("ProVRApplication requires the direct-launch XRSession promise");
    }
    this.initialImmersiveSessionPromise = initialImmersiveSessionPromise;
    this.onImmersiveSessionEnded = onImmersiveSessionEnded;
    this.state = new ApplicationStateMachine();
    this.services = new ServiceRegistry();
    this.lifecycle = new ApplicationLifecycle();
    this.disposables = new DisposableStack();
    this.startPromise = null;
    this.disposePromise = null;
    this.elements = null;
    this.status = null;
    this.#configureServices();
    this.#configureLifecycle();
  }

  get currentState() { return this.state.state; }

  async start() {
    if (this.startPromise) return this.startPromise;
    if (this.currentState !== ApplicationState.CREATED) {
      throw new Error(`Application cannot start from state ${this.currentState}`);
    }
    this.startPromise = this.#startInternal();
    return this.startPromise;
  }

  async dispose() {
    if (this.disposePromise) return this.disposePromise;
    this.disposePromise = this.#disposeInternal();
    return this.disposePromise;
  }

  async #startInternal() {
    this.state.transition(ApplicationState.BOOTSTRAPPING);
    this.logger.info("application.starting", "Frontend application startup started");
    try {
      await this.lifecycle.start(this.#context());
      this.state.transition(ApplicationState.READY, { reason: "unified molecular workspace ready" });
      this.status.set(ApplicationState.READY, "Immersive Molecular Workspace 已就绪。" );
      this.logger.info("application.ready", "Frontend application startup completed", {
        state: this.currentState,
        molecularCanvas: this.services.get("molecularCanvasFeature").diagnostics(),
        immersiveVr: this.services.get("immersiveVrFeature").diagnostics(),
      });
    } catch (error) {
      if (this.currentState === ApplicationState.BOOTSTRAPPING) {
        this.state.transition(ApplicationState.FAILED, { error });
      }
      this.status?.set(ApplicationState.FAILED, "应用初始化失败，请查看诊断日志。");
      this.logger.error("application.start_failed", "Frontend application startup failed", { error });
      throw error;
    }
  }

  async #disposeInternal() {
    if (this.currentState === ApplicationState.DISPOSED) return;
    if (this.currentState !== ApplicationState.DISPOSING) {
      this.state.transition(ApplicationState.DISPOSING);
      this.status?.set(ApplicationState.DISPOSING, "正在安全释放应用资源…");
    }
    const failures = [];
    try { await this.lifecycle.stop(this.#context()); } catch (error) { failures.push(error); }
    try { await this.disposables.disposeAsync(); } catch (error) { failures.push(error); }
    this.services.clear();
    this.state.transition(ApplicationState.DISPOSED, { cleanupFailures: failures.length });
    this.status?.set(ApplicationState.DISPOSED, "应用资源已释放。");
    this.state.clear();
    this.logger.info("application.disposed", "Frontend application resources were released", {
      cleanupFailures: failures.length,
    });
    if (failures.length > 0) {
      throw new AggregateError(failures, "Frontend application disposal completed with failures");
    }
  }

  #configureServices() {
    const workspace = new MolecularWorkspace();
    const intentController = new ProductIntentController();
    const representationState = new RepresentationStateStore();
    const projectionGateway = new RepresentationProjectionGateway();
    const stageProjectionGateway = new MolecularStageProjectionGateway();
    const molecularStageState = new MolecularStageState();
    const molecularStageController = new MolecularStageController({
      state: molecularStageState,
      projection: stageProjectionGateway,
    });
    const globalErrors = new GlobalErrorService({
      windowObject: this.windowObject,
      logger: this.logger.child("errors"),
      onFatalError: (error) => this.#handleFatalError(error),
    });
    const visibility = new DocumentVisibilityService({
      documentObject: this.documentObject,
      logger: this.logger.child("visibility"),
    });
    let molecularCanvasFeature = null;
    const scopeHierarchy = new ScopeHierarchyResolver({ workspace });
    const targetResolver = new MolecularTargetResolver({
      workspace,
      canvasProvider: () => molecularCanvasFeature?.canvas ?? null,
    });
    const selectionManager = new SelectionManager({ targetResolver, scopeResolver: scopeHierarchy });
    const projectSession = new ProjectSession({
      workspace,
      intentController,
      representationState,
      projection: projectionGateway,
    });
    const workspaceController = new MolecularWorkspaceController({
      projectSession,
      workspace,
      representationState,
      selectionManager,
    });
    const molecularCoordinateTargetResolver = new MolecularCoordinateTargetResolver({ workspace });
    const molecularManipulationTargetFactory = new MolecularManipulationTargetFactory();
    const spatialManipulation = new SpatialManipulationManager({
      workspace,
      projectSession,
      projection: projectionGateway,
      targetResolver: molecularCoordinateTargetResolver,
      logger: this.logger.child("spatial_manipulation"),
    });
    const interactionCoordinator = new InteractionCoordinator({
      targetResolver,
      selectionManager,
      activateInstance: (instanceId, options) => workspaceController.setActiveInstance(instanceId, options),
      logger: this.logger.child("interaction"),
      windowObject: this.windowObject,
    });
    workspaceController.bindInteractionCoordinator(interactionCoordinator);
    workspaceController.bindSpatialServices({ manipulation: spatialManipulation, stage: molecularStageController });
    const molecularCanvasView = new ImmersiveLaunchMolecularCanvasDomView({
      documentObject: this.documentObject,
    });
    molecularCanvasFeature = new MolecularCanvasFeature({
      documentObject: this.documentObject,
      windowObject: this.windowObject,
      workspace,
      intentController,
      workspaceController,
      representationState,
      projectionGateway,
      stageProjectionGateway,
      molecularStageController,
      spatialManipulation,
      selectionManager,
      interactionCoordinator,
      logger: this.logger.child("molecular_canvas"),
      startupDocument: this.startupDocument,
      view: molecularCanvasView,
    });
    const immersiveVrFeature = new ImmersiveVrFeature({
      documentObject: this.documentObject,
      workspace,
      workspaceController,
      stageController: molecularStageController,
      canvasFeature: molecularCanvasFeature,
      logger: this.logger.child("immersive_vr"),
      initialSessionPromise: this.initialImmersiveSessionPromise,
      onSessionEnded: this.onImmersiveSessionEnded,
      startupPlan: this.startupPlan,
    });

    this.services
      .register("logger", this.logger)
      .register("molecularWorkspace", workspace)
      .register("productIntent", intentController)
      .register("representationState", representationState)
      .register("representationProjection", projectionGateway)
      .register("projectSession", projectSession)
      .register("molecularStageState", molecularStageState)
      .register("molecularStageController", molecularStageController)
      .register("molecularStageProjection", stageProjectionGateway)
      .register("molecularCoordinateTargetResolver", molecularCoordinateTargetResolver)
      .register("molecularManipulationTargetFactory", molecularManipulationTargetFactory)
      .register("spatialManipulation", spatialManipulation)
      .register("molecularWorkspaceController", workspaceController)
      .register("scopeHierarchy", scopeHierarchy)
      .register("molecularTargetResolver", targetResolver)
      .register("selectionManager", selectionManager)
      .register("interactionCoordinator", interactionCoordinator)
      .register("molecularCanvasFeature", molecularCanvasFeature)
      .register("immersiveVrFeature", immersiveVrFeature)
      .register("globalErrors", globalErrors)
      .register("visibility", visibility)
      .seal();
  }

  #configureLifecycle() {
    this.lifecycle.register({
      name: "dom",
      start: async () => this.#initializeDom(),
      stop: async () => this.#releaseDom(),
    });
    this.lifecycle.register({
      name: "global_errors",
      dependencies: ["dom"],
      start: async () => this.services.get("globalErrors").start(),
      stop: async () => this.services.get("globalErrors").stop(),
    });
    this.lifecycle.register({
      name: "visibility",
      dependencies: ["dom"],
      start: async () => this.services.get("visibility").start(),
      stop: async () => this.services.get("visibility").stop(),
    });
    this.lifecycle.register({
      name: "molecular_workspace",
      dependencies: ["dom"],
      start: async () => undefined,
      stop: async () => this.services.get("molecularWorkspace").dispose(),
    });
    this.lifecycle.register({
      name: "product_intent",
      dependencies: ["dom"],
      start: async () => undefined,
      stop: async () => this.services.get("productIntent").dispose(),
    });
    this.lifecycle.register({
      name: "selection",
      dependencies: ["molecular_workspace"],
      start: async () => undefined,
      stop: async () => this.services.get("selectionManager").dispose(),
    });
    this.lifecycle.register({
      name: "project_session",
      dependencies: ["molecular_workspace", "product_intent", "selection"],
      start: async () => this.services.get("projectSession").start(),
      stop: async () => {
        await this.services.get("projectSession").dispose();
        this.services.get("representationState").dispose();
      },
    });
    this.lifecycle.register({
      name: "molecular_stage",
      dependencies: ["project_session"],
      start: async () => undefined,
      stop: async () => this.services.get("molecularStageController").dispose(),
    });
    this.lifecycle.register({
      name: "interaction",
      dependencies: ["project_session"],
      start: async () => undefined,
      stop: async () => this.services.get("interactionCoordinator").dispose(),
    });
    this.lifecycle.register({
      name: "molecular_canvas",
      dependencies: ["global_errors", "visibility", "project_session", "interaction", "molecular_stage"],
      start: async () => this.services.get("molecularCanvasFeature").start(),
      stop: async () => this.services.get("molecularCanvasFeature").dispose(),
    });
    this.lifecycle.register({
      name: "immersive_vr",
      dependencies: ["molecular_canvas"],
      start: async () => this.services.get("immersiveVrFeature").start(),
      stop: async () => this.services.get("immersiveVrFeature").dispose(),
    });
    this.lifecycle.register({
      name: "startup_document",
      dependencies: ["immersive_vr"],
      start: async () => this.services.get("molecularCanvasFeature").loadDeferredStartupDocument(),
      stop: async () => undefined,
    });
    this.lifecycle.register({
      name: "spatial_manipulation",
      dependencies: ["molecular_canvas"],
      start: async () => undefined,
      stop: async () => this.services.get("spatialManipulation").dispose(),
    });
    this.lifecycle.seal();
  }

  #initializeDom() {
    const root = this.documentObject.querySelector("[data-provr-root]");
    if (!(root instanceof HTMLElement)) throw new Error("ProVR application root was not found");
    this.elements = Object.freeze({
      root,
      statusText: this.#requireElement("[data-status-text]"),
      statusBadge: this.#requireElement("[data-status-badge]"),
      appState: this.#requireElement("[data-app-state]"),
    });
    this.status = new StatusService({
      textElement: this.elements.statusText,
      badgeElement: this.elements.statusBadge,
      stateElement: this.elements.appState,
    });
    this.status.set(ApplicationState.BOOTSTRAPPING, "正在初始化共享 Molecular Canvas…");
    const removeStateObserver = this.state.subscribe(({ state }) => {
      this.elements.root.dataset.applicationState = state;
    });
    this.disposables.add(removeStateObserver);
  }

  #releaseDom() { this.elements = null; }

  #handleFatalError(error) {
    if ([ApplicationState.DISPOSING, ApplicationState.DISPOSED, ApplicationState.FAILED].includes(this.currentState)) return;
    if ([ApplicationState.READY, ApplicationState.DEGRADED, ApplicationState.BOOTSTRAPPING].includes(this.currentState)) {
      this.state.transition(ApplicationState.FAILED, { error });
    }
    this.status?.set(ApplicationState.FAILED, "应用发生不可恢复错误，请重新加载页面。");
  }

  #context() { return Object.freeze({ application: this, services: this.services, logger: this.logger }); }

  #requireElement(selector) {
    const element = this.documentObject.querySelector(selector);
    if (!(element instanceof HTMLElement)) throw new Error(`Required element is missing: ${selector}`);
    return element;
  }
}
