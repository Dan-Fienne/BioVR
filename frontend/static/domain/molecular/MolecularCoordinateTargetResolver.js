import { ComponentType } from "./MolecularConstants.js";
import { MolecularManipulationCapability, MolecularCoordinateTargetKind } from "./MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "./MolecularTargetDescriptor.js";
import { ResolvedMolecularTarget } from "./ResolvedMolecularTarget.js";

const RESIDUE_COMPONENT_TYPES = new Set([
  ComponentType.STANDARD_AMINO_ACID,
  ComponentType.MODIFIED_AMINO_ACID,
  ComponentType.DNA_NUCLEOTIDE,
  ComponentType.RNA_NUCLEOTIDE,
  ComponentType.MODIFIED_NUCLEOTIDE,
]);

function atomsForComponent(topology, component) {
  const atomIds = new Set(component.atomIds);
  return topology.listAtoms().filter((atom) => atomIds.has(atom.atomId));
}

function atomRecordsForDescriptor(model, descriptor) {
  const topology = model.topology;
  if (descriptor.kind === MolecularCoordinateTargetKind.STRUCTURE) return topology.listAtoms();
  if (descriptor.kind === MolecularCoordinateTargetKind.CHAIN) {
    const chain = topology.requireChain(descriptor.entityId);
    const componentIds = new Set(chain.componentIds);
    return topology.listAtoms().filter((atom) => componentIds.has(atom.componentId));
  }
  if (descriptor.kind === MolecularCoordinateTargetKind.RESIDUE) {
    const component = topology.requireComponent(descriptor.entityId);
    if (!RESIDUE_COMPONENT_TYPES.has(component.componentType)) {
      throw new RangeError(`Component is not a residue target: ${component.componentId}`);
    }
    return atomsForComponent(topology, component);
  }
  if (descriptor.kind === MolecularCoordinateTargetKind.COMPONENT) {
    return atomsForComponent(topology, topology.requireComponent(descriptor.entityId));
  }
  if (descriptor.kind === MolecularCoordinateTargetKind.ATOM) return [topology.requireAtom(descriptor.entityId)];
  throw new RangeError(`Unsupported molecular target kind: ${descriptor.kind}`);
}

function boundaryBondIds(topology, atomIds) {
  const selected = new Set(atomIds);
  return topology.listBonds()
    .filter((bond) => selected.has(bond.atomAId) !== selected.has(bond.atomBId))
    .map((bond) => bond.bondId);
}

/** Resolves stable target identity to authoritative atom indexes. */
export class MolecularCoordinateTargetResolver {
  #workspace;

  constructor({ workspace }) {
    if (!workspace) throw new TypeError("MolecularCoordinateTargetResolver requires MolecularWorkspace");
    this.#workspace = workspace;
  }

  resolve(value, { requireManipulationEnabled = true } = {}) {
    const descriptor = MolecularTargetDescriptor.from(value);
    const capability = MolecularManipulationCapability[descriptor.kind];
    if (requireManipulationEnabled && !capability?.enabled) {
      throw new RangeError(`Molecular target kind is not enabled for manipulation: ${descriptor.kind}`);
    }
    const instance = this.#workspace.requireInstance(descriptor.instanceId);
    const model = this.#workspace.requireModel(descriptor.modelId);
    if (instance.modelId !== model.modelId) {
      throw new RangeError("Molecular target instance does not reference the requested model");
    }
    const atoms = atomRecordsForDescriptor(model, descriptor)
      .slice()
      .sort((left, right) => left.atomIndex - right.atomIndex);
    if (atoms.length === 0) throw new RangeError(`Molecular target is empty: ${descriptor.identityKey}`);
    const atomIds = atoms.map((atom) => atom.atomId);
    return new ResolvedMolecularTarget({
      descriptor,
      atomIndexes: atoms.map((atom) => atom.atomIndex),
      atomIds,
      boundaryBondIds: boundaryBondIds(model.topology, atomIds),
      instanceRevision: instance.revision,
      coordinateRevision: model.coordinateRevision,
      topologyRevision: model.topologyRevision,
    });
  }
}
