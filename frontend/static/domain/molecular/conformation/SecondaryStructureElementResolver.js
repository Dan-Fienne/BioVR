import {
  ComponentType,
  PolymerType,
  SecondaryStructureType,
} from "../MolecularConstants.js";
import { MolecularCoordinateTargetKind } from "../MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "../MolecularTargetDescriptor.js";
import {
  SecondaryStructureElementIssueCode,
  SecondaryStructureElementLimits,
  SecondaryStructureElementStatus,
} from "./SecondaryStructureElementConstants.js";

const PROTEIN_RESIDUE_TYPES = new Set([
  ComponentType.STANDARD_AMINO_ACID,
  ComponentType.MODIFIED_AMINO_ACID,
]);
const SUPPORTED_TYPES = new Set([
  SecondaryStructureType.HELIX,
  SecondaryStructureType.SHEET,
]);

function freezeIssue(code, message, details = {}) {
  return Object.freeze({ code, message, details: Object.freeze({ ...details }) });
}

function normalizedSourceId(range) {
  const value = String(range?.source?.sourceId ?? "").trim();
  return value && value !== "." && value !== "?" ? value : null;
}

function atomNamed(topology, component, desiredName = "CA") {
  const normalized = String(desiredName).toUpperCase();
  for (const atomId of component.atomIds) {
    const atom = topology.requireAtom(atomId);
    const name = String(
      atom.normalizedName
      ?? atom.atomName
      ?? atom.name
      ?? atom.labelAtomId
      ?? atom.authAtomId
      ?? "",
    ).toUpperCase();
    if (name === normalized) return atom;
  }
  return null;
}

function atomRecordsForComponents(topology, components) {
  const componentIds = new Set(components.map((component) => component.componentId));
  return topology.listAtoms()
    .filter((atom) => componentIds.has(atom.componentId))
    .slice()
    .sort((left, right) => left.atomIndex - right.atomIndex);
}

function uniqueRecords(records, key) {
  const map = new Map();
  for (const record of records) map.set(record[key], record);
  return [...map.values()];
}

function contiguousSegment(components, targetIndex, type) {
  let start = targetIndex;
  let end = targetIndex;
  while (start > 0 && components[start - 1].secondaryStructure === type) start -= 1;
  while (end + 1 < components.length && components[end + 1].secondaryStructure === type) end += 1;
  return { start, end };
}

function sortedSegment(topology, range) {
  const chain = topology.requireChain(range.chainId);
  const indexByComponentId = new Map(chain.componentIds.map((componentId, index) => [componentId, index]));
  const indexes = range.componentIds
    .map((componentId) => indexByComponentId.get(componentId))
    .filter(Number.isInteger)
    .sort((left, right) => left - right);
  if (!indexes.length) return null;
  return Object.freeze({
    range,
    chain,
    startIndex: indexes[0],
    endIndex: indexes.at(-1),
    componentIds: Object.freeze(indexes.map((index) => chain.componentIds[index])),
  });
}

function rangeSeed(topology, target) {
  return topology.listSecondaryStructures().find(
    (range) => range.type === target.secondaryStructure
      && range.chainId === target.chainId
      && range.componentIds.includes(target.componentId),
  ) ?? null;
}

function elementSegments(topology, target) {
  const seed = rangeSeed(topology, target);
  if (seed) {
    let ranges = [seed];
    if (seed.type === SecondaryStructureType.SHEET) {
      const sourceId = normalizedSourceId(seed);
      if (sourceId) {
        ranges = topology.listSecondaryStructures().filter(
          (range) => range.type === SecondaryStructureType.SHEET
            && normalizedSourceId(range) === sourceId,
        );
      }
    }
    return ranges.map((range) => sortedSegment(topology, range)).filter(Boolean);
  }

  const chain = topology.requireChain(target.chainId);
  const components = chain.componentIds.map((componentId) => topology.requireComponent(componentId));
  const targetIndex = components.findIndex((component) => component.componentId === target.componentId);
  if (targetIndex < 0) return [];
  const bounds = contiguousSegment(components, targetIndex, target.secondaryStructure);
  return [Object.freeze({
    range: Object.freeze({
      secondaryStructureId: `${chain.chainId}:${target.secondaryStructure}:${components[bounds.start].componentId}:${components[bounds.end].componentId}`,
      type: target.secondaryStructure,
      chainId: chain.chainId,
      componentIds: Object.freeze(components.slice(bounds.start, bounds.end + 1).map((component) => component.componentId)),
      source: Object.freeze({ sourceId: "", recordType: "inferred_contiguous", lineNumber: null }),
    }),
    chain,
    startIndex: bounds.start,
    endIndex: bounds.end,
    componentIds: Object.freeze(components.slice(bounds.start, bounds.end + 1).map((component) => component.componentId)),
  })];
}

