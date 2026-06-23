import { InteractionDiagnosticCode, MolecularTargetKind } from "../InteractionConstants.js";

/**
 * Non-authoritative projection of focus, hover, committed selection, scope
 * preview, tooltip, and Scope Ring. It is fully rebuildable from stable state.
 */
export class SelectionProjection {
  #selectionManager;
  #interactionCoordinator;
  #anchorResolver;
  #overlay;
  #tooltip;
  #scopeRing;
  #canvas;
  #logger;
  #unsubscribeSelection;
  #unsubscribeInteraction;
  #disposed = false;
  #suppressed = false;
  #lastError = null;

  constructor({
    selectionManager,
    interactionCoordinator,
    anchorResolver,
    overlay,
    tooltip,
    scopeRing,
    canvas,
    logger,
  }) {
    if (!selectionManager) throw new TypeError("SelectionProjection requires SelectionManager");
    if (!interactionCoordinator) throw new TypeError("SelectionProjection requires InteractionCoordinator");
    if (!anchorResolver) throw new TypeError("SelectionProjection requires SpatialAnchorResolver");
    if (!overlay) throw new TypeError("SelectionProjection requires MolecularFocusOverlay");
    if (!tooltip) throw new TypeError("SelectionProjection requires SpatialTooltipPresenter");
    if (!scopeRing) throw new TypeError("SelectionProjection requires ScopeRingPresenter");
    if (!canvas) throw new TypeError("SelectionProjection requires MolecularCanvas");
    if (!logger) throw new TypeError("SelectionProjection requires DiagnosticsLogger");
    this.#selectionManager = selectionManager;
    this.#interactionCoordinator = interactionCoordinator;
    this.#anchorResolver = anchorResolver;
    this.#overlay = overlay;
    this.#tooltip = tooltip;
    this.#scopeRing = scopeRing;
    this.#canvas = canvas;
    this.#logger = logger;
    this.#unsubscribeSelection = selectionManager.subscribe(() => this.refresh());
    this.#unsubscribeInteraction = interactionCoordinator.subscribe(() => this.refresh());
    this.refresh();
  }

  setSuppressed(suppressed) {
    if (this.#disposed) return;
    const next = Boolean(suppressed);
    if (this.#suppressed === next) return;
    this.#suppressed = next;
    if (next) {
      this.#overlay.hide();
      this.#tooltip.hide();
      this.#scopeRing.hide({ immediate: true });
      this.#canvas.scheduleRender();
      return;
    }
    this.refresh();
  }

  refresh() {
    if (this.#disposed) return;
    if (this.#suppressed) {
      this.#overlay.hide();
      this.#tooltip.hide();
      this.#scopeRing.hide({ immediate: true });
      this.#canvas.scheduleRender();
      return;
    }
    try {
      const focus = this.#interactionCoordinator.focusTarget;
      const hover = this.#selectionManager.hoverTarget;
      const selected = this.#selectionManager.activeSelection;
      const focusAnchor = focus ? this.#anchorResolver.resolve(focus) : null;
      const hoverAnchor = hover ? this.#anchorResolver.resolve(hover) : null;
      const selectedAnchor = selected ? this.#anchorResolver.resolve(selected) : null;

      if (focus && focusAnchor && !hover?.sameIdentity(focus)) this.#overlay.setFocus(focus, focusAnchor);
      else this.#overlay.clearFocus({ immediate: Boolean(focus && !focusAnchor) });
      if (hover && hoverAnchor) this.#overlay.setHover(hover, hoverAnchor);
      else this.#overlay.clearHover({
        immediate: Boolean((hover && !hoverAnchor) || (selected && !selectedAnchor)),
      });
      if (selected && selectedAnchor) this.#overlay.setSelection(selected, selectedAnchor);
      else this.#overlay.clearSelection({ immediate: Boolean(selected && !selectedAnchor) });

      const previewScope = this.#selectionManager.scopePreview;
      const previewDescriptor = previewScope ? this.#selectionManager.scopeDescriptor(previewScope) : null;
      if (previewDescriptor && selectedAnchor) this.#overlay.setScopePreview(previewDescriptor, selectedAnchor);
      else this.#overlay.clearScopePreview({ immediate: Boolean(previewDescriptor && !selectedAnchor) });

      const tooltipTarget = hover ?? selected;
      const tooltipAnchor = hover ? hoverAnchor : selectedAnchor;
      if (tooltipTarget && tooltipAnchor) {
        this.#tooltip.setTarget(tooltipTarget, tooltipAnchor, {
          selected: Boolean(selected?.sameIdentity(tooltipTarget)),
          anchorProvider: (output) => this.#anchorResolver.resolveInto(tooltipTarget, output),
        });
      } else {
        this.#tooltip.hide();
      }

      if (selected?.kind === MolecularTargetKind.RESIDUE && selectedAnchor) {
        this.#scopeRing.setSelection({
          anchor: selectedAnchor,
          anchorProvider: (output) => this.#anchorResolver.resolveInto(selected, output),
          hierarchy: this.#selectionManager.hierarchyForSelection(),
          activeScope: this.#selectionManager.selectionScope,
          previewScope,
        });
      } else {
        this.#scopeRing.hide({ immediate: Boolean(selected) });
      }
      this.#lastError = null;
    } catch (error) {
      this.#overlay.hide();
      this.#tooltip.hide();
      this.#scopeRing.hide();
      this.#lastError = error instanceof Error ? error.message : String(error);
      this.#logger.warn(
        "interaction.visual_projection.failed",
        "Molecular focus and scope projection failed safely",
        { code: InteractionDiagnosticCode.VISUAL_PROJECTION_FAILED, error },
      );
    }
    this.#canvas.scheduleRender();
  }

  diagnostics() {
    return Object.freeze({
      overlay: this.#overlay.diagnostics(),
      tooltip: this.#tooltip.diagnostics(),
      scopeRing: this.#scopeRing.diagnostics(),
      suppressed: this.#suppressed,
      lastError: this.#lastError,
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#unsubscribeSelection?.();
    this.#unsubscribeInteraction?.();
    this.#unsubscribeSelection = null;
    this.#unsubscribeInteraction = null;
    this.#overlay.hide();
    this.#tooltip.hide();
    this.#scopeRing.hide();
    this.#disposed = true;
  }
}
