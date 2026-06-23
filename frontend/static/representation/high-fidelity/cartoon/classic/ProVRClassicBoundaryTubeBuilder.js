/**
 * Creates the legacy visual loop used when HELIX and SHEET touch without an
 * explicit loop residue.  The tube is a shared-frame slice, not an independently
 * fitted connector, so tangent and normal continuity remain chain-global.
 */
import { SecondaryStructureType as SSEType } from "../../../../domain/molecular/MolecularConstants.js";
import {
  sliceBackboneFrames,
  stabilizeLoopFrames,
} from "./ProVRClassicBackboneFrameBuilder.js";

function isSecondary(sse) {
  return sse === SSEType.HELIX || sse === SSEType.SHEET;
}

export function buildSecondaryBoundaryTubeFrames({
  leftRecord,
  rightRecord,
  style,
  chainFrames,
} = {}) {
  if (!style?.secondaryBoundaryTubeEnabled) {
    return Object.freeze({ frames: Object.freeze([]), meta: Object.freeze({ enabled: false }) });
  }
  if (!isSecondary(leftRecord?.sse) || !isSecondary(rightRecord?.sse)) {
    return Object.freeze({ frames: Object.freeze([]), meta: Object.freeze({ enabled: false }) });
  }
  if (leftRecord?.chain?.chainId !== rightRecord?.chain?.chainId) {
    return Object.freeze({ frames: Object.freeze([]), meta: Object.freeze({ enabled: false }) });
  }
  if (!Array.isArray(chainFrames) || chainFrames.length === 0) {
    return Object.freeze({ frames: Object.freeze([]), meta: Object.freeze({ enabled: false }) });
  }

  const startIndex = leftRecord.segment.endIndex;
  const endIndex = rightRecord.segment.startIndex;
  if (!Number.isInteger(startIndex) || !Number.isInteger(endIndex) || endIndex < startIndex) {
    return Object.freeze({ frames: Object.freeze([]), meta: Object.freeze({ enabled: false }) });
  }

  const frames = stabilizeLoopFrames(sliceBackboneFrames(
    chainFrames,
    startIndex,
    endIndex,
    style.smoothSegment,
  ));
  return Object.freeze({
    frames,
    meta: Object.freeze({
      enabled: frames.length >= 2,
      mode: "continuous-chain-sse-boundary-loop",
      leftSSE: leftRecord.sse,
      rightSSE: rightRecord.sse,
      leftSegmentIndex: leftRecord.segmentIndex,
      rightSegmentIndex: rightRecord.segmentIndex,
      sampleCount: frames.length,
      twistPolicy: "rotation_minimising_frame",
    }),
  });
}
