import { DisposableStack } from "../../core/DisposableStack.js";
import { StructureImporter } from "../../domain/molecular/index.js";
import { ProductIntent } from "../../app/ProductIntent.js";
import { RepresentationManager } from "../../representation/RepresentationManager.js";
import { MolecularCanvas } from "../../representation/canvas/MolecularCanvas.js";
import { CanvasPickController } from "../../representation/picking/CanvasPickController.js";
import { PickRegistry } from "../../representation/picking/PickRegistry.js";
import { FixtureCatalogService } from "./FixtureCatalogService.js";
import { MolecularImportCoordinator } from "./MolecularImportCoordinator.js";
import { MolecularInteractionRuntime } from "../molecular-interaction/MolecularInteractionRuntime.js";
import { StructureOpenService } from "./StructureOpenService.js";
import {
  StartupDocumentKind,
  createEmptyStartupDocument,
  isDeferredTextStartupDocument,
  normalizeStartupDocument,
} from "../../app/launch/ProVRLaunchIntent.js?v=0.15.8";

const DEFAULT_STARTUP_DOCUMENT = createEmptyStartupDocument();

function safeErrorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  return "Unknown molecular canvas error";
}

function isImmediateStartup(startup) {
  return !isDeferredTextStartupDocument(startup);
}

/**
 * Runtime composition owner for the shared Molecular Canvas. Authoritative project changes
 * are delegated to MolecularWorkspaceController and ProjectSession.
 */
export class MolecularCanvasFeature {
  #document;
  #window;
  #workspace;
  #intentController;
  #workspaceController;
  #representationState;
  #projectionGateway;
  #stageProjectionGateway;
  #molecularStageController;
  #spatialManipulation;
  #logger;
  #view;
  #canvas = null;
  #pickRegistry = null;
  #representationManager = null;
  #pickController = null;
  #focusOverlay = null;
  #scopeRingPresenter = null;
  #selectionManager;
  #interactionCoordinator;
  #selectionProjection = null;
  #interactionRuntime = null;
  #tooltipPresenter = null;
  #importCoordinator = null;
  #openService;
  #fixtureService;
  #importer;
  #disposables = new DisposableStack();
  #abortController = null;
  #started = false;
  #disposed = false;
  #documentsBeingRemoved = new Set();
  #startupDocument;
  #desktopControlsEnabled;

  constructor({
    documentObject = document,
    windowObject = window,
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
    logger,
    importer = new StructureImporter(),
    openService = new StructureOpenService(),
    fixtureService = new FixtureCatalogService(),
    view = null,
    startupDocument = DEFAULT_STARTUP_DOCUMENT,
  }) {
    if (!workspace) throw new TypeError("MolecularCanvasFeature requires MolecularWorkspace");
    if (!intentController) {
      throw new TypeError("MolecularCanvasFeature requires ProductIntentController");
    }
    if (!workspaceController) throw new TypeError("MolecularCanvasFeature requires MolecularWorkspaceController");
    if (!representationState) throw new TypeError("MolecularCanvasFeature requires RepresentationStateStore");
    if (!projectionGateway) throw new TypeError("MolecularCanvasFeature requires RepresentationProjectionGateway");
    if (!stageProjectionGateway || !molecularStageController) {
      throw new TypeError("MolecularCanvasFeature requires Molecular Stage state and projection");
    }
    if (!spatialManipulation) throw new TypeError("MolecularCanvasFeature requires SpatialManipulationManager");
    if (!selectionManager) throw new TypeError("MolecularCanvasFeature requires SelectionManager");
    if (!interactionCoordinator) throw new TypeError("MolecularCanvasFeature requires InteractionCoordinator");
    if (!logger) throw new TypeError("MolecularCanvasFeature requires DiagnosticsLogger");
    this.#document = documentObject;
    this.#window = windowObject;
    this.#workspace = workspace;
    this.#intentController = intentController;
    this.#workspaceController = workspaceController;
    this.#representationState = representationState;
    this.#projectionGateway = projectionGateway;
    this.#stageProjectionGateway = stageProjectionGateway;
    this.#molecularStageController = molecularStageController;
    this.#spatialManipulation = spatialManipulation;
    this.#selectionManager = selectionManager;
    this.#interactionCoordinator = interactionCoordinator;
    this.#logger = logger;
    this.#importer = importer;
    this.#openService = openService;
    this.#fixtureService = fixtureService;
    if (!view) throw new TypeError("MolecularCanvasFeature requires an injected DOM view");
    this.#view = view;
    this.#desktopControlsEnabled = this.#view.desktopControlsEnabled !== false;
    this.#startupDocument = normalizeStartupDocument(startupDocument);
  }

