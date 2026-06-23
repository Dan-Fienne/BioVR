import { ProductIntent, normalizeProductIntent } from "../../app/ProductIntent.js";

const PROFILES = Object.freeze({
  [ProductIntent.DESIGN]: Object.freeze({
    atomScale: 0.78,
    bondScale: 0.88,
    traceOpacity: 0.4,
    cartoonVisible: true,
    nucleicVisible: true,
    lineVisible: false,
    surfaceVisible: false,
    emphasizeComponents: true,
  }),
  [ProductIntent.REFINEMENT]: Object.freeze({
    atomScale: 1.0,
    bondScale: 1.08,
    traceOpacity: 0.28,
    cartoonVisible: true,
    nucleicVisible: true,
    lineVisible: true,
    surfaceVisible: false,
    emphasizeComponents: false,
  }),
  [ProductIntent.DOCKING]: Object.freeze({
    atomScale: 0.86,
    bondScale: 0.94,
    traceOpacity: 0.34,
    cartoonVisible: true,
    nucleicVisible: true,
    lineVisible: false,
    surfaceVisible: false,
    emphasizeComponents: true,
  }),
});

export class IntentVisualPolicy {
  profileFor(intent) { return PROFILES[normalizeProductIntent(intent)]; }
}
