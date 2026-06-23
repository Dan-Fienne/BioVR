import { ComponentType, PolymerType } from "./MolecularConstants.js";
import { DuplicateIdentifierError } from "./MolecularErrors.js";

function freezeRecord(record) {
  const frozen = { ...record };
  for (const [key, value] of Object.entries(frozen)) {
    if (Array.isArray(value)) frozen[key] = Object.freeze([...value]);
    else if (value && typeof value === "object" && !(value instanceof Date)) {
      frozen[key] = Object.freeze({ ...value });
    }
  }
  return Object.freeze(frozen);
}

function buildUniqueMap(records, key, kind) {
  const result = new Map();
  for (const record of records) {
    const identifier = record[key];
    if (result.has(identifier)) throw new DuplicateIdentifierError(kind, identifier);
    result.set(identifier, record);
  }
  return result;
}

/** Immutable molecular topology and indexed semantic queries. */
export class StructureTopology {
  #atoms;
  #components;
  #chains;
  #bonds;
  #secondaryStructures;
  #atomById;
  #componentById;
  #chainById;
  #bondById;
  #atomIdsBySourceSerial = new Map();
  #bondIdsByAtomId = new Map();
  #componentIdsByType = new Map();
  #chainIdsByPolymerType = new Map();

  constructor({ topologyId, atoms, components, chains, bonds = [], secondaryStructures = [] }) {
    if (typeof topologyId !== "string" || topologyId.trim() === "") {
      throw new TypeError("StructureTopology requires a non-empty topologyId");
    }
    this.topologyId = topologyId;
    this.#atoms = Object.freeze(atoms.map(freezeRecord));
    this.#components = Object.freeze(components.map(freezeRecord));
    this.#chains = Object.freeze(chains.map(freezeRecord));
    this.#bonds = Object.freeze(bonds.map(freezeRecord));
    this.#secondaryStructures = Object.freeze(secondaryStructures.map(freezeRecord));
    this.#atomById = buildUniqueMap(this.#atoms, "atomId", "atom");
    this.#componentById = buildUniqueMap(this.#components, "componentId", "component");
    this.#chainById = buildUniqueMap(this.#chains, "chainId", "chain");
    this.#bondById = buildUniqueMap(this.#bonds, "bondId", "bond");
    this.#validateAtomIndexes();
    this.#buildIndexes();
    Object.freeze(this);
  }