function sideIndexes(startIndex, endIndex, side) {
  if (side === "left") return { adjacentIndex: startIndex - 1, step: -1, movingEndpointIndex: startIndex };
  return { adjacentIndex: endIndex + 1, step: 1, movingEndpointIndex: endIndex };
}

function connectorFromBoundary({ topology, segment, side, coreComponentIds, maxConnectorResidues }) {
  const components = segment.chain.componentIds.map((componentId) => topology.requireComponent(componentId));
  const { adjacentIndex, step, movingEndpointIndex } = sideIndexes(segment.startIndex, segment.endIndex, side);
  if (adjacentIndex < 0 || adjacentIndex >= components.length) {
    return Object.freeze({ kind: "terminal", side, chainId: segment.chain.chainId, rigidComponentIds: Object.freeze([]) });
  }
  const adjacent = components[adjacentIndex];
  if (coreComponentIds.has(adjacent.componentId)) {
    return Object.freeze({ kind: "core_adjacent", side, chainId: segment.chain.chainId, rigidComponentIds: Object.freeze([]) });
  }
  if (adjacent.secondaryStructure !== SecondaryStructureType.LOOP) {
    return Object.freeze({
      kind: "unsupported",
      issue: freezeIssue(
        SecondaryStructureElementIssueCode.CONNECTOR_NOT_FLEXIBLE,
        "Secondary-structure movement requires a Loop connector at every attached boundary",
        { chainId: segment.chain.chainId, side, adjacentComponentId: adjacent.componentId, adjacentSecondaryStructure: adjacent.secondaryStructure },
      ),
    });
  }

  const loopIndexes = [];
  let cursor = adjacentIndex;
  while (
    cursor >= 0
    && cursor < components.length
    && components[cursor].secondaryStructure === SecondaryStructureType.LOOP
    && !coreComponentIds.has(components[cursor].componentId)
  ) {
    loopIndexes.push(cursor);
    cursor += step;
  }
  const outside = cursor >= 0 && cursor < components.length ? components[cursor] : null;
  if (outside && coreComponentIds.has(outside.componentId)) {
    if (loopIndexes.length > SecondaryStructureElementLimits.MAX_INTERNAL_BRIDGE_RESIDUES) {
      return Object.freeze({
        kind: "unsupported",
        issue: freezeIssue(
          SecondaryStructureElementIssueCode.INTERNAL_BRIDGE_TOO_LONG,
          "An internal Sheet bridge exceeds the supported bounded movement range",
          { chainId: segment.chain.chainId, side, residueCount: loopIndexes.length },
        ),
      });
    }
    return Object.freeze({
      kind: "internal_bridge",
      side,
      chainId: segment.chain.chainId,
      rigidComponentIds: Object.freeze(loopIndexes.map((index) => components[index].componentId)),
    });
  }

  const selectedNearest = loopIndexes.slice(0, maxConnectorResidues);
  if (!selectedNearest.length) {
    return Object.freeze({
      kind: "unsupported",
      issue: freezeIssue(
        SecondaryStructureElementIssueCode.CONNECTOR_NOT_FLEXIBLE,
        "Secondary-structure movement could not resolve a movable Loop connector",
        { chainId: segment.chain.chainId, side },
      ),
    });
  }

  const fixedAnchorIndex = loopIndexes.length > maxConnectorResidues
    ? loopIndexes[maxConnectorResidues]
    : cursor;
  const fixedAnchor = fixedAnchorIndex >= 0 && fixedAnchorIndex < components.length
    ? components[fixedAnchorIndex]
    : null;
  const movingAnchor = components[movingEndpointIndex];
  const movingAnchorCa = atomNamed(topology, movingAnchor);
  if (!movingAnchorCa) {
    return Object.freeze({
      kind: "unsupported",
      issue: freezeIssue(SecondaryStructureElementIssueCode.MISSING_CA, "Secondary-structure endpoint is missing C-alpha", { componentId: movingAnchor.componentId }),
    });
  }

  if (!fixedAnchor) {
    return Object.freeze({
      kind: "free_terminal",
      side,
      chainId: segment.chain.chainId,
      rigidComponentIds: Object.freeze(selectedNearest.map((index) => components[index].componentId)),
      movingAnchorComponentId: movingAnchor.componentId,
      movingAnchorCaAtomIndex: movingAnchorCa.atomIndex,
    });
  }
  const fixedAnchorCa = atomNamed(topology, fixedAnchor);
  const movableFromFixed = side === "left"
    ? [...selectedNearest].reverse()
    : [...selectedNearest].reverse();
  // selectedNearest always runs from the element outwards. Reversing it gives
  // a stable fixed-anchor -> moving-anchor order on both chain sides.
  const movableComponents = movableFromFixed.map((index) => components[index]);
  const movableCaAtoms = movableComponents.map((component) => atomNamed(topology, component));
  if (!fixedAnchorCa || movableCaAtoms.some((atom) => atom == null)) {
    return Object.freeze({
      kind: "unsupported",
      issue: freezeIssue(
        SecondaryStructureElementIssueCode.MISSING_CA,
        "Secondary-structure Loop connector requires complete C-alpha coordinates",
        { fixedAnchorComponentId: fixedAnchor.componentId, side },
      ),
    });
  }
  return Object.freeze({
    kind: "anchored_connector",
    connectorId: `${segment.range.secondaryStructureId}:${side}:${fixedAnchor.componentId}:${movingAnchor.componentId}`,
    side,
    chainId: segment.chain.chainId,
    movingAnchorComponentId: movingAnchor.componentId,
    movingAnchorCaAtomIndex: movingAnchorCa.atomIndex,
    fixedAnchorComponentId: fixedAnchor.componentId,
    fixedAnchorCaAtomIndex: fixedAnchorCa.atomIndex,
    movableComponentIds: Object.freeze(movableComponents.map((component) => component.componentId)),
    movableCaAtomIndexes: Object.freeze(movableCaAtoms.map((atom) => atom.atomIndex)),
    residueCount: movableComponents.length,
    maxResidueCount: maxConnectorResidues,
    wasClamped: loopIndexes.length > maxConnectorResidues,
    rigidComponentIds: Object.freeze([]),
  });
}

