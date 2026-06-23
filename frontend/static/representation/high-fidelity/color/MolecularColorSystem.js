import * as THREE from "three";
import { ComponentType, PolymerType, SecondaryStructureType } from "../../../domain/molecular/MolecularConstants.js";

const STRUCTURE_PALETTE = Object.freeze([
  0x4a9bf6, // ProVR Azure
  0x62d8c3, // ProVR Mint
  0x55c7d5, // Aqua
  0x87a8f5, // Periwinkle
  0x75cfa3, // Soft green
]);

const SECONDARY_TONE = Object.freeze({
  [SecondaryStructureType.HELIX]: Object.freeze({ lightness: 0.00, saturation: 0.00 }),
  [SecondaryStructureType.SHEET]: Object.freeze({ lightness: -0.035, saturation: -0.015 }),
  [SecondaryStructureType.LOOP]: Object.freeze({ lightness: 0.055, saturation: -0.06 }),
  [SecondaryStructureType.UNKNOWN]: Object.freeze({ lightness: 0.025, saturation: -0.08 }),
});

const COMPONENT = Object.freeze({
  [ComponentType.LIGAND]: 0xf0a35d,
  [ComponentType.COFACTOR]: 0xa98ee8,
  [ComponentType.ION]: 0xe7bd54,
  [ComponentType.WATER]: 0x7bc9f2,
  [ComponentType.SACCHARIDE]: 0xf1b77a,
  [ComponentType.LIPID]: 0xe69cc4,
  [ComponentType.MODIFIED_AMINO_ACID]: 0x9bcf76,
  [ComponentType.MODIFIED_NUCLEOTIDE]: 0x75cfd1,
  [ComponentType.OTHER]: 0xaebbc8,
  [ComponentType.UNKNOWN]: 0xb4aec5,
});


const NUCLEIC_STRAND_PALETTE = Object.freeze({
  [PolymerType.DNA]: Object.freeze([0x4a9bf6, 0x62d8c3, 0x55c7d5, 0x87a8f5]),
  [PolymerType.RNA]: Object.freeze([0x62d8c3, 0x55c7d5, 0x75cfa3, 0x87a8f5]),
  [PolymerType.DNA_RNA_HYBRID]: Object.freeze([0x4a9bf6, 0x62d8c3, 0x87a8f5, 0x55c7d5]),
});

const POLYMER = Object.freeze({
  [PolymerType.PROTEIN]: STRUCTURE_PALETTE[0],
  [PolymerType.DNA]: 0x57b9dc,
  [PolymerType.RNA]: 0x72cfb0,
  [PolymerType.DNA_RNA_HYBRID]: 0x66c9c9,
  [PolymerType.CARBOHYDRATE]: 0xe9aa70,
  [PolymerType.OTHER]: 0x9c9be0,
  [PolymerType.NON_POLYMER]: 0xaebbc8,
  [PolymerType.UNKNOWN]: 0xa7b3bf,
});

export const MolecularVisualToken = Object.freeze({
  CARTOON_ROUGHNESS: "cartoonRoughness",
  NUCLEIC_BACKBONE_ROUGHNESS: "nucleicBackboneRoughness",
  NUCLEIC_BASE_ROUGHNESS: "nucleicBaseRoughness",
  ATOM_ROUGHNESS: "atomRoughness",
  HETEROGEN_ATOM_ROUGHNESS: "heterogenAtomRoughness",
  BOND_ROUGHNESS: "bondRoughness",
  SURFACE_ROUGHNESS: "surfaceRoughness",
  SURFACE_OPACITY: "surfaceOpacity",
  EXPOSURE: "exposure",
});

const UNIT_INTERVAL_TOKENS = Object.freeze(new Set([
  MolecularVisualToken.CARTOON_ROUGHNESS,
  MolecularVisualToken.NUCLEIC_BACKBONE_ROUGHNESS,
  MolecularVisualToken.NUCLEIC_BASE_ROUGHNESS,
  MolecularVisualToken.ATOM_ROUGHNESS,
  MolecularVisualToken.HETEROGEN_ATOM_ROUGHNESS,
  MolecularVisualToken.BOND_ROUGHNESS,
  MolecularVisualToken.SURFACE_ROUGHNESS,
  MolecularVisualToken.SURFACE_OPACITY,
]));


