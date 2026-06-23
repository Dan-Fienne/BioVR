import { ComponentType, PolymerType, SecondaryStructureType } from "../MolecularConstants.js";
import { MolecularCoordinateTargetKind } from "../MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "../MolecularTargetDescriptor.js";
import { LoopConformationIssueCode, LoopConformationLimits, LoopConformationStatus } from "./LoopConformationConstants.js";

const PROTEIN_RESIDUE_TYPES = new Set([
  ComponentType.STANDARD_AMINO_ACID,
  ComponentType.MODIFIED_AMINO_ACID,
]);

function freezeIssue(code, message, details = {}) {
  return Object.freeze({ code, message, details: Object.freeze({ ...details }) });
}

function componentHasAtomNamed(topology, component, names) {
  const desired = new Set(names.map((value) => String(value).toUpperCase()));
  for (const atomId of component.atomIds) {
    const atom = topology.requireAtom(atomId);
    const label = String(atom.atomName ?? atom.name ?? atom.labelAtomId ?? atom.authAtomId ?? "").toUpperCase();
    if (desired.has(label)) return atom;
  }
  return null;
}

function contiguousLoopRange(components, targetIndex) {
  let start = targetIndex;
  let end = targetIndex;
  while (start > 0 && components[start - 1].secondaryStructure === SecondaryStructureType.LOOP) start -= 1;
  while (end + 1 < components.length && components[end + 1].secondaryStructure === SecondaryStructureType.LOOP) end += 1;
  return { start, end };
}

function centeredRegion(start, end, targetIndex, maxLength) {
  const fullLength = end - start + 1;
  if (fullLength <= maxLength) return { start, end };
  const halfBefore = Math.floor((maxLength - 1) / 2);
  let regionStart = targetIndex - halfBefore;
  let regionEnd = regionStart + maxLength - 1;
  if (regionStart < start) {
    regionStart = start;
    regionEnd = start + maxLength - 1;
  }
  if (regionEnd > end) {
    regionEnd = end;
    regionStart = end - maxLength + 1;
  }
  return { start: regionStart, end: regionEnd };
}

function atomIndexesForComponents(topology, components) {
  const atomIds = new Set(components.flatMap((component) => component.atomIds));
  return topology.listAtoms()
    .filter((atom) => atomIds.has(atom.atomId))
    .sort((left, right) => left.atomIndex - right.atomIndex)
    .map((atom) => atom.atomIndex);
}

function caNodesForComponents(topology, components) {
  return components.map((component) => {
    const atom = componentHasAtomNamed(topology, component, ["CA", "Cα"]);
    if (!atom) return null;
    return Object.freeze({ componentId: component.componentId, atomId: atom.atomId, atomIndex: atom.atomIndex });
  });
}

/** Resolves a residue target into a bounded, anchored Loop conformation region. */
export class LoopRegionResolver {
  constructor({ maxMovableResidues = LoopConformationLimits.MAX_MOVABLE_RESIDUES } = {}) {
    if (!Number.isInteger(maxMovableResidues) || maxMovableResidues < 3) {
      throw new RangeError("maxMovableResidues must be an integer >= 3");
    }
    this.maxMovableResidues = maxMovableResidues;
  }