function uniqueConnectors(connectors) {
  const seen = new Set();
  const result = [];
  for (const connector of connectors) {
    if (connector.kind !== "anchored_connector") continue;
    const key = [...connector.movableComponentIds].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(connector);
  }
  return result;
}

/** Resolves one Residue into a complete Helix or connected Sheet movement context. */
export class SecondaryStructureElementResolver {
  constructor({ maxConnectorResidues = SecondaryStructureElementLimits.MAX_CONNECTOR_RESIDUES } = {}) {
    if (!Number.isInteger(maxConnectorResidues) || maxConnectorResidues < 1) {
      throw new RangeError("maxConnectorResidues must be a positive integer");
    }
    this.maxConnectorResidues = maxConnectorResidues;
  }

  resolve(model, descriptorValue) {
    const descriptor = MolecularTargetDescriptor.from(descriptorValue);
    if (descriptor.kind !== MolecularCoordinateTargetKind.RESIDUE) {
      return this.#unsupported(SecondaryStructureElementIssueCode.NOT_RESIDUE, "Secondary-structure movement requires a Residue target");
    }
    const topology = model.topology;
    const target = topology.requireComponent(descriptor.entityId);
    if (!PROTEIN_RESIDUE_TYPES.has(target.componentType)) {
      return this.#unsupported(
        SecondaryStructureElementIssueCode.NOT_PROTEIN_RESIDUE,
        "Secondary-structure movement supports protein residues only",
        { componentType: target.componentType },
      );
    }
    const chain = topology.requireChain(target.chainId);
    if (chain.polymerType !== PolymerType.PROTEIN) {
      return this.#unsupported(
        SecondaryStructureElementIssueCode.NOT_PROTEIN_RESIDUE,
        "Secondary-structure target is not part of a protein chain",
        { polymerType: chain.polymerType },
      );
    }
    if (!SUPPORTED_TYPES.has(target.secondaryStructure)) {
      return this.#unsupported(
        SecondaryStructureElementIssueCode.NOT_HELIX_OR_SHEET,
        "Secondary-structure element movement requires a Helix or Sheet residue",
        { secondaryStructure: target.secondaryStructure },
      );
    }

    const segments = elementSegments(topology, target);
    if (!segments.length) {
      return this.#unsupported(
        SecondaryStructureElementIssueCode.ELEMENT_NOT_RESOLVED,
        "Secondary-structure element could not be resolved",
        { componentId: target.componentId, secondaryStructure: target.secondaryStructure },
      );
    }
    const coreComponents = uniqueRecords(
      segments.flatMap((segment) => segment.componentIds.map((componentId) => topology.requireComponent(componentId))),
      "componentId",
    );
    const maximumCoreResidues = target.secondaryStructure === SecondaryStructureType.HELIX
      ? SecondaryStructureElementLimits.MAX_HELIX_CORE_RESIDUES
      : SecondaryStructureElementLimits.MAX_SHEET_CORE_RESIDUES;
    if (coreComponents.length > maximumCoreResidues) {
      return this.#unsupported(
        SecondaryStructureElementIssueCode.ELEMENT_TOO_LARGE,
        "Secondary-structure element exceeds the bounded movement limit",
        { residueCount: coreComponents.length, maximumCoreResidues, secondaryStructure: target.secondaryStructure },
      );
    }

    const coreComponentIds = new Set(coreComponents.map((component) => component.componentId));
    const boundaryResults = [];
    for (const segment of segments) {
      boundaryResults.push(connectorFromBoundary({ topology, segment, side: "left", coreComponentIds, maxConnectorResidues: this.maxConnectorResidues }));
      boundaryResults.push(connectorFromBoundary({ topology, segment, side: "right", coreComponentIds, maxConnectorResidues: this.maxConnectorResidues }));
    }
    const unsupported = boundaryResults.find((result) => result.kind === "unsupported");
    if (unsupported) return Object.freeze({ status: SecondaryStructureElementStatus.UNSUPPORTED, issue: unsupported.issue });

    const rigidComponentIds = new Set(coreComponentIds);
    for (const result of boundaryResults) {
      for (const componentId of result.rigidComponentIds ?? []) rigidComponentIds.add(componentId);
    }
    const connectors = uniqueConnectors(boundaryResults);
    if (connectors.length > SecondaryStructureElementLimits.MAX_CONNECTORS) {
      return this.#unsupported(
        SecondaryStructureElementIssueCode.CONNECTOR_LIMIT_EXCEEDED,
        "Secondary-structure element has too many independent Loop connectors",
        { connectorCount: connectors.length, maximum: SecondaryStructureElementLimits.MAX_CONNECTORS },
      );
    }

    const connectorComponentIds = new Set(connectors.flatMap((connector) => connector.movableComponentIds));
    const affectedComponents = uniqueRecords([
      ...[...rigidComponentIds].map((componentId) => topology.requireComponent(componentId)),
      ...[...connectorComponentIds].map((componentId) => topology.requireComponent(componentId)),
    ], "componentId");
    const atomRecords = atomRecordsForComponents(topology, affectedComponents);
    const coreAtomRecords = atomRecordsForComponents(
      topology,
      [...rigidComponentIds].map((componentId) => topology.requireComponent(componentId)),
    );
    const rangeIds = segments.map((segment) => segment.range.secondaryStructureId);
    const sourceId = normalizedSourceId(segments[0].range);
    const elementId = sourceId
      ? `${target.secondaryStructure}:${sourceId}`
      : `${target.secondaryStructure}:${rangeIds.join("+")}`;

    return Object.freeze({
      status: SecondaryStructureElementStatus.READY,
      descriptor: descriptor.toJSON(),
      element: Object.freeze({
        elementId,
        type: target.secondaryStructure,
        sourceId,
        rangeIds: Object.freeze(rangeIds),
        segmentCount: segments.length,
        coreResidueCount: coreComponents.length,
        coreComponentIds: Object.freeze(coreComponents.map((component) => component.componentId)),
        rigidComponentIds: Object.freeze([...rigidComponentIds]),
      }),
      targetResidueId: target.componentId,
      segments: Object.freeze(segments.map((segment) => Object.freeze({
        secondaryStructureId: segment.range.secondaryStructureId,
        chainId: segment.chain.chainId,
        startComponentId: segment.componentIds[0],
        endComponentId: segment.componentIds.at(-1),
        componentIds: segment.componentIds,
      }))),
      connectors: Object.freeze(connectors),
      atomIndexes: Uint32Array.from(atomRecords.map((atom) => atom.atomIndex)),
      atomRecords: Object.freeze(atomRecords),
      coreAtomIndexes: Uint32Array.from(coreAtomRecords.map((atom) => atom.atomIndex)),
      coreAtomRecords: Object.freeze(coreAtomRecords),
      issue: null,
    });
  }

  #unsupported(code, message, details = {}) {
    return Object.freeze({
      status: SecondaryStructureElementStatus.UNSUPPORTED,
      issue: freezeIssue(code, message, details),
    });
  }
}
