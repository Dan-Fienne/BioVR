export const StructureFormat = Object.freeze({
  PDB: "pdb",
  MMCIF: "mmcif",
});

export const DiagnosticSeverity = Object.freeze({
  INFO: "info",
  WARNING: "warning",
  ERROR: "error",
  FATAL: "fatal",
});

export const PolymerType = Object.freeze({
  PROTEIN: "protein",
  DNA: "dna",
  RNA: "rna",
  DNA_RNA_HYBRID: "dna_rna_hybrid",
  CARBOHYDRATE: "carbohydrate_polymer",
  OTHER: "other_polymer",
  NON_POLYMER: "non_polymer",
  UNKNOWN: "unknown",
});

export const ComponentType = Object.freeze({
  STANDARD_AMINO_ACID: "standard_amino_acid",
  MODIFIED_AMINO_ACID: "modified_amino_acid",
  DNA_NUCLEOTIDE: "dna_nucleotide",
  RNA_NUCLEOTIDE: "rna_nucleotide",
  MODIFIED_NUCLEOTIDE: "modified_nucleotide",
  LIGAND: "ligand",
  COFACTOR: "cofactor",
  ION: "ion",
  WATER: "water",
  SACCHARIDE: "saccharide",
  LIPID: "lipid",
  OTHER: "other_component",
  UNKNOWN: "unknown",
});

export const SourceRecordType = Object.freeze({
  PDB_ATOM: "pdb_atom",
  PDB_HETATM: "pdb_hetatm",
  MMCIF_ATOM_SITE: "mmcif_atom_site",
});

export const BondProvenance = Object.freeze({
  PDB_CONECT: "pdb_conect",
  PDB_LINK: "pdb_link",
  PDB_SSBOND: "pdb_ssbond",
  MMCIF_STRUCT_CONN: "mmcif_struct_conn",
  MMCIF_CHEM_COMP_BOND: "mmcif_chem_comp_bond",
  POLYMER_TEMPLATE: "polymer_template",
  DISTANCE_INFERRED: "distance_inferred",
  USER_CREATED: "user_created",
});

export const SecondaryStructureType = Object.freeze({
  HELIX: "helix",
  SHEET: "sheet",
  LOOP: "loop",
  UNKNOWN: "unknown",
});

export const WorkspaceState = Object.freeze({
  ACTIVE: "active",
  DISPOSED: "disposed",
});

export const LifecycleState = Object.freeze({
  ACTIVE: "active",
  DISPOSED: "disposed",
});

export const ImportDiagnosticCode = Object.freeze({
  EMPTY_INPUT: "STRUCTURE_EMPTY_INPUT",
  INPUT_TOO_LARGE: "STRUCTURE_INPUT_TOO_LARGE",
  TOO_MANY_LINES: "STRUCTURE_TOO_MANY_LINES",
  LINE_TOO_LONG: "STRUCTURE_LINE_TOO_LONG",
  TOO_MANY_TOKENS: "MMCIF_TOO_MANY_TOKENS",
  TOKEN_TOO_LONG: "MMCIF_TOKEN_TOO_LONG",
  MALFORMED_LOOP: "MMCIF_MALFORMED_LOOP",
  MISSING_ATOM_SITE: "MMCIF_MISSING_ATOM_SITE",
  MISSING_COORDINATE_COLUMN: "MMCIF_MISSING_COORDINATE_COLUMN",
  INVALID_ATOM_SERIAL: "PDB_INVALID_ATOM_SERIAL",
  INVALID_RESIDUE_SEQUENCE: "STRUCTURE_INVALID_RESIDUE_SEQUENCE",
  INVALID_COORDINATE: "STRUCTURE_INVALID_COORDINATE",
  INVALID_OCCUPANCY: "STRUCTURE_INVALID_OCCUPANCY",
  INVALID_B_FACTOR: "STRUCTURE_INVALID_B_FACTOR",
  INVALID_MODEL_NUMBER: "STRUCTURE_INVALID_MODEL_NUMBER",
  DUPLICATE_SOURCE_ATOM: "STRUCTURE_DUPLICATE_SOURCE_ATOM",
  ALTLOC_SELECTED: "STRUCTURE_ALTLOC_SELECTED",
  ELEMENT_INFERRED: "STRUCTURE_ELEMENT_INFERRED",
  ELEMENT_UNKNOWN: "STRUCTURE_ELEMENT_UNKNOWN",
  UNKNOWN_RECORD: "PDB_UNKNOWN_RECORD",
  UNRESOLVED_BOND: "STRUCTURE_UNRESOLVED_BOND",
  PARTIAL_COMPONENT_TEMPLATE: "MMCIF_PARTIAL_COMPONENT_BOND_TEMPLATE",
  DUPLICATE_BOND: "STRUCTURE_DUPLICATE_BOND",
  SELF_BOND: "STRUCTURE_SELF_BOND",
  UNRESOLVED_SECONDARY_STRUCTURE: "STRUCTURE_UNRESOLVED_SECONDARY_STRUCTURE",
  MODEL_WITHOUT_ATOMS: "STRUCTURE_MODEL_WITHOUT_ATOMS",
  RESOURCE_LIMIT_EXCEEDED: "STRUCTURE_RESOURCE_LIMIT_EXCEEDED",
  GENERATED_IDENTIFIER: "STRUCTURE_GENERATED_IDENTIFIER",
  MULTIPLE_DATA_BLOCKS: "MMCIF_MULTIPLE_DATA_BLOCKS",
});