  resolve(model, descriptorValue) {
    const descriptor = MolecularTargetDescriptor.from(descriptorValue);
    if (descriptor.kind !== MolecularCoordinateTargetKind.RESIDUE) {
      return this.#unsupported(LoopConformationIssueCode.NOT_PROTEIN_RESIDUE, "Loop conformation requires a residue target");
    }
    const topology = model.topology;
    const target = topology.requireComponent(descriptor.entityId);
    if (!PROTEIN_RESIDUE_TYPES.has(target.componentType)) {
      return this.#unsupported(LoopConformationIssueCode.NOT_PROTEIN_RESIDUE, "Only protein residues can use Loop conformation", { componentType: target.componentType });
    }
    if (target.secondaryStructure !== SecondaryStructureType.LOOP) {
      return this.#unsupported(LoopConformationIssueCode.NOT_LOOP_RESIDUE, "Only Loop residues are enabled for first-stage conformation editing", { secondaryStructure: target.secondaryStructure });
    }
    const chain = topology.requireChain(target.chainId);
    if (chain.polymerType !== PolymerType.PROTEIN) {
      return this.#unsupported(LoopConformationIssueCode.NOT_PROTEIN_RESIDUE, "Residue chain is not a protein chain", { polymerType: chain.polymerType });
    }

    const components = chain.componentIds.map((componentId) => topology.requireComponent(componentId));
    const targetIndex = components.findIndex((component) => component.componentId === target.componentId);
    if (targetIndex < 0) throw new RangeError("Target residue is not present in its parent chain");
    const fullRange = contiguousLoopRange(components, targetIndex);
    const leftAnchor = fullRange.start > 0 ? components[fullRange.start - 1] : null;
    const rightAnchor = fullRange.end + 1 < components.length ? components[fullRange.end + 1] : null;
    if (!leftAnchor || !rightAnchor) {
      return this.#unsupported(LoopConformationIssueCode.TERMINAL_OR_UNANCHORED, "Loop conformation requires two fixed anchors");
    }

    const regionBounds = centeredRegion(fullRange.start, fullRange.end, targetIndex, this.maxMovableResidues);
    const movableComponents = components.slice(regionBounds.start, regionBounds.end + 1);
    if (movableComponents.length === 0) {
      return this.#unsupported(LoopConformationIssueCode.LOOP_REGION_EMPTY, "Loop region is empty");
    }
    const movableCaNodes = caNodesForComponents(topology, movableComponents);
    const anchorCaNodes = caNodesForComponents(topology, [components[regionBounds.start - 1] ?? leftAnchor, components[regionBounds.end + 1] ?? rightAnchor]);
    const targetCa = componentHasAtomNamed(topology, target, ["CA", "Cα"]);
    if (!targetCa || movableCaNodes.some((node) => node == null) || anchorCaNodes.some((node) => node == null)) {
      return this.#unsupported(LoopConformationIssueCode.MISSING_CA, "Loop conformation requires C-alpha atoms for target, region, and anchors");
    }
    const atomIndexes = atomIndexesForComponents(topology, movableComponents);

    return Object.freeze({
      status: LoopConformationStatus.READY,
      descriptor: descriptor.toJSON(),
      chainId: chain.chainId,
      targetComponentId: target.componentId,
      targetComponentIndex: targetIndex,
      targetCaAtomIndex: targetCa.atomIndex,
      fullLoop: Object.freeze({
        startComponentId: components[fullRange.start].componentId,
        endComponentId: components[fullRange.end].componentId,
        residueCount: fullRange.end - fullRange.start + 1,
      }),
      movableRegion: Object.freeze({
        startComponentId: movableComponents[0].componentId,
        endComponentId: movableComponents[movableComponents.length - 1].componentId,
        residueCount: movableComponents.length,
        maxResidueCount: this.maxMovableResidues,
        wasClamped: (fullRange.end - fullRange.start + 1) > this.maxMovableResidues,
      }),
      anchors: Object.freeze({
        leftComponentId: (components[regionBounds.start - 1] ?? leftAnchor).componentId,
        rightComponentId: (components[regionBounds.end + 1] ?? rightAnchor).componentId,
        leftCaAtomIndex: anchorCaNodes[0].atomIndex,
        rightCaAtomIndex: anchorCaNodes[1].atomIndex,
      }),
      movableComponentIds: Object.freeze(movableComponents.map((component) => component.componentId)),
      movableCaAtomIndexes: Object.freeze(movableCaNodes.map((node) => node.atomIndex)),
      atomIndexes: Uint32Array.from(atomIndexes),
      atomRecords: Object.freeze(atomIndexes.map((atomIndex) => topology.listAtoms().find((atom) => atom.atomIndex === atomIndex))),
      issue: null,
    });
  }

  #unsupported(code, message, details = {}) {
    return Object.freeze({ status: LoopConformationStatus.UNSUPPORTED, issue: freezeIssue(code, message, details) });
  }
}
