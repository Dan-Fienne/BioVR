import { RigidTransform3D } from "../RigidTransform3D.js";
import { CAlphaConstraintChainSolver } from "./CAlphaConstraintChainSolver.js";
import { CovalentGeometryGuard } from "./CovalentGeometryGuard.js";
import { SecondaryStructureElementLimits } from "./SecondaryStructureElementConstants.js";

function pointFromCoordinates(coordinates, atomIndex) {
  const offset = atomIndex * 3;
  return Object.freeze({
    x: coordinates[offset],
    y: coordinates[offset + 1],
    z: coordinates[offset + 2],
  });
}

function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
function subtract(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function add(a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }

function segmentLengths(points) {
  const lengths = [];
  for (let index = 0; index + 1 < points.length; index += 1) {
    lengths.push(distance(points[index], points[index + 1]));
  }
  return Object.freeze(lengths);
}

/**
 * Produces one scientifically bounded coordinate candidate for moving a Helix
 * or connected Sheet core.
 *
 * The secondary-structure core remains rigid. Bounded Loop connectors absorb
 * movement through the shared C-alpha chain primitive, while one shared
 * covalent-geometry guard limits the effective transform before any candidate
 * can reach ProjectSession. The solver therefore never treats visual
 * reachability as sufficient scientific validity.
 */
export class SecondaryStructureElementMoveSolver {
  #chainSolver;
  #geometryGuard;

  constructor({ chainSolver = null, geometryGuard = null } = {}) {
    this.#chainSolver = chainSolver ?? new CAlphaConstraintChainSolver({ iterations: 12, bendSmoothing: 0.1 });
    this.#geometryGuard = geometryGuard ?? new CovalentGeometryGuard({
      maximumAbsoluteDeviationAngstrom: SecondaryStructureElementLimits.MAX_COVALENT_BOND_DEVIATION_ANGSTROM,
      maximumRelativeDeviation: SecondaryStructureElementLimits.MAX_COVALENT_BOND_RELATIVE_DEVIATION,
    });
  }

  createState({ model, context }) {
    const allCoordinates = model.coordinates.snapshot().coordinates;
    const atomIndexes = Uint32Array.from(context.atomIndexes);
    const beforeCoordinates = model.coordinates.getMany(atomIndexes);
    const atomsByComponentId = new Map();
    for (const atom of context.atomRecords) {
      if (!atomsByComponentId.has(atom.componentId)) atomsByComponentId.set(atom.componentId, []);
      atomsByComponentId.get(atom.componentId).push(atom);
    }
    const rigidAtomIndexSet = new Set(context.coreAtomIndexes);
    const connectorStates = context.connectors.map((connector) => {
      const points = [
        pointFromCoordinates(allCoordinates, connector.fixedAnchorCaAtomIndex),
        ...connector.movableCaAtomIndexes.map((atomIndex) => pointFromCoordinates(allCoordinates, atomIndex)),
        pointFromCoordinates(allCoordinates, connector.movingAnchorCaAtomIndex),
      ];
      return Object.freeze({
        connector,
        points: Object.freeze(points),
        segmentLengths: segmentLengths(points),
        fixedAnchor: points[0],
        movingAnchor: points.at(-1),
      });
    });
    return Object.freeze({
      context,
      atomIndexes,
      beforeCoordinates,
      allCoordinates,
      atomsByComponentId,
      rigidAtomIndexSet,
      connectorStates: Object.freeze(connectorStates),
      covalentGeometry: this.#geometryGuard.prepare(model, atomIndexes),
    });
  }

  update(state, transformValue) {
    const requestedTransform = RigidTransform3D.from(transformValue);
    const solution = this.#maximumValidSolution(state, requestedTransform);
    return Object.freeze({
      atomIndexes: state.atomIndexes,
      afterCoordinates: solution.afterCoordinates,
      requestedTransform,
      effectiveTransform: solution.effectiveTransform,
      elementReachRatio: solution.factor,
      connectorMetrics: solution.connectorMetrics,
      covalentGeometry: solution.covalentGeometry,
    });
  }

  #maximumValidSolution(state, requestedTransform) {
    const requested = this.#tryBuildCandidate(state, requestedTransform, 1);
    if (requested?.covalentGeometry.valid) return requested;

    let low = 0;
    let high = 1;
    let best = this.#buildCandidate(state, RigidTransform3D.identity(), 0);
    for (let step = 0; step < SecondaryStructureElementLimits.REACHABILITY_BINARY_SEARCH_STEPS; step += 1) {
      const factor = (low + high) * 0.5;
      const transform = RigidTransform3D.interpolate(RigidTransform3D.identity(), requestedTransform, factor);
      const candidate = this.#tryBuildCandidate(state, transform, factor);
      if (candidate?.covalentGeometry.valid) {
        low = factor;
        best = candidate;
      } else {
        high = factor;
      }
    }
    return best;
  }

  #tryBuildCandidate(state, effectiveTransform, factor) {
    try {
      return this.#buildCandidate(state, effectiveTransform, factor);
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }

  #buildCandidate(state, effectiveTransform, factor) {
    const afterCoordinates = new Float64Array(state.beforeCoordinates);
    const localOffsetByAtomIndex = new Map();
    state.atomIndexes.forEach((atomIndex, localIndex) => localOffsetByAtomIndex.set(atomIndex, localIndex * 3));

    for (const atomIndex of state.rigidAtomIndexSet) {
      const localOffset = localOffsetByAtomIndex.get(atomIndex);
      if (localOffset == null) continue;
      const original = pointFromCoordinates(state.allCoordinates, atomIndex);
      const transformed = effectiveTransform.applyToPoint([original.x, original.y, original.z]);
      afterCoordinates[localOffset] = transformed.x;
      afterCoordinates[localOffset + 1] = transformed.y;
      afterCoordinates[localOffset + 2] = transformed.z;
    }

    const connectorMetrics = [];
    for (const connectorState of state.connectorStates) {
      const transformedMovingAnchor = effectiveTransform.applyToPoint([
        connectorState.movingAnchor.x,
        connectorState.movingAnchor.y,
        connectorState.movingAnchor.z,
      ]);
      const result = this.#chainSolver.solveBetweenAnchors({
        points: connectorState.points,
        segmentLengths: connectorState.segmentLengths,
        startAnchor: connectorState.fixedAnchor,
        endAnchor: transformedMovingAnchor,
      });
      if (!result.reachable) {
        throw new RangeError(`Secondary-structure connector became unreachable: ${connectorState.connector.connectorId}`);
      }
      const solvedMovableCa = result.points.slice(1, -1);
      connectorState.connector.movableComponentIds.forEach((componentId, componentIndex) => {
        const beforeCa = connectorState.points[componentIndex + 1];
        const afterCa = solvedMovableCa[componentIndex];
        const delta = subtract(afterCa, beforeCa);
        for (const atom of state.atomsByComponentId.get(componentId) ?? []) {
          const localOffset = localOffsetByAtomIndex.get(atom.atomIndex);
          if (localOffset == null) continue;
          const original = pointFromCoordinates(state.allCoordinates, atom.atomIndex);
          const moved = add(original, delta);
          afterCoordinates[localOffset] = moved.x;
          afterCoordinates[localOffset + 1] = moved.y;
          afterCoordinates[localOffset + 2] = moved.z;
        }
      });
      connectorMetrics.push(Object.freeze({
        connectorId: connectorState.connector.connectorId,
        residueCount: connectorState.connector.residueCount,
        wasClamped: connectorState.connector.wasClamped,
        closureErrorAngstrom: result.closureError,
        anchorDistanceAngstrom: result.anchorDistance,
        availableLengthAngstrom: result.totalLength,
      }));
    }

    const covalentGeometry = this.#geometryGuard.evaluate(state.covalentGeometry, afterCoordinates);
    return Object.freeze({
      factor,
      effectiveTransform,
      afterCoordinates,
      connectorMetrics: Object.freeze(connectorMetrics),
      covalentGeometry,
    });
  }
}
