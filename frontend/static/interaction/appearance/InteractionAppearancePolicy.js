import * as THREE from "three";

export const InteractionVisualState = Object.freeze({
  REST: "rest",
  FOCUS: "focus",
  HOVER: "hover",
  SELECTED: "selected",
  SCOPE_PREVIEW: "scope_preview",
});

export const InteractionAppearanceToken = Object.freeze({
  FOCUS_COLOR: "focusColor",
  HOVER_COLOR: "hoverColor",
  SELECTED_COLOR: "selectedColor",
  SCOPE_PREVIEW_COLOR: "scopePreviewColor",
  RING_COLOR: "ringColor",
  RING_ACTIVE_COLOR: "ringActiveColor",
  RING_PREVIEW_COLOR: "ringPreviewColor",
  CONNECTOR_COLOR: "connectorColor",
});

const COLOR_TOKENS = Object.freeze({
  [InteractionAppearanceToken.FOCUS_COLOR]: 0xdff8fb,
  [InteractionAppearanceToken.HOVER_COLOR]: 0xe8fcff,
  [InteractionAppearanceToken.SELECTED_COLOR]: 0x147ce5,
  [InteractionAppearanceToken.SCOPE_PREVIEW_COLOR]: 0x78bdf7,
  [InteractionAppearanceToken.RING_COLOR]: 0x728493,
  [InteractionAppearanceToken.RING_ACTIVE_COLOR]: 0x147ce5,
  [InteractionAppearanceToken.RING_PREVIEW_COLOR]: 0xbdefff,
  [InteractionAppearanceToken.CONNECTOR_COLOR]: 0x6f8292,
});

const STATE_STYLE = Object.freeze({
  [InteractionVisualState.FOCUS]: Object.freeze({
    fillOpacity: 0.18,
    outlineOpacity: 0.22,
    shellOffset: 0.018,
    instanceScale: 1.035,
  }),
  [InteractionVisualState.HOVER]: Object.freeze({
    fillOpacity: 0.36,
    outlineOpacity: 0.48,
    shellOffset: 0.028,
    instanceScale: 1.07,
  }),
  [InteractionVisualState.SELECTED]: Object.freeze({
    fillOpacity: 0.28,
    outlineOpacity: 0.78,
    shellOffset: 0.042,
    instanceScale: 1.11,
  }),
  [InteractionVisualState.SCOPE_PREVIEW]: Object.freeze({
    fillOpacity: 0.24,
    outlineOpacity: 0.56,
    shellOffset: 0.034,
    instanceScale: 1.06,
  }),
});

const MOTION = Object.freeze({
  focusEnterMs: 90,
  hoverEnterMs: 110,
  hoverExitMs: 140,
  selectionMs: 190,
  scopePreviewMs: 120,
  ringOpenMs: 210,
  ringCloseMs: 160,
});

function assertUnitInterval(value, label) {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${label} must be in [0, 1]`);
  }
}

for (const [state, style] of Object.entries(STATE_STYLE)) {
  assertUnitInterval(style.fillOpacity, `${state}.fillOpacity`);
  assertUnitInterval(style.outlineOpacity, `${state}.outlineOpacity`);
  if (!Number.isFinite(style.shellOffset) || style.shellOffset < 0 || style.shellOffset > 0.2) {
    throw new RangeError(`${state}.shellOffset must be finite and in [0, 0.2]`);
  }
  if (!Number.isFinite(style.instanceScale) || style.instanceScale < 1) {
    throw new RangeError(`${state}.instanceScale must be finite and >= 1`);
  }
}

/**
 * The one product-level appearance policy for molecular focus and scope feedback.
 * Representation adapters consume these values; Selection state never lives here.
 */
export class InteractionAppearancePolicy {
  color(token) {
    const value = COLOR_TOKENS[token];
    if (!Number.isInteger(value)) throw new RangeError(`Unknown interaction color token: ${token}`);
    return new THREE.Color(value);
  }

  styleFor(state, { highContrast = false } = {}) {
    const base = STATE_STYLE[state];
    if (!base) throw new RangeError(`Unsupported interaction visual state: ${state}`);
    if (!highContrast) return base;
    return Object.freeze({
      ...base,
      fillOpacity: Math.min(0.72, base.fillOpacity * 1.25),
      outlineOpacity: Math.min(1, base.outlineOpacity * 1.18),
      shellOffset: Math.max(base.shellOffset, 0.04),
      instanceScale: Math.max(base.instanceScale, 1.09),
    });
  }

  motion({ reducedMotion = false } = {}) {
    if (!reducedMotion) return MOTION;
    return Object.freeze(Object.fromEntries(Object.keys(MOTION).map((key) => [key, 0])));
  }

  scopeRing() {
    return Object.freeze({
      radius: 1.34,
      tubeRadius: 0.018,
      nodeWidth: 1.16,
      nodeHeight: 0.44,
      nodeOffsetRadius: 1.34,
      worldAngularScale: 0.052,
      anchorForwardOffset: 0.62,
      anchorRightOffset: 0.88,
      anchorUpOffset: 0.34,
      minWorldScale: 0.12,
      maxWorldScale: 1.15,
      nodeHoverScale: 1.08,
      selectedAnchorRadius: 0.075,
    });
  }

  diagnostics() {
    return Object.freeze({
      signature: "provr_molecular_focus_language_v1",
      states: Object.freeze(Object.keys(STATE_STYLE)),
      motion: MOTION,
      differentiatesWithoutColor: true,
    });
  }
}
