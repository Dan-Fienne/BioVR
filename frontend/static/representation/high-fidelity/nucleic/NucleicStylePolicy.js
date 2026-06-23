/**
 * Central visual/geometry policy for the single production nucleic depiction.
 * Dimensions are expressed in Å and quality changes tessellation, not molecular scale.
 */
export class NucleicStylePolicy {
  resolve(qualityProfile) {
    return Object.freeze({
      backboneRadius: qualityProfile.nucleicBackboneRadius,
      backboneRadialSegments: qualityProfile.nucleicBackboneRadialSegments,
      backboneCapSegments: qualityProfile.nucleicBackboneCapSegments,
      samplesPerAnchor: qualityProfile.nucleicSamplesPerAnchor,
      baseThickness: qualityProfile.nucleicBaseThickness,
      baseBevel: qualityProfile.nucleicBaseBevel,
      baseMargin: qualityProfile.nucleicBaseMargin,
      stemRadius: qualityProfile.nucleicStemRadius,
      stemRadialSegments: qualityProfile.nucleicStemRadialSegments,
    });
  }
}

export const NUCLEIC_VISUAL_SIGNATURE = "provr_nucleic_architecture_v2";
