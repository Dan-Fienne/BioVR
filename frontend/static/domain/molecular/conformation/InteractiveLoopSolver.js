import { CAlphaConstraintChainSolver } from "./CAlphaConstraintChainSolver.js";
import { CovalentGeometryGuard } from "./CovalentGeometryGuard.js";
import { LoopConformationLimits } from "./LoopConformationConstants.js";

function point(x = 0, y = 0, z = 0) { return Object.freeze({ x, y, z }); }
function subtract(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function add(a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
function scale(a, factor) { return { x: a.x * factor, y: a.y * factor, z: a.z * factor }; }
function magnitude(a) { return Math.hypot(a.x, a.y, a.z); }
function normalize(a) { const length = magnitude(a); return length > 1e-12 ? scale(a, 1 / length) : { x: 1, y: 0, z: 0 }; }
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function coordinate(coordinates, atomIndex) {
  const offset = atomIndex * 3;
  return point(coordinates[offset], coordinates[offset + 1], coordinates[offset + 2]);
}

/** Fast bounded C-alpha rope solver for interactive Loop previews. */
export class InteractiveLoopSolver {
  #chainSolver;
  #geometryGuard;

  constructor({
    iterations = 8,
    maxTranslation = LoopConformationLimits.MAX_PREVIEW_TRANSLATION_ANGSTROM,
    chainSolver = null,
    geometryGuard = null,
  } = {}) {
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 64) {
      throw new RangeError("iterations out of range");
    }
    if (!Number.isFinite(maxTranslation) || maxTranslation <= 0) {
      throw new RangeError("maxTranslation must be positive and finite");
    }
    this.iterations = iterations;
    this.maxTranslation = Number(maxTranslation);
    this.#chainSolver = chainSolver ?? new CAlphaConstraintChainSolver({ iterations, bendSmoothing: 0.12 });
    this.#geometryGuard = geometryGuard ?? new CovalentGeometryGuard({
      maximumAbsoluteDeviationAngstrom: LoopConformationLimits.MAX_COVALENT_BOND_DEVIATION_ANGSTROM,
      maximumRelativeDeviation: LoopConformationLimits.MAX_COVALENT_BOND_RELATIVE_DEVIATION,
    });
  }

  createState({ model, region }) {
    const allCoordinates = model.coordinates.snapshot().coordinates;
    const atomIndexes = Uint32Array.from(region.atomIndexes);
    const beforeCoordinates = model.coordinates.getMany(atomIndexes);
    const caPoints = region.movableCaAtomIndexes.map((atomIndex) => coordinate(allCoordinates, atomIndex));
    const leftAnchor = coordinate(allCoordinates, region.anchors.leftCaAtomIndex);
    const rightAnchor = coordinate(allCoordinates, region.anchors.rightCaAtomIndex);
    const chain = [leftAnchor, ...caPoints, rightAnchor];
    const segmentLengths = [];
    for (let index = 0; index + 1 < chain.length; index += 1) {
      segmentLengths.push(magnitude(subtract(chain[index + 1], chain[index])));
    }
    const targetCaWindowIndex = region.movableCaAtomIndexes.findIndex(
      (atomIndex) => atomIndex === region.targetCaAtomIndex,
    );
    if (targetCaWindowIndex < 0) {
      throw new RangeError("Target C-alpha is not part of the movable Loop window");
    }
    return Object.freeze({
      region,
      atomIndexes,
      beforeCoordinates,
      baseAllCoordinates: allCoordinates,
      caPoints: Object.freeze(caPoints),
      segmentLengths: Object.freeze(segmentLengths),
      leftAnchor,
      rightAnchor,
      targetCaWindowIndex,
      targetCaOriginal: caPoints[targetCaWindowIndex],
      covalentGeometry: this.#geometryGuard.prepare(model, atomIndexes),
    });
  }

  update(state, transform) {
    const translation = transform?.translation ?? [0, 0, 0];
    let requestedDelta = {
      x: Number(translation[0] ?? 0),
      y: Number(translation[1] ?? 0),
      z: Number(translation[2] ?? 0),
    };
    if (![requestedDelta.x, requestedDelta.y, requestedDelta.z].every(Number.isFinite)) {
      throw new TypeError("Loop preview translation must be finite");
    }
    const deltaLength = magnitude(requestedDelta);
    if (deltaLength > this.maxTranslation) {
      requestedDelta = scale(normalize(requestedDelta), this.maxTranslation);
    }

    const requested = this.#buildCandidate(state, requestedDelta, 1);
    if (requested.covalentGeometry.valid) return requested;

    let low = 0;
    let high = 1;
    let best = this.#buildCandidate(state, { x: 0, y: 0, z: 0 }, 0);
    for (let step = 0; step < LoopConformationLimits.COVALENT_CLAMP_BINARY_SEARCH_STEPS; step += 1) {
      const factor = (low + high) * 0.5;
      const candidate = this.#buildCandidate(state, scale(requestedDelta, factor), factor);
      if (candidate.covalentGeometry.valid) {
        low = factor;
        best = candidate;
      } else {
        high = factor;
      }
    }
    return best;
  }

  #buildCandidate(state, delta, covalentReachRatio) {
    const desiredTarget = add(state.targetCaOriginal, delta);
    const result = this.#chainSolver.solvePinnedTarget({
      points: [state.leftAnchor, ...state.caPoints, state.rightAnchor],
      segmentLengths: state.segmentLengths,
      targetIndex: state.targetCaWindowIndex + 1,
      targetPosition: desiredTarget,
    });
    const solvedCaPoints = result.points.slice(1, -1);

    const afterCoordinates = new Float64Array(state.beforeCoordinates);
    const caByComponent = new Map();
    for (let index = 0; index < state.region.movableComponentIds.length; index += 1) {
      caByComponent.set(state.region.movableComponentIds[index], {
        before: state.caPoints[index],
        after: solvedCaPoints[index],
      });
    }
    const atomRecords = new Map(
      (state.region.atomRecords ?? []).map((record) => [record.atomIndex, record]),
    );
    state.atomIndexes.forEach((atomIndex, localIndex) => {
      const atom = atomRecords.get(atomIndex);
      const ca = caByComponent.get(atom?.componentId);
      if (!ca) return;
      const atomBefore = coordinate(state.baseAllCoordinates, atomIndex);
      const moved = add(atomBefore, subtract(ca.after, ca.before));
      const offset = localIndex * 3;
      afterCoordinates[offset] = moved.x;
      afterCoordinates[offset + 1] = moved.y;
      afterCoordinates[offset + 2] = moved.z;
    });

    const targetActual = solvedCaPoints[state.targetCaWindowIndex];
    const geometricReachRatio = clamp(
      1 - magnitude(subtract(desiredTarget, targetActual)) / Math.max(1, this.maxTranslation),
      0,
      1,
    );
    const covalentGeometry = this.#geometryGuard.evaluate(state.covalentGeometry, afterCoordinates);
    return Object.freeze({
      atomIndexes: state.atomIndexes,
      afterCoordinates,
      caPoints: Object.freeze(solvedCaPoints.map((value) => point(value.x, value.y, value.z))),
      targetReachRatio: Math.min(covalentReachRatio, geometricReachRatio),
      covalentReachRatio,
      targetErrorAngstrom: magnitude(subtract(desiredTarget, targetActual)),
      covalentGeometry,
    });
  }
}