  get started() { return this.#started; }
  get canvas() { return this.#canvas; }
  get representationManager() { return this.#representationManager; }
  get pickRegistry() { return this.#pickRegistry; }
  get selectionManager() { return this.#selectionManager; }
  get interactionCoordinator() { return this.#interactionCoordinator; }
  get interactionRuntime() { return this.#interactionRuntime; }

  setDesktopPickingEnabled(enabled) {
    this.#assertStarted();
    if (enabled) this.#pickController?.start();
    else this.#pickController?.stop();
    this.#renderDiagnostics();
  }

  setMolecularPresentationVisible(visible) {
    this.#assertStarted();
    const next = Boolean(visible);
    this.#canvas.molecularStageLayer.visible = next;
    this.#interactionRuntime?.setSuppressed(!next);
    this.#canvas.scheduleRender();
    this.#renderDiagnostics();
  }

  setSpatialInteractionUiEnabled(enabled) {
    this.#assertStarted();
    const next = Boolean(enabled);
    this.#canvas.spatialUiLayer.visible = next;
    this.#interactionRuntime?.setSuppressed(!next);
    if (!next) {
      this.#selectionManager.clearHover({ source: "immersive-vr" });
      this.#interactionCoordinator.clearScopeHover({ source: "immersive-vr" });
    }
    this.#canvas.scheduleRender();
    this.#renderDiagnostics();
  }

  announce(message, state = "ready") {
    this.#assertStartedOrStarting();
    this.#view.setNotice(String(message), state);
  }

  async loadDeferredStartupDocument() {
    this.#assertStarted();
    if (!isDeferredTextStartupDocument(this.#startupDocument)) return null;
    return this.#loadStartupDocument();
  }

  async start() {
    this.#assertNotDisposed();
    if (this.#started) return;
    const elements = this.#view.resolve();
    this.#abortController = new AbortController();

    try {
      this.#canvas = new MolecularCanvas({
        hostElement: elements.canvasHost,
        windowObject: this.#window,
        onContextStateChange: (state) => this.#handleContextState(state),
      });
      this.#canvas.start();
      this.#stageProjectionGateway.bind(this.#canvas);
      this.#molecularStageController.synchronize();
      this.#pickRegistry = new PickRegistry();
      this.#representationManager = new RepresentationManager({
        workspace: this.#workspace,
        canvas: this.#canvas,
        pickRegistry: this.#pickRegistry,
      });
      this.#projectionGateway.bind(this.#representationManager);
      this.#importCoordinator = new MolecularImportCoordinator({
        workspaceController: this.#workspaceController,
        importer: this.#importer,
        onPhase: (message) => this.#view.setBusy(true, message),
      });
      this.#interactionRuntime = new MolecularInteractionRuntime({
        workspace: this.#workspace,
        canvas: this.#canvas,
        hostElement: elements.canvasHost,
        documentObject: this.#document,
        windowObject: this.#window,
        selectionManager: this.#selectionManager,
        interactionCoordinator: this.#interactionCoordinator,
        logger: this.#logger.child("molecular_interaction_runtime"),
      });
      this.#interactionRuntime.start();
      this.#selectionProjection = this.#interactionRuntime.selectionProjection;
      this.#scopeRingPresenter = this.#interactionRuntime.scopeRingPresenter;

      if (this.#desktopControlsEnabled) {
        this.#pickController = new CanvasPickController({
          canvasElement: this.#canvas.renderer.domElement,
          camera: this.#canvas.camera,
          pickRoot: this.#canvas.molecularStageLayer,
          pickRegistry: this.#pickRegistry,
          spatialUiPicker: this.#scopeRingPresenter,
          windowObject: this.#window,
          onHover: (hit) => this.#interactionCoordinator.handleHoverHit(hit),
          onActivate: (hit) => this.#interactionCoordinator.handleActivateHit(hit),
          onSpatialUiHover: (scope) => {
            if (scope) this.#interactionCoordinator.handleScopeHover(scope);
            else this.#interactionCoordinator.clearScopeHover();
          },
          onSpatialUiActivate: (scope) => this.#interactionCoordinator.handleScopeActivate(scope),
        });
        const unsubscribeSelection = this.#selectionManager.subscribe(() => {
          this.#view.setHoverTarget(
            this.#selectionManager.hoverTarget ?? this.#selectionManager.activeSelection,
          );
          this.#renderDiagnostics();
        });
        this.#disposables.add(unsubscribeSelection);
        const unsubscribeProject = this.#workspaceController.subscribe((event) => {
          this.#view.syncIntent(event.snapshot.productIntent);
          this.#renderWorkspaceUi();
          this.#interactionRuntime?.refresh();
        });
        this.#disposables.add(unsubscribeProject);
        this.#pickController.start();
        this.#bindUi();
        await this.#populateFixtures();
      }
      this.#started = true;
      if (isImmediateStartup(this.#startupDocument)) {
        await this.#loadStartupDocument();
        await this.#workspaceController.markSaved({ source: "bootstrap-project" });
      } else {
        this.#renderWorkspaceUi();
        this.#view.setNotice(
          `正在进入 VR，随后加载 ${this.#startupDocument.sourceName || "structure"}…`,
          "working",
        );
      }
      this.#logger.info(
        "molecular_canvas.ready",
        "Molecular Canvas feature is ready",
        this.diagnostics(),
      );
    } catch (error) {
      this.#view.showFallback(safeErrorMessage(error));
      this.#abortController?.abort();
      const cleanupFailures = [];
      try { await this.#disposables.disposeAsync(); } catch (cleanupError) { cleanupFailures.push(cleanupError); }
      try { await this.#disposeRuntime(); } catch (cleanupError) { cleanupFailures.push(cleanupError); }
      this.#disposed = true;
      this.#logger.error(
        "molecular_canvas.start_failed",
        "Molecular Canvas startup failed",
        { error, cleanupFailures: cleanupFailures.length },
      );
      if (cleanupFailures.length > 0) {
        throw new AggregateError([error, ...cleanupFailures], "Molecular Canvas startup and rollback failed");
      }
      throw error;
    }
  }

  async loadFixture(path, { setActive = true } = {}) {
    this.#assertStartedOrStarting();
    this.#view.setBusy(true, `正在加载 ${path}…`);
    try {
      const loaded = await this.#fixtureService.load(path, {
        signal: this.#abortController?.signal,
      });
      return await this.#importLoaded({ ...loaded, setActive });
    } finally {
      this.#view.setBusy(false);
    }
  }

  async openLocalFile(file) {
    this.#assertStartedOrStarting();
    this.#view.setBusy(true, `正在读取 ${file?.name ?? "structure"}…`);
    try {
      const loaded = await this.#openService.read(file, {
        signal: this.#abortController?.signal,
      });
      return await this.#importLoaded({ ...loaded, setActive: true });
    } finally {
      this.#view.setBusy(false);
    }
  }

  async openStructureText({ text, sourceName, setActive = true }) {
    this.#assertStartedOrStarting();
    if (typeof text !== "string" || typeof sourceName !== "string" || !sourceName.trim()) {
      throw new TypeError("Structure text and sourceName are required");
    }
    this.#view.setBusy(true, `正在加载 ${sourceName}…`);
    try {
      return await this.#importLoaded({ text, sourceName, byteLength: text.length, setActive });
    } finally {
      this.#view.setBusy(false);
    }
  }

  async removeDocument(documentId) {
    this.#assertStarted();
    const key = String(documentId);
    if (this.#documentsBeingRemoved.has(key)) return false;
    this.#documentsBeingRemoved.add(key);
    this.#view.setBusy(true, "正在安全移除结构…");
    try {
      const structureDocument = this.#workspace.requireDocument(key);
      const modelIds = new Set(structureDocument.modelIds);
      const instanceIds = this.#workspace.listInstances()
        .filter((instance) => modelIds.has(instance.modelId))
        .map((instance) => instance.instanceId);
      const removal = await this.#workspaceController.removeDocument(key, { source: "structure-remove" });
      const removed = removal.removed;
      this.#renderWorkspaceUi();
      this.#canvas.fitAll();
      this.#canvas.scheduleRender();
      this.#view.setNotice(
        this.#workspace.instanceCount > 0
          ? "结构已移除，其余分子状态保持不变。"
          : "工作区已清空，可继续加载新的结构。",
        "ready",
      );
      this.#logger.info("structure.document_removed", "Structure document removed", {
        documentId: key,
        instanceIds,
      });
      return removed;
    } finally {
      this.#documentsBeingRemoved.delete(key);
      this.#view.setBusy(false);
    }
  }

  diagnostics() {
    if (!this.#canvas || !this.#representationManager || !this.#pickRegistry) {
      return Object.freeze({ started: false });
    }
    return Object.freeze({
      started: this.#started,
      intent: this.#intentController.intent,
      workspace: Object.freeze({
        documents: this.#workspace.documentCount,
        models: this.#workspace.modelCount,
        instances: this.#workspace.instanceCount,
        activeInstanceId: this.#workspace.activeInstanceId,
        compositionRevision: this.#workspace.compositionRevision,
        focusRevision: this.#workspace.focusRevision,
      }),
      project: this.#workspaceController.projectSnapshot,
      representationState: this.#representationState.snapshot(),
      canvas: this.#canvas.diagnostics.snapshot(),
      representations: this.#representationManager.diagnostics(),
      picking: this.#pickRegistry.diagnostics(),
      input: this.#pickController?.diagnostics() ?? null,
      selection: this.#selectionManager.snapshot(),
      interaction: this.#interactionCoordinator.diagnostics(),
      interactionRuntime: this.#interactionRuntime?.diagnostics() ?? null,
      molecularStage: this.#molecularStageController.diagnostics(),
      spatialManipulation: this.#spatialManipulation.diagnostics(),
    });
  }

  async dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#abortController?.abort();
    const failures = [];
    try {
      await this.#disposables.disposeAsync();
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.#disposeRuntime();
    } catch (error) {
      failures.push(error);
    }
    this.#logger.info("molecular_canvas.disposed", "Molecular Canvas resources were released");
    if (failures.length) {
      throw new AggregateError(failures, "Molecular Canvas feature cleanup failed");
    }
  }

  async #loadStartupDocument() {
    const startup = this.#startupDocument;
    if (!startup || startup.kind === StartupDocumentKind.NONE || startup.kind === StartupDocumentKind.BLANK_DESIGN) {
      this.#renderWorkspaceUi();
      this.#view.setNotice(
        startup?.kind === StartupDocumentKind.BLANK_DESIGN
          ? "空白 Design VR 场景已就绪。当前未加载结构，用于验证头显沉浸式渲染链路。"
          : "空白 Design 工作空间已就绪。你可以从零开始设计，或在工作区中加载结构。",
        "ready",
      );
      return null;
    }
    if (startup.kind === StartupDocumentKind.DEFERRED_TEXT) {
      if (typeof startup.loadSource !== "function") {
        throw new TypeError("Deferred startup structure requires a source loader");
      }
      const sourceName = String(startup.sourceName || "structure");
      this.#view.setBusy(true, `正在读取 ${sourceName}…`);
      try {
        const loaded = await startup.loadSource();
        if (!loaded || loaded.kind !== "text") {
          throw new TypeError("Deferred startup loader must return a text startup document");
        }
        await this.openStructureText({
          text: loaded.text,
          sourceName: loaded.sourceName || sourceName,
          setActive: true,
        });
        await this.#workspaceController.markSaved({ source: "deferred-startup-structure" });
        this.#view.setNotice(`${loaded.sourceName || sourceName} 已在 VR 中准备就绪。`, "ready");
        return loaded;
      } finally {
        this.#view.setBusy(false);
      }
    }
    if (startup.kind === StartupDocumentKind.FIXTURE) {
      await this.loadFixture(startup.path || DEFAULT_FIXTURE, { setActive: true });
      this.#view.setNotice(
        "示例结构已加载。Design、Refinement 与 Docking 共享同一个分子世界。",
        "ready",
      );
      return;
    }
    if (startup.kind === StartupDocumentKind.TEXT) {
      await this.openStructureText({
        text: startup.text,
        sourceName: startup.sourceName,
        setActive: true,
      });
      this.#view.setNotice(`${startup.sourceName} 已准备就绪。`, "ready");
      return;
    }
    throw new RangeError(`Unknown startup document kind: ${startup.kind}`);
  }

  async #importLoaded(loaded) {
    try {
      const result = await this.#importCoordinator.importAndCommit(loaded);
      this.#renderWorkspaceUi();
      this.#canvas.fitAll();
      this.#selectionManager.reconcile({ source: "structure-import" });
      this.#interactionRuntime?.refresh();
      this.#canvas.scheduleRender();
      this.#view.setNotice(`${loaded.sourceName} 已加载。`, "ready");
      this.#logger.info("structure.document_imported", "Structure imported into Molecular Canvas", {
        documentId: result.commit.document.documentId,
        sourceName: loaded.sourceName,
        models: result.commit.models.length,
        instances: result.instances.length,
        statistics: result.importResult.statistics,
      });
      return result;
    } catch (error) {
      this.#renderWorkspaceUi();
      throw error;
    }
  }

  #bindUi() {
    const elements = this.#view.elements;
    const signal = this.#abortController.signal;
    for (const button of elements.intentButtons) {
      button.addEventListener("click", () => {
        void this.#changeIntent(button.dataset.intent).catch((error) => this.#handleUserError(error));
      }, { signal });
    }
    elements.openButton.addEventListener("click", () => elements.fileInput.click(), { signal });
    elements.fileInput.addEventListener("change", () => {
      const file = elements.fileInput.files?.[0];
      elements.fileInput.value = "";
      if (file) void this.openLocalFile(file).catch((error) => this.#handleUserError(error));
    }, { signal });
    elements.loadFixtureButton.addEventListener("click", () => {
      const path = elements.fixtureSelect.value;
      if (path) void this.loadFixture(path).catch((error) => this.#handleUserError(error));
    }, { signal });
    elements.fitButton.addEventListener("click", () => this.#canvas.fitAll(), { signal });
    elements.waterToggle.addEventListener("change", () => {
      const active = this.#workspace.getActiveInstance();
      if (!active) return;
      void this.#workspaceController.setRepresentationLayerVisibility(active.instanceId, "water", elements.waterToggle.checked, { source: "visual-controls" })
        .then(() => { this.#interactionRuntime?.refresh(); })
        .catch((error) => this.#handleUserError(error));
    }, { signal });
    for (const toggle of elements.layerToggles) {
      toggle.addEventListener("change", () => {
        const active = this.#workspace.getActiveInstance();
        if (!active) return;
        void this.#workspaceController
          .setRepresentationLayerVisibility(active.instanceId, toggle.dataset.layerToggle, toggle.checked, { source: "visual-controls" })
          .then(() => { this.#interactionRuntime?.refresh(); })
          .catch((error) => this.#handleUserError(error));
      }, { signal });
    }
    elements.qualitySelect.addEventListener("change", () => {
      const active = this.#workspace.getActiveInstance();
      if (!active) return;
      void this.#workspaceController.setRepresentationQuality(active.instanceId, elements.qualitySelect.value, { source: "visual-controls" })
        .then(() => { this.#interactionRuntime?.refresh(); })
        .catch((error) => this.#handleUserError(error));
    }, { signal });
    elements.structureList.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const action = target?.closest("[data-instance-action]");
      if (action) {
        void this.#handleInstanceAction(action).catch((error) => this.#handleUserError(error));
        return;
      }
      const row = target?.closest("[data-instance-id]");
      if (!row?.dataset.instanceId) return;
      void this.#workspaceController.setActiveInstance(row.dataset.instanceId, { source: "structure-list" })
        .catch((error) => this.#handleUserError(error));
    }, { signal });
    elements.diagnosticsToggle.addEventListener("click", () => {
      elements.diagnosticsPanel.toggleAttribute("hidden");
      this.#renderDiagnostics();
    }, { signal });

    elements.undoButton.addEventListener("click", () => {
      void this.#workspaceController.undo().catch((error) => this.#handleUserError(error));
    }, { signal });
    elements.redoButton.addEventListener("click", () => {
      void this.#workspaceController.redo().catch((error) => this.#handleUserError(error));
    }, { signal });
    this.#window.addEventListener("keydown", (event) => this.#handleHistoryShortcut(event), { signal });
    this.#view.syncIntent(this.#intentController.intent);
  }

  async #handleInstanceAction(action) {
    const instanceId = action.dataset.instanceId;
    const operation = action.dataset.instanceAction;
    if (!instanceId) return;
    if (operation === "toggle-visibility") {
      const instance = this.#workspace.requireInstance(instanceId);
      const visible = !instance.visible;
      await this.#workspaceController.setInstanceVisibility(instanceId, visible, { source: "structure-list" });
      if (!visible) this.#interactionCoordinator.clearHoverForInstances([instanceId]);
      this.#interactionRuntime?.refresh();
    } else if (operation === "remove-document") {
      const instance = this.#workspace.requireInstance(instanceId);
      const model = this.#workspace.requireModel(instance.modelId);
      await this.removeDocument(model.documentId);
      return;
    } else {
      throw new RangeError(`Unknown structure action: ${operation}`);
    }
    this.#renderWorkspaceUi();
  }

  async #changeIntent(intent) {
    if (!Object.values(ProductIntent).includes(intent)) {
      throw new RangeError(`Unknown product intent: ${intent}`);
    }
    await this.#workspaceController.setProductIntent(intent, { source: "primary-navigation" });
    this.#selectionManager.reconcile({ source: "intent-change" });
    this.#view.setNotice(
      `${intent[0].toUpperCase()}${intent.slice(1)} Lens 已启用；分子、位置与历史保持不变。`,
      "ready",
    );
  }

  #handleHistoryShortcut(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "z") return;
    const target = event.target;
    if (target instanceof HTMLInputElement && !["checkbox", "radio", "button"].includes(target.type)) return;
    if (target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
    event.preventDefault();
    const operation = event.shiftKey ? this.#workspaceController.redo() : this.#workspaceController.undo();
    void operation.catch((error) => this.#handleUserError(error));
  }

  async #populateFixtures() {
    const manifest = await this.#fixtureService.loadManifest({
      signal: this.#abortController.signal,
    });
    this.#view.populateFixtures(manifest, { defaultPath: DEFAULT_FIXTURE });
  }

  #renderWorkspaceUi() {
    if (!this.#representationManager) return;
    this.#view.renderWorkspace({
      workspace: this.#workspace,
      representationState: this.#representationState,
      representationManager: this.#representationManager,
      project: this.#workspaceController.projectSnapshot,
      diagnostics: this.diagnostics(),
    });
  }

  #renderDiagnostics() {
    if (!this.#canvas) return;
    this.#view.renderDiagnostics(this.diagnostics());
  }

  #handleContextState(state) {
    this.#view.setContextState(state);
    if (state === "lost") {
      this.#view.setNotice("图形上下文暂时中断，ProVR 正在保护当前分子状态。", "warning");
    }
    if (state === "restored") {
      this.#view.setNotice("图形上下文已恢复，分子状态保持不变。", "ready");
    }
    this.#renderDiagnostics();
  }

  #handleUserError(error) {
    this.#view.setNotice(safeErrorMessage(error), "error");
    this.#logger.error(
      "molecular_canvas.operation_failed",
      "Molecular Canvas operation failed",
      { error },
    );
  }

  async #disposeRuntime() {
    const failures = [];
    try { this.#pickController?.dispose(); } catch (error) { failures.push(error); }
    try { this.#interactionRuntime?.dispose(); } catch (error) { failures.push(error); }
    try { this.#projectionGateway.unbind(this.#representationManager); } catch (error) { failures.push(error); }
    try { this.#stageProjectionGateway.unbind(this.#canvas); } catch (error) { failures.push(error); }
    try { await this.#representationManager?.dispose(); } catch (error) { failures.push(error); }
    try { this.#pickRegistry?.dispose(); } catch (error) { failures.push(error); }
    try { this.#canvas?.dispose(); } catch (error) { failures.push(error); }
    this.#pickController = null;
    this.#selectionProjection = null;
    this.#interactionRuntime = null;
    this.#scopeRingPresenter = null;
    this.#tooltipPresenter = null;
    this.#focusOverlay = null;
    this.#importCoordinator = null;
    this.#representationManager = null;
    this.#pickRegistry = null;
    this.#canvas = null;
    this.#started = false;
    if (failures.length) throw new AggregateError(failures, "Molecular Canvas cleanup failed");
  }

  #assertStarted() {
    if (!this.#started || !this.#canvas || !this.#representationManager) {
      throw new Error("MolecularCanvasFeature is not started");
    }
  }

  #assertStartedOrStarting() {
    if (this.#disposed || !this.#canvas || !this.#representationManager || !this.#importCoordinator) {
      throw new Error("MolecularCanvasFeature is unavailable");
    }
  }

  #assertNotDisposed() {
    if (this.#disposed) throw new Error("MolecularCanvasFeature is disposed");
  }
}
