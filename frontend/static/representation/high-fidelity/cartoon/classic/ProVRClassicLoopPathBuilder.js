/**
 * Loop-frame planning for the approved legacy ProVR Cartoon.
 *
 * Loops are slices of the one continuous chain frame field.  They overlap one
 * residue into adjacent secondary structures exactly as the legacy/Web3DMol
 * cartoon does, then receive a rotation-minimising twist correction.
 */
import { SecondaryStructureType as SSEType } from "../../../../domain/molecular/MolecularConstants.js";
import {
  sliceBackboneFrames,
  stabilizeLoopFrames,
} from "./ProVRClassicBackboneFrameBuilder.js";

function isSecondary(sse) {
  return sse === SSEType.HELIX || sse === SSEType.SHEET;
}

export function buildEndpointAwareLoopFrames({
  chain,
  segment,
  segmentIndex,
  style,
  chainFrames,
} = {}) {
  if (!segment || !Array.isArray(chainFrames) || chainFrames.length === 0) {
    return Object.freeze({ frames: Object.freeze([]), meta: Object.freeze({ endpointAware: false }) });
  }

  const left = chain?.segments?.[segmentIndex - 1] ?? null;
  const right = chain?.segments?.[segmentIndex + 1] ?? null;
  const padStart = isSecondary(left?.sse) ? 1 : 0;
  const padEnd = isSecondary(right?.sse) ? 1 : 0;
  const sliced = sliceBackboneFrames(
    chainFrames,
    segment.startIndex,
    segment.endIndex,
    style.smoothSegment,
    { padStart, padEnd },
  );
  const frames = stabilizeLoopFrames(sliced);

  return Object.freeze({
    frames,
    meta: Object.freeze({
      endpointAware: Boolean(padStart || padEnd),
      mode: "continuous-chain-frame-loop-overlap",
      startUsesSecondaryEndpoint: Boolean(padStart),
      endUsesSecondaryEndpoint: Boolean(padEnd),
      startBoundarySSE: padStart ? left.sse : null,
      endBoundarySSE: padEnd ? right.sse : null,
      loopResidueAnchorCount: segment.points?.length ?? 0,
      usesAllLoopResidueAnchors: true,
      separateConnectorMeshes: false,
      twistPolicy: "rotation_minimising_frame",
    }),
  });
}
