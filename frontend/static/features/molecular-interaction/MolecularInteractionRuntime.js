import { InteractionAppearancePolicy } from "../../interaction/appearance/InteractionAppearancePolicy.js";
import { MolecularFocusOverlay } from "../../interaction/appearance/MolecularFocusOverlay.js";
import { SelectionProjection } from "../../interaction/selection/SelectionProjection.js";
import { ScopeRingPresenter } from "../../interaction/spatial-ui/ScopeRingPresenter.js";
import { SpatialAnchorResolver } from "../../interaction/spatial-ui/SpatialAnchorResolver.js";
import { SpatialTooltipPresenter } from "../../interaction/spatial-ui/SpatialTooltipPresenter.js";

/**
 * Shared molecular interaction projection runtime.
 *
 * This owns only rebuildable spatial UI presenters. SelectionManager remains the
 * sole owner of hover, committed selection, scope preview, and committed scope.
 * Desktop validation and immersive VR must both use this runtime instead of
 * creating separate tooltip/ring/highlight systems.
 */
export class MolecularInteractionRuntime {
  #workspace;
  #canvas;
  #hostElement;
  #document;
  #window;
  #selectionManager;
  #interactionCoordinator;
  #logger;
  #appearance;
  #focusOverlay;
  #anchorResolver;
  #tooltipPresenter;
  #scopeRingPresenter;
  #selectionProjection;
  #disposed = false;

  constructor({
    workspace,
    canvas,
    hostElement,
    documentObject = document,
    windowObject = window,
    selectionManager,
    interactionCoordinator,
    logger,
    appearance = new InteractionAppearancePolicy(),
  }) {
    if (!workspace) throw new TypeError("MolecularInteractionRuntime requires MolecularWorkspace");
    if (!canvas) throw new TypeError("MolecularInteractionRuntime requires MolecularCanvas");
    if (!(hostElement instanceof HTMLElement)) {
      throw new TypeError("MolecularInteractionRuntime requires canvas host HTMLElement");
    }
    if (!selectionManager) throw new TypeError("MolecularInteractionRuntime requires SelectionManager");
    if (!interactionCoordinator) throw new TypeError("MolecularInteractionRuntime requires InteractionCoordinator");
    if (!logger) throw new TypeError("MolecularInteractionRuntime requires DiagnosticsLogger");
    this.#workspace = workspace;
    this.#canvas = canvas;
    this.#hostElement = hostElement;
    this.#document = documentObject;
    this.#window = windowObject;
    this.#selectionManager = selectionManager;
    this.#interactionCoordinator = interactionCoordinator;
    this.#logger = logger;
    this.#appearance = appearance;
  }

  get scopeRingPresenter() { this.#assertStarted(); return this.#scopeRingPresenter; }
  get selectionProjection() { this.#assertStarted(); return this.#selectionProjection; }
  get anchorResolver() { this.#assertStarted(); return this.#anchorResolver; }

  start() {
    this.#assertActive();
    if (this.#selectionProjection) return;
    this.#focusOverlay = new MolecularFocusOverlay({
      workspace: this.#workspace,
      canvas: this.#canvas,
      policy: this.#appearance,
      windowObject: this.#window,
    });
    this.#canvas.molecularStageLayer.add(this.#focusOverlay.root);
    this.#anchorResolver = new SpatialAnchorResolver({ workspace: this.#workspace, canvas: this.#canvas });
    this.#tooltipPresenter = new SpatialTooltipPresenter({
      documentObject: this.#document,
      hostElement: this.#hostElement,
      canvas: this.#canvas,
    });
    this.#scopeRingPresenter = new ScopeRingPresenter({
      documentObject: this.#document,
      windowObject: this.#window,
      hostElement: this.#hostElement,
      canvas: this.#canvas,
      policy: this.#appearance,
      onPreview: (scope) => {
        if (scope) this.#interactionCoordinator.handleScopeHover(scope, { source: "scope-ring" });
        else this.#interactionCoordinator.clearScopeHover({ source: "scope-ring" });
      },
      onActivate: (scope) => this.#interactionCoordinator.handleScopeActivate(scope, { source: "scope-ring" }),
    });
    this.#selectionProjection = new SelectionProjection({
      selectionManager: this.#selectionManager,
      interactionCoordinator: this.#interactionCoordinator,
      anchorResolver: this.#anchorResolver,
      overlay: this.#focusOverlay,
      tooltip: this.#tooltipPresenter,
      scopeRing: this.#scopeRingPresenter,
      canvas: this.#canvas,
      logger: this.#logger.child("selection_projection"),
    });
  }

  setSuppressed(suppressed) {
    if (this.#disposed) return;
    this.#selectionProjection?.setSuppressed(Boolean(suppressed));
  }

  refresh() {
    if (this.#disposed) return;
    this.#selectionProjection?.refresh();
  }

  diagnostics() {
    if (!this.#selectionProjection) return Object.freeze({ started: false });
    return Object.freeze({
      started: true,
      overlay: this.#focusOverlay.diagnostics(),
      tooltip: this.#tooltipPresenter.diagnostics(),
      scopeRing: this.#scopeRingPresenter.diagnostics(),
      selectionProjection: this.#selectionProjection.diagnostics(),
    });
  }

  dispose() {
    if (this.#disposed) return;
    const failures = [];
    try { this.#selectionProjection?.dispose(); } catch (error) { failures.push(error); }
    try { this.#scopeRingPresenter?.dispose(); } catch (error) { failures.push(error); }
    try { this.#tooltipPresenter?.dispose(); } catch (error) { failures.push(error); }
    try { this.#focusOverlay?.dispose(); } catch (error) { failures.push(error); }
    this.#selectionProjection = null;
    this.#scopeRingPresenter = null;
    this.#tooltipPresenter = null;
    this.#focusOverlay = null;
    this.#anchorResolver = null;
    this.#disposed = true;
    if (failures.length) throw new AggregateError(failures, "Molecular interaction runtime cleanup failed");
  }

  #assertStarted() {
    this.#assertActive();
    if (!this.#selectionProjection || !this.#scopeRingPresenter || !this.#anchorResolver) {
      throw new Error("MolecularInteractionRuntime is not started");
    }
  }

  #assertActive() {
    if (this.#disposed) throw new Error("MolecularInteractionRuntime is disposed");
  }
}
