/**
 * Stable visual policy for the user-approved ProVR Cartoon.
 *
 * Quality profiles change tessellation only.  Molecular dimensions remain fixed
 * across Interactive, Balanced and Presentation so intent/quality changes never
 * alter the scientific meaning or apparent scale of the structure.
 */
export function resolveProVRClassicCartoonStyle(quality) {
  if (!quality || !Number.isFinite(quality.cartoonSamplesPerResidue)) {
    throw new TypeError("Classic Cartoon style requires a RepresentationQualityProfile");
  }
  const requestedSamples = Math.max(4, Math.floor(quality.cartoonSamplesPerResidue));
  const smoothSegment = requestedSamples % 2 ? requestedSamples + 1 : requestedSamples;
  const radialSegments = Math.max(8, Math.floor(quality.cartoonRadialSegments ?? 10));
  const atomSegments = quality.atomSegments ?? { width: 10, height: 7 };

  return Object.freeze({
    smoothSegment,
    smoothCurvature: Number.isFinite(quality.cartoonCurvature) ? quality.cartoonCurvature : 0.82,

    loopRadius: 0.20,
    loopRadialSegments: radialSegments,

    // Preserve the existing broad, flat elliptical helix visual language.
    helixEllipseRadius: 0.21,
    helixEllipseWidthMultiple: 5.0,
    helixEllipseSegments: Math.max(12, radialSegments),

    // Preserve the existing beta-arrow proportions while using hard face normals.
    sheetBodyWidth: 2.0,
    sheetThickness: 0.4,
    sheetArrowBaseWidth: 3.6,
    sheetArrowTipWidth: 0.4,
    sheetArrowHeight: 0.4,

    endpointBridgeEnabled: true,
    secondaryBoundaryTubeEnabled: true,
    secondaryBoundaryTubeRadiusScale: 1.0,

    isolatedResidueWidthSegments: Math.max(8, Math.floor(atomSegments.width ?? 10)),
    isolatedResidueHeightSegments: Math.max(6, Math.floor(atomSegments.height ?? 7)),
  });
}