export const ImmersiveSceneStyle = Object.freeze({
  environmentUpper: 0xf8fafc,
  environmentMiddle: 0xf2f6fa,
  environmentLower: 0xeaf0f4,
  controllerRayIdle: 0xa9bcc7,
  controllerRayTarget: 0x4a9bf6,
  controllerReticle: 0x62d8c3,
  controllerGripIdle: 0xd8e5e9,
  controllerGripTarget: 0xe9f8f5,
});

export const DefaultSceneStyle = Object.freeze({
  background: 0xf2f6fa,
  hemisphereSky: 0xffffff,
  hemisphereGround: 0xdce9f1,
  key: 0xffffff,
  fill: 0xdaf7f0,
  rim: 0xd9eaff,
  exposure: 1.04,
  cartoonRoughness: 0.42,
  nucleicBackboneRoughness: 0.44,
  nucleicBaseRoughness: 0.50,
  atomRoughness: 0.32,
  heterogenAtomRoughness: 0.28,
  bondRoughness: 0.52,
  surfaceRoughness: 0.46,
  surfaceOpacity: 0.48,
});

function validateDefaultSceneStyle(style) {
  const missing = [];
  for (const token of Object.values(MolecularVisualToken)) {
    if (!(token in style)) missing.push(token);
  }
  if (missing.length > 0) {
    throw new RangeError(`DefaultSceneStyle is missing visual tokens: ${missing.join(", ")}`);
  }
  for (const [name, value] of Object.entries(style)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError(`DefaultSceneStyle token ${name} must be a finite number`);
    }
  }
  for (const token of UNIT_INTERVAL_TOKENS) {
    const value = style[token];
    if (value < 0 || value > 1) {
      throw new RangeError(`DefaultSceneStyle token ${token} must be within [0, 1]`);
    }
  }
  if (style[MolecularVisualToken.EXPOSURE] <= 0) {
    throw new RangeError("DefaultSceneStyle exposure must be greater than zero");
  }
}

validateDefaultSceneStyle(DefaultSceneStyle);

function stableHash(text) {
  let hash = 2166136261;
  for (const character of String(text || "")) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function color(value) { return new THREE.Color(value); }

function tone(baseColor, adjustment) {
  const value = baseColor.clone();
  const hsl = {};
  value.getHSL(hsl);
  value.setHSL(
    hsl.h,
    THREE.MathUtils.clamp(hsl.s + adjustment.saturation, 0, 1),
    THREE.MathUtils.clamp(hsl.l + adjustment.lightness, 0.18, 0.86),
  );
  return value;
}

/**
 * Authoritative default color and material identity system for One Molecular Canvas.
 * Scientific coloring modes may override these defaults through RepresentationSpec;
 * product intentions never mutate object identity colors.
 */
export class MolecularColorSystem {
  colorForStructure(instanceId) {
    return color(STRUCTURE_PALETTE[stableHash(instanceId) % STRUCTURE_PALETTE.length]);
  }

  colorForSecondary(type, _intent = null, instanceId = "") {
    const base = this.colorForStructure(instanceId);
    return tone(base, SECONDARY_TONE[type] ?? SECONDARY_TONE[SecondaryStructureType.UNKNOWN]);
  }

  colorForPolymer(polymerType, _intent = null, instanceId = "") {
    if (polymerType === PolymerType.PROTEIN) return this.colorForStructure(instanceId);
    return color(POLYMER[polymerType] ?? POLYMER[PolymerType.UNKNOWN]);
  }

  colorForComponent(componentType) {
    return color(COMPONENT[componentType] ?? COMPONENT[ComponentType.UNKNOWN]);
  }

  colorForNucleicStrand(polymerType, strandOrdinal = 0) {
    const palette = NUCLEIC_STRAND_PALETTE[polymerType]
      ?? NUCLEIC_STRAND_PALETTE[PolymerType.DNA_RNA_HYBRID];
    const index = Math.abs(Number.isInteger(strandOrdinal) ? strandOrdinal : 0) % palette.length;
    return color(palette[index]);
  }

  colorForChain(chainId, _intent = null, instanceId = "") {
    const base = this.colorForStructure(instanceId || chainId);
    const offset = ((stableHash(chainId) % 9) - 4) * 0.012;
    return tone(base, { lightness: offset, saturation: -Math.abs(offset) * 0.8 });
  }

  surfaceOpacity() { return this.materialToken(MolecularVisualToken.SURFACE_OPACITY); }
  materialToken(name) {
    if (!(name in DefaultSceneStyle)) throw new RangeError(`Unknown visual token: ${name}`);
    return DefaultSceneStyle[name];
  }
}
