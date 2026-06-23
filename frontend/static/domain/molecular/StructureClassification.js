import { ComponentType, PolymerType } from "./MolecularConstants.js";

const STANDARD_AMINO_ACIDS = new Set([
  "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
  "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
  "ASX", "GLX", "SEC", "PYL",
]);

const MODIFIED_AMINO_ACIDS = new Set([
  "MSE", "SEP", "TPO", "PTR", "HYP", "CSO", "CSD", "KCX", "MLY", "FME",
  "PCA", "CME", "CSE", "LLP", "ALY", "M3L", "OCS", "SMC", "MEN", "NEP",
]);

const DNA_NUCLEOTIDES = new Set([
  "DA", "DC", "DG", "DT", "DI", "DU", "ADE", "CYT", "GUA", "THY",
]);

const RNA_NUCLEOTIDES = new Set(["A", "C", "G", "U", "I", "URA"]);

const MODIFIED_NUCLEOTIDES = new Set([
  "PSU", "5MC", "OMC", "1MA", "2MG", "M2G", "7MG", "H2U", "5MU", "YG",
  "MIA", "RIA", "T6A", "6MZ", "4SU", "2MA", "OMG", "YYG", "DOC", "DYG",
]);

const WATERS = new Set(["HOH", "WAT", "H2O", "DOD", "OH2"]);
const COFACTORS = new Set([
  "ATP", "ADP", "AMP", "GTP", "GDP", "GMP", "NAD", "NADH", "NAP", "FAD",
  "FMN", "SAM", "SAH", "COA", "HEM", "HEC", "PLP", "TPP", "THF", "MTH",
]);
const IONS = new Set([
  "LI", "NA", "K", "RB", "CS", "MG", "CA", "SR", "BA", "MN", "FE", "FE2",
  "FE3", "CO", "NI", "CU", "CU1", "CU2", "ZN", "CD", "HG", "AL", "GA", "PB",
  "CL", "BR", "IOD", "F",
]);
const SACCHARIDES = new Set([
  "NAG", "NDG", "BMA", "MAN", "GLC", "GAL", "FUC", "SIA", "NEU", "BGC",
  "XYS", "XYP", "A2G", "AFL", "RAM", "RIB", "ARA", "FRU",
]);
const LIPIDS = new Set(["CLR", "CHL", "OLA", "PLM", "STE", "LDA", "DOP", "POPC", "PE", "PG"]);

function freezeClassification(componentType, polymerType, confidence, reason) {
  return Object.freeze({
    componentType,
    polymerType,
    confidence,
    reason,
    isProtein: polymerType === PolymerType.PROTEIN,
    isNucleic: [PolymerType.DNA, PolymerType.RNA, PolymerType.DNA_RNA_HYBRID].includes(polymerType),
    isHeterogen: polymerType === PolymerType.NON_POLYMER,
    isWater: componentType === ComponentType.WATER,
  });
}

/**
 * Classify molecular meaning only.
 *
 * This domain contract deliberately contains no renderer names or concrete visual choices.
 * Representation policy is owned by the presentation layer and may evolve independently.
 */
export function classifyComponent({ residueName, sourceRecordType, recordType = "", entityPolymerType = "" }) {
  const name = String(residueName ?? "").trim().toUpperCase();
  const entityType = String(entityPolymerType ?? "").trim().toLowerCase();

  if (STANDARD_AMINO_ACIDS.has(name)) {
    return freezeClassification(ComponentType.STANDARD_AMINO_ACID, PolymerType.PROTEIN, "authoritative", "standard-amino-acid");
  }
  if (MODIFIED_AMINO_ACIDS.has(name)) {
    return freezeClassification(ComponentType.MODIFIED_AMINO_ACID, PolymerType.PROTEIN, "curated", "modified-amino-acid");
  }
  if (entityType.includes("hybrid")) {
    return freezeClassification(ComponentType.MODIFIED_NUCLEOTIDE, PolymerType.DNA_RNA_HYBRID, "source-metadata", "hybrid-nucleic-polymer");
  }
  if (DNA_NUCLEOTIDES.has(name) || entityType.includes("polydeoxyribonucleotide")) {
    return freezeClassification(
      ComponentType.DNA_NUCLEOTIDE,
      PolymerType.DNA,
      DNA_NUCLEOTIDES.has(name) ? "curated" : "source-metadata",
      "dna-nucleotide",
    );
  }
  if (RNA_NUCLEOTIDES.has(name) || entityType.includes("polyribonucleotide")) {
    return freezeClassification(
      ComponentType.RNA_NUCLEOTIDE,
      PolymerType.RNA,
      RNA_NUCLEOTIDES.has(name) ? "curated" : "source-metadata",
      "rna-nucleotide",
    );
  }
  if (MODIFIED_NUCLEOTIDES.has(name)) {
    return freezeClassification(
      ComponentType.MODIFIED_NUCLEOTIDE,
      entityType.includes("deoxy") ? PolymerType.DNA : PolymerType.RNA,
      "curated",
      "modified-nucleotide",
    );
  }
  if (WATERS.has(name)) {
    return freezeClassification(ComponentType.WATER, PolymerType.NON_POLYMER, "curated", "water");
  }
  if (IONS.has(name)) {
    return freezeClassification(ComponentType.ION, PolymerType.NON_POLYMER, "curated", "ion");
  }
  if (COFACTORS.has(name)) {
    return freezeClassification(ComponentType.COFACTOR, PolymerType.NON_POLYMER, "curated", "cofactor");
  }
  if (SACCHARIDES.has(name)) {
    return freezeClassification(
      ComponentType.SACCHARIDE,
      entityType.includes("saccharide") ? PolymerType.CARBOHYDRATE : PolymerType.NON_POLYMER,
      "curated",
      "saccharide",
    );
  }
  if (LIPIDS.has(name)) {
    return freezeClassification(ComponentType.LIPID, PolymerType.NON_POLYMER, "curated", "lipid");
  }
  if (entityType.includes("polypeptide")) {
    return freezeClassification(
      ComponentType.MODIFIED_AMINO_ACID,
      PolymerType.PROTEIN,
      "source-metadata",
      "polypeptide-source-metadata",
    );
  }
  if (entityType.includes("saccharide")) {
    return freezeClassification(
      ComponentType.SACCHARIDE,
      PolymerType.CARBOHYDRATE,
      "source-metadata",
      "carbohydrate-polymer-source-metadata",
    );
  }

  const source = String(sourceRecordType ?? "").toLowerCase();
  const sourceRecord = String(recordType ?? "").toUpperCase();
  if (source.includes("hetatm") || sourceRecord === "HETATM") {
    return freezeClassification(ComponentType.LIGAND, PolymerType.NON_POLYMER, "fallback", "non-polymer-fallback");
  }
  return freezeClassification(ComponentType.UNKNOWN, PolymerType.UNKNOWN, "unknown", "unclassified");
}

export function summarizeChainPolymerType(components) {
  const types = new Set(components.map((component) => component.polymerType));
  types.delete(PolymerType.NON_POLYMER);
  types.delete(PolymerType.UNKNOWN);
  if (types.size === 0) return PolymerType.NON_POLYMER;
  if (types.size === 1) return [...types][0];
  if (types.has(PolymerType.DNA) && types.has(PolymerType.RNA) && types.size === 2) {
    return PolymerType.DNA_RNA_HYBRID;
  }
  return PolymerType.OTHER;
}
