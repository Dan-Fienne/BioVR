export const ProductIntent = Object.freeze({
  DESIGN: "design",
  REFINEMENT: "refinement",
  DOCKING: "docking",
});

export const PRODUCT_INTENTS = Object.freeze(Object.values(ProductIntent));

export function normalizeProductIntent(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!PRODUCT_INTENTS.includes(normalized)) {
    throw new RangeError(`Unsupported ProVR product intent: ${value}`);
  }
  return normalized;
}
