export class StructureImportLimits {
  constructor({
    maximumInputBytes = 64 * 1024 * 1024,
    maximumLines = 2_000_000,
    maximumLineLength = 16_384,
    maximumTokens = 20_000_000,
    maximumTokenLength = 1_000_000,
    maximumModels = 10_000,
    maximumAtomsPerModel = 2_000_000,
    maximumComponentsPerModel = 1_000_000,
    maximumChainsPerModel = 100_000,
    maximumBondsPerModel = 8_000_000,
    maximumSecondaryStructuresPerModel = 1_000_000,
    maximumDiagnostics = 5_000,
    maximumMetadataCharacters = 2_000_000,
  } = {}) {
    const entries = Object.entries({
      maximumInputBytes,
      maximumLines,
      maximumLineLength,
      maximumTokens,
      maximumTokenLength,
      maximumModels,
      maximumAtomsPerModel,
      maximumComponentsPerModel,
      maximumChainsPerModel,
      maximumBondsPerModel,
      maximumSecondaryStructuresPerModel,
      maximumDiagnostics,
      maximumMetadataCharacters,
    });
    for (const [name, value] of entries) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`${name} must be a positive safe integer`);
      }
      this[name] = value;
    }
    Object.freeze(this);
  }
}
