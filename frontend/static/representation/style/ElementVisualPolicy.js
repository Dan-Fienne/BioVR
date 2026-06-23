import * as THREE from "three";

const ELEMENT_COLORS = Object.freeze({
  H: 0xf1f1ee,
  C: 0x6f8da1,
  N: 0x5a83d6,
  O: 0xe46f69,
  F: 0x79b77d,
  P: 0xd98b50,
  S: 0xd7b848,
  CL: 0x71ad74,
  BR: 0x9d654f,
  I: 0x84639a,
  FE: 0xd47b38,
  MG: 0x70c68d,
  CA: 0x78c795,
  ZN: 0x9297ae,
  NA: 0x7380e0,
  K: 0xa06ad2,
  CU: 0xc98555,
  MN: 0x9d78b2,
  SE: 0xd98a3c,
});

const ELEMENT_RADII = Object.freeze({
  H: 0.21,
  C: 0.31,
  N: 0.30,
  O: 0.285,
  F: 0.285,
  P: 0.355,
  S: 0.355,
  CL: 0.375,
  BR: 0.405,
  I: 0.445,
  FE: 0.39,
  MG: 0.39,
  CA: 0.42,
  ZN: 0.39,
  NA: 0.42,
  K: 0.47,
  CU: 0.39,
  MN: 0.39,
});

function normalizedElement(element) {
  return String(element || "").trim().toUpperCase() || "X";
}

function resolvedColor(value, fallback) {
  if (value?.isColor) return value.clone();
  if (Number.isFinite(value)) return new THREE.Color(value);
  return new THREE.Color(fallback);
}

/**
 * Scientific element appearance for the shared ProVR Ball-and-Stick language.
 * Carbon carries object identity; hetero atoms keep familiar, softened element
 * colors.  Bond colors are deliberately quieter versions of their endpoint atoms.
 */
export class ElementVisualPolicy {
  colorFor(element) {
    return ELEMENT_COLORS[normalizedElement(element)] ?? 0xb8c2cc;
  }

  colorForAtom(element, { identityColor = null, componentColor = null } = {}) {
    const key = normalizedElement(element);
    if (key === "C") return resolvedColor(componentColor ?? identityColor, ELEMENT_COLORS.C);
    return new THREE.Color(this.colorFor(key));
  }

  colorForBondEndpoint(element, options = {}) {
    const color = this.colorForAtom(element, options);
    color.lerp(new THREE.Color(0x718291), 0.22);
    return color;
  }

  radiusFor(element, { ion = false, water = false } = {}) {
    const base = ELEMENT_RADII[normalizedElement(element)] ?? 0.32;
    if (ion) return Math.max(base * 1.48, 0.48);
    if (water) return Math.max(base * 0.80, 0.20);
    return base;
  }

  bondRadius() { return 0.075; }
  traceRadius() { return 0.10; }
}