  get atomCount() { return this.#atoms.length; }
  get componentCount() { return this.#components.length; }
  get chainCount() { return this.#chains.length; }
  get bondCount() { return this.#bonds.length; }
  get secondaryStructureCount() { return this.#secondaryStructures.length; }

  listAtoms() { return this.#atoms; }
  listComponents() { return this.#components; }
  listChains() { return this.#chains; }
  listBonds() { return this.#bonds; }
  listSecondaryStructures() { return this.#secondaryStructures; }

  getAtom(atomId) { return this.#atomById.get(atomId) ?? null; }
  requireAtom(atomId) {
    const atom = this.getAtom(atomId);
    if (!atom) throw new RangeError(`Unknown atom: ${atomId}`);
    return atom;
  }

  getComponent(componentId) { return this.#componentById.get(componentId) ?? null; }
  requireComponent(componentId) {
    const component = this.getComponent(componentId);
    if (!component) throw new RangeError(`Unknown component: ${componentId}`);
    return component;
  }

  getChain(chainId) { return this.#chainById.get(chainId) ?? null; }
  requireChain(chainId) {
    const chain = this.getChain(chainId);
    if (!chain) throw new RangeError(`Unknown chain: ${chainId}`);
    return chain;
  }

  getBond(bondId) { return this.#bondById.get(bondId) ?? null; }

  getAtomsBySourceSerial(serial) {
    return Object.freeze(
      (this.#atomIdsBySourceSerial.get(Number(serial)) ?? []).map((atomId) => this.#atomById.get(atomId)),
    );
  }

  getBondsForAtom(atomId) {
    return Object.freeze(
      (this.#bondIdsByAtomId.get(atomId) ?? []).map((bondId) => this.#bondById.get(bondId)),
    );
  }

  getComponentsByType(componentType) {
    return Object.freeze(
      (this.#componentIdsByType.get(componentType) ?? []).map((componentId) => this.#componentById.get(componentId)),
    );
  }

  getChainsByPolymerType(polymerType) {
    return Object.freeze(
      (this.#chainIdsByPolymerType.get(polymerType) ?? []).map((chainId) => this.#chainById.get(chainId)),
    );
  }

  get proteinChains() { return this.getChainsByPolymerType(PolymerType.PROTEIN); }
  get dnaChains() { return this.getChainsByPolymerType(PolymerType.DNA); }
  get rnaChains() { return this.getChainsByPolymerType(PolymerType.RNA); }
  get waters() { return this.getComponentsByType(ComponentType.WATER); }
  get ions() { return this.getComponentsByType(ComponentType.ION); }
  get ligands() {
    return Object.freeze([
      ...this.getComponentsByType(ComponentType.LIGAND),
      ...this.getComponentsByType(ComponentType.COFACTOR),
      ...this.getComponentsByType(ComponentType.LIPID),
    ]);
  }

  statistics() {
    const componentsByType = {};
    for (const component of this.#components) {
      componentsByType[component.componentType] = (componentsByType[component.componentType] ?? 0) + 1;
    }
    const chainsByPolymerType = {};
    for (const chain of this.#chains) {
      chainsByPolymerType[chain.polymerType] = (chainsByPolymerType[chain.polymerType] ?? 0) + 1;
    }
    return Object.freeze({
      atoms: this.atomCount,
      components: this.componentCount,
      chains: this.chainCount,
      bonds: this.bondCount,
      secondaryStructures: this.secondaryStructureCount,
      componentsByType: Object.freeze(componentsByType),
      chainsByPolymerType: Object.freeze(chainsByPolymerType),
    });
  }

  #validateAtomIndexes() {
    const indexes = new Set();
    for (const atom of this.#atoms) {
      if (!Number.isInteger(atom.atomIndex) || atom.atomIndex < 0 || atom.atomIndex >= this.#atoms.length) {
        throw new RangeError(`Invalid dense atom index: ${atom.atomIndex}`);
      }
      if (indexes.has(atom.atomIndex)) throw new DuplicateIdentifierError("atomIndex", atom.atomIndex);
      indexes.add(atom.atomIndex);
      if (!this.#componentById.has(atom.componentId)) {
        throw new RangeError(`Atom references unknown component: ${atom.componentId}`);
      }
    }
    if (indexes.size !== this.#atoms.length) throw new RangeError("Atom indexes must be dense and complete");
  }

  #buildIndexes() {
    for (const atom of this.#atoms) {
      if (Number.isInteger(atom.sourceIdentifiers?.serial)) {
        const serial = atom.sourceIdentifiers.serial;
        if (!this.#atomIdsBySourceSerial.has(serial)) this.#atomIdsBySourceSerial.set(serial, []);
        this.#atomIdsBySourceSerial.get(serial).push(atom.atomId);
      }
      if (!this.#bondIdsByAtomId.has(atom.atomId)) this.#bondIdsByAtomId.set(atom.atomId, []);
    }
    for (const bond of this.#bonds) {
      if (!this.#atomById.has(bond.atomAId) || !this.#atomById.has(bond.atomBId)) {
        throw new RangeError(`Bond references unknown atom: ${bond.bondId}`);
      }
      this.#bondIdsByAtomId.get(bond.atomAId).push(bond.bondId);
      this.#bondIdsByAtomId.get(bond.atomBId).push(bond.bondId);
    }
    for (const component of this.#components) {
      if (!this.#chainById.has(component.chainId)) {
        throw new RangeError(`Component references unknown chain: ${component.componentId}`);
      }
      if (!this.#componentIdsByType.has(component.componentType)) {
        this.#componentIdsByType.set(component.componentType, []);
      }
      this.#componentIdsByType.get(component.componentType).push(component.componentId);
    }
    for (const chain of this.#chains) {
      if (!this.#chainIdsByPolymerType.has(chain.polymerType)) {
        this.#chainIdsByPolymerType.set(chain.polymerType, []);
      }
      this.#chainIdsByPolymerType.get(chain.polymerType).push(chain.chainId);
    }
  }
}
