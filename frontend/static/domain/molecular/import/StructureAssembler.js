import {
  BondProvenance,
  ComponentType,
  ImportDiagnosticCode,
  PolymerType,
  SecondaryStructureType,
} from "../MolecularConstants.js";
import { StructureImportError } from "../MolecularErrors.js";
import {
  createAtomId,
  createBondId,
  createChainId,
  createModelId,
  createResidueId,
  normalizeIdentifierPart,
} from "../StructureIdentifiers.js";
import { classifyComponent, summarizeChainPolymerType } from "../StructureClassification.js";
import { CoordinateStore } from "../CoordinateStore.js";
import { StructureModel } from "../StructureModel.js";
import { StructureTopology } from "../StructureTopology.js";
import { selectAlternateLocations } from "./ImportUtilities.js";

const COVALENT_RADII = Object.freeze({
  H: 0.31, C: 0.76, N: 0.71, O: 0.66, F: 0.57, P: 1.07, S: 1.05, CL: 1.02,
  BR: 1.2, I: 1.39, B: 0.85, SI: 1.11, SE: 1.2, MG: 1.3, CA: 1.74, MN: 1.39,
  FE: 1.32, CO: 1.26, NI: 1.24, CU: 1.32, ZN: 1.22,
});

function sourceChainIdentity(candidate) {
  return candidate.labelAsymId || candidate.authAsymId || candidate.chainId || "blank";
}

function sourceComponentIdentity(candidate) {
  const sequence = candidate.labelSeqId ?? candidate.authSeqId ?? `generated-${candidate.componentOrdinal}`;
  const insertion = candidate.insertionCode || "";
  const name = candidate.labelCompId || candidate.authCompId || candidate.residueName || "UNK";
  return `${sequence}${insertion}:${name}`;
}

function freezeSourceIdentifiers(candidate) {
  return Object.freeze({
    serial: candidate.serial,
    authAtomId: candidate.authAtomId || "",
    labelAtomId: candidate.labelAtomId || "",
    authCompId: candidate.authCompId || "",
    labelCompId: candidate.labelCompId || "",
    authAsymId: candidate.authAsymId || "",
    labelAsymId: candidate.labelAsymId || "",
    authSeqId: candidate.authSeqId ?? null,
    labelSeqId: candidate.labelSeqId ?? null,
    insertionCode: candidate.insertionCode || "",
    altLoc: candidate.altLoc || "",
    sourceOrdinal: candidate.sourceOrdinal,
  });
}

function squaredDistance(coordinates, atomAIndex, atomBIndex) {
  const a = atomAIndex * 3;
  const b = atomBIndex * 3;
  const dx = coordinates[a] - coordinates[b];
  const dy = coordinates[a + 1] - coordinates[b + 1];
  const dz = coordinates[a + 2] - coordinates[b + 2];
  return dx * dx + dy * dy + dz * dz;
}

function normalizeAtomName(value) {
  return String(value ?? "").trim().toUpperCase().replace(/\*/g, "'");
}

export class StructureAssembler {
  constructor({ documentId, metadata, diagnostics, limits, provenance = {}, inferConservativeBonds = true }) {
    this.documentId = documentId;
    this.metadata = metadata;
    this.diagnostics = diagnostics;
    this.limits = limits;
    this.provenance = provenance;
    this.inferConservativeBonds = inferConservativeBonds;
    this.atomCandidates = [];
    this.bondReferences = [];
    this.componentBondTemplates = [];
    this.secondaryRanges = [];
  }

  addAtomCandidate(candidate) {
    this.atomCandidates.push(candidate);
  }

  addBondReference(reference) {
    this.bondReferences.push(reference);
  }

  addComponentBondTemplate(template) {
    this.componentBondTemplates.push(template);
  }

  addSecondaryRange(range) {
    this.secondaryRanges.push(range);
  }

  buildModels() {
    const modelOrdinals = [...new Set(this.atomCandidates.map((candidate) => candidate.modelOrdinal))].sort((a, b) => a - b);
    if (modelOrdinals.length === 0) {
      this.diagnostics.fatal(ImportDiagnosticCode.MODEL_WITHOUT_ATOMS, "No valid atoms were found in the structure input");
      throw new StructureImportError(
        ImportDiagnosticCode.MODEL_WITHOUT_ATOMS,
        "No valid atoms were found in the structure input",
        this.diagnostics.list(),
      );
    }
    if (modelOrdinals.length > this.limits.maximumModels) {
      this.diagnostics.fatal(ImportDiagnosticCode.RESOURCE_LIMIT_EXCEEDED, "Model count exceeds the configured limit", {
        details: { modelCount: modelOrdinals.length, maximumModels: this.limits.maximumModels },
      });
      throw new StructureImportError(
        ImportDiagnosticCode.RESOURCE_LIMIT_EXCEEDED,
        "Model count exceeds the configured limit",
        this.diagnostics.list(),
      );
    }
    return modelOrdinals.map((modelOrdinal) => this.#buildModel(modelOrdinal));
  }

  #buildModel(modelOrdinal) {
    const modelId = createModelId(this.documentId, modelOrdinal);
    const candidates = selectAlternateLocations(
      this.atomCandidates.filter((candidate) => candidate.modelOrdinal === modelOrdinal),
      this.diagnostics,
    );
    if (candidates.length > this.limits.maximumAtomsPerModel) {
      throw this.#limitError("atom", candidates.length, this.limits.maximumAtomsPerModel, modelOrdinal);
    }

    const chainBuilders = new Map();
    const componentBuilders = new Map();
    const atoms = [];
    const coordinates = new Float64Array(candidates.length * 3);
    const atomIdBySerial = new Map();
    const atomIdByLocator = new Map();
    const seenSourceAtoms = new Set();

    candidates.forEach((candidate, atomIndex) => {
      const chainSourceIdentity = sourceChainIdentity(candidate);
      const chainKey = `${candidate.labelAsymId || ""}|${candidate.authAsymId || ""}|${chainSourceIdentity}|segment:${candidate.segmentOrdinal ?? 1}`;
      let chainBuilder = chainBuilders.get(chainKey);
      if (!chainBuilder) {
        const chainId = createChainId(modelId, chainSourceIdentity, chainBuilders.size + 1);
        chainBuilder = {
          chainId,
          sourceIdentifiers: Object.freeze({
            authAsymId: candidate.authAsymId || "",
            labelAsymId: candidate.labelAsymId || "",
            sourceChainId: candidate.chainId || "",
            segmentOrdinal: candidate.segmentOrdinal ?? 1,
          }),
          componentIds: [],
          atomIds: [],
          components: [],
          sourceOrder: chainBuilders.size,
        };
        chainBuilders.set(chainKey, chainBuilder);
      }

      const componentSourceIdentity = sourceComponentIdentity(candidate);
      const componentKey = `${chainBuilder.chainId}|${candidate.componentKey || componentSourceIdentity}`;
      let componentBuilder = componentBuilders.get(componentKey);
      if (!componentBuilder) {
        const componentId = createResidueId(chainBuilder.chainId, componentSourceIdentity, componentBuilders.size + 1);
        const classification = classifyComponent({
          residueName: candidate.residueName,
          sourceRecordType: candidate.sourceRecordType,
          recordType: candidate.recordType,
          entityPolymerType: candidate.entityPolymerType,
        });
        componentBuilder = {
          componentId,
          chainId: chainBuilder.chainId,
          name: candidate.residueName,
          componentType: classification.componentType,
          polymerType: classification.polymerType,
          classificationConfidence: classification.confidence,
          classificationReason: classification.reason,
          sourceIdentifiers: Object.freeze({
            authCompId: candidate.authCompId || "",
            labelCompId: candidate.labelCompId || "",
            authSeqId: candidate.authSeqId ?? null,
            labelSeqId: candidate.labelSeqId ?? null,
            insertionCode: candidate.insertionCode || "",
            generatedOrdinal: candidate.componentOrdinal,
          }),
          atomIds: [],
          sourceOrder: componentBuilders.size,
          secondaryStructure: SecondaryStructureType.LOOP,
        };
        componentBuilders.set(componentKey, componentBuilder);
        chainBuilder.componentIds.push(componentId);
        chainBuilder.components.push(componentBuilder);
      }

      const sourceIdentity = `${candidate.labelAtomId || candidate.authAtomId || candidate.atomName}:${candidate.altLoc || "blank"}`;
      const sourceUniquenessKey = `${componentBuilder.componentId}|${sourceIdentity}|${candidate.serial ?? ""}`;
      if (seenSourceAtoms.has(sourceUniquenessKey)) {
        this.diagnostics.warning(ImportDiagnosticCode.DUPLICATE_SOURCE_ATOM, "Duplicate source atom identity was preserved with a stable source ordinal", {
          lineNumber: candidate.lineNumber,
          recordType: candidate.recordType,
          modelOrdinal,
          details: { sourceIdentity, serial: candidate.serial },
        });
      }
      seenSourceAtoms.add(sourceUniquenessKey);
      const atomId = createAtomId(componentBuilder.componentId, sourceIdentity, candidate.sourceOrdinal);
      const atom = Object.freeze({
        atomId,
        atomIndex,
        componentId: componentBuilder.componentId,
        chainId: chainBuilder.chainId,
        name: candidate.atomName,
        normalizedName: normalizeAtomName(candidate.atomName),
        element: candidate.element,
        formalCharge: candidate.formalCharge || "",
        occupancy: candidate.occupancy,
        bFactor: candidate.bFactor,
        sourceRecordType: candidate.sourceRecordType,
        sourceIdentifiers: freezeSourceIdentifiers(candidate),
        anisotropicDisplacement: candidate.anisotropicDisplacement
          ? Object.freeze({ ...candidate.anisotropicDisplacement })
          : null,
      });
      atoms.push(atom);
      componentBuilder.atomIds.push(atomId);
      chainBuilder.atomIds.push(atomId);
      const coordinateOffset = atomIndex * 3;
      coordinates[coordinateOffset] = candidate.x;
      coordinates[coordinateOffset + 1] = candidate.y;
      coordinates[coordinateOffset + 2] = candidate.z;
      if (Number.isInteger(candidate.serial)) {
        if (!atomIdBySerial.has(candidate.serial)) atomIdBySerial.set(candidate.serial, []);
        atomIdBySerial.get(candidate.serial).push(atomId);
      }
      for (const locator of this.#candidateLocators(candidate)) atomIdByLocator.set(locator, atomId);
    });

    if (componentBuilders.size > this.limits.maximumComponentsPerModel) {
      throw this.#limitError("component", componentBuilders.size, this.limits.maximumComponentsPerModel, modelOrdinal);
    }
    if (chainBuilders.size > this.limits.maximumChainsPerModel) {
      throw this.#limitError("chain", chainBuilders.size, this.limits.maximumChainsPerModel, modelOrdinal);
    }

    const components = [...componentBuilders.values()].map((builder) => Object.freeze({
      ...builder,
      atomIds: Object.freeze([...builder.atomIds]),
    }));
    const componentById = new Map(components.map((component) => [component.componentId, component]));
    const chains = [...chainBuilders.values()].map((builder) => Object.freeze({
      chainId: builder.chainId,
      sourceIdentifiers: builder.sourceIdentifiers,
      componentIds: Object.freeze([...builder.componentIds]),
      atomIds: Object.freeze([...builder.atomIds]),
      polymerType: summarizeChainPolymerType(builder.components),
      sourceOrder: builder.sourceOrder,
    }));

    const atomById = new Map(atoms.map((atom) => [atom.atomId, atom]));
    const bonds = this.#resolveBonds({
      modelId,
      modelOrdinal,
      atoms,
      atomById,
      atomIdBySerial,
      atomIdByLocator,
      componentById,
      coordinates,
      chains,
    });
    const secondaryStructures = this.#resolveSecondaryStructures({
      modelId,
      modelOrdinal,
      components,
      chains,
    });
    const secondaryTypeByComponent = new Map();
    for (const range of secondaryStructures) {
      for (const componentId of range.componentIds) {
        secondaryTypeByComponent.set(componentId, range.type);
      }
    }
    const finalizedComponents = components.map((component) => Object.freeze({
      ...component,
      secondaryStructure: secondaryTypeByComponent.get(component.componentId) ?? SecondaryStructureType.LOOP,
    }));

    const topology = new StructureTopology({
      topologyId: `${modelId}:topology:1`,
      atoms,
      components: finalizedComponents,
      chains,
      bonds,
      secondaryStructures,
    });
    return new StructureModel({
      modelId,
      documentId: this.documentId,
      modelOrdinal,
      topology,
      coordinates: new CoordinateStore(modelId, coordinates),
      metadata: this.metadata,
      provenance: Object.freeze({
        ...this.provenance,
        sourceModelNumber: candidates[0]?.sourceModelNumber ?? modelOrdinal,
      }),
    });
  }

  #candidateLocators(candidate) {
    const atomNames = new Set([
      candidate.authAtomId,
      candidate.labelAtomId,
      candidate.atomName,
    ].filter(Boolean).map(normalizeIdentifierPart));
    const chains = new Set([
      candidate.authAsymId,
      candidate.labelAsymId,
      candidate.chainId,
    ].filter((value) => value != null).map((value) => normalizeIdentifierPart(value || "blank")));
    const sequences = new Set([
      candidate.authSeqId,
      candidate.labelSeqId,
    ].filter((value) => value != null).map(String));
    const insertion = normalizeIdentifierPart(candidate.insertionCode || "blank");
    const locators = [];
    for (const chain of chains) {
      for (const sequence of sequences) {
        for (const atomName of atomNames) {
          locators.push(`${candidate.modelOrdinal}|${chain}|${sequence}|${insertion}|${atomName}`);
        }
      }
    }
    return locators;
  }

  #resolveBonds(context) {
    const bonds = [];
    const seenPairs = new Set();
    const addBond = (atomAId, atomBId, provenance, order = 1, source = {}) => {
      if (!atomAId || !atomBId) return false;
      if (atomAId === atomBId) {
        this.diagnostics.warning(ImportDiagnosticCode.SELF_BOND, "Self bond was ignored", {
          modelOrdinal: context.modelOrdinal,
          details: { atomId: atomAId, provenance },
        });
        return false;
      }
      const [lower, upper] = [atomAId, atomBId].sort();
      const pair = `${lower}|${upper}`;
      if (seenPairs.has(pair)) {
        if ([BondProvenance.PDB_CONECT, BondProvenance.PDB_LINK, BondProvenance.PDB_SSBOND, BondProvenance.MMCIF_STRUCT_CONN, BondProvenance.MMCIF_CHEM_COMP_BOND].includes(provenance)) {
          this.diagnostics.info(ImportDiagnosticCode.DUPLICATE_BOND, "Duplicate explicit bond was deduplicated", {
            modelOrdinal: context.modelOrdinal,
            details: { atomAId: lower, atomBId: upper, provenance },
          });
        }
        return false;
      }
      if (bonds.length >= this.limits.maximumBondsPerModel) {
        throw this.#limitError("bond", bonds.length + 1, this.limits.maximumBondsPerModel, context.modelOrdinal);
      }
      seenPairs.add(pair);
      bonds.push(Object.freeze({
        bondId: createBondId(context.modelId, lower, upper),
        atomAId: lower,
        atomBId: upper,
        order: Number.isFinite(order) && order > 0 ? Number(order) : 1,
        provenance,
        source: Object.freeze({ ...source }),
      }));
      return true;
    };

    for (const reference of this.bondReferences.filter((item) => item.modelOrdinal === context.modelOrdinal || item.modelOrdinal == null)) {
      const left = this.#resolveAtomReference(reference.left, context);
      const right = this.#resolveAtomReference(reference.right, context);
      if (!left || !right) {
        this.diagnostics.warning(ImportDiagnosticCode.UNRESOLVED_BOND, "Explicit bond reference could not be resolved", {
          lineNumber: reference.lineNumber,
          recordType: reference.recordType,
          modelOrdinal: context.modelOrdinal,
          details: { left: reference.left, right: reference.right, provenance: reference.provenance },
        });
        continue;
      }
      addBond(left, right, reference.provenance, reference.order, {
        lineNumber: reference.lineNumber ?? null,
        recordType: reference.recordType ?? "",
      });
    }

    this.#addComponentTemplateBonds(context, addBond);
    this.#addPolymerBackboneBonds(context, addBond);
    if (this.inferConservativeBonds) this.#addIntraComponentBonds(context, addBond);
    return bonds;
  }

  #resolveAtomReference(reference, context) {
    if (!reference) return null;
    if (Number.isInteger(reference.serial)) {
      const matches = context.atomIdBySerial.get(reference.serial) ?? [];
      return matches.length === 1 ? matches[0] : null;
    }
    const chainValues = [reference.authAsymId, reference.labelAsymId, reference.chainId]
      .filter((value) => value != null)
      .map((value) => normalizeIdentifierPart(value || "blank"));
    const sequenceValues = [reference.authSeqId, reference.labelSeqId, reference.sequence]
      .filter((value) => value != null)
      .map(String);
    const atomValues = [reference.authAtomId, reference.labelAtomId, reference.atomName]
      .filter(Boolean)
      .map(normalizeIdentifierPart);
    const insertion = normalizeIdentifierPart(reference.insertionCode || "blank");
    for (const chain of chainValues) {
      for (const sequence of sequenceValues) {
        for (const atomName of atomValues) {
          const match = context.atomIdByLocator.get(`${context.modelOrdinal}|${chain}|${sequence}|${insertion}|${atomName}`);
          if (match) return match;
        }
      }
    }
    return null;
  }


  #addComponentTemplateBonds(context, addBond) {
    if (this.componentBondTemplates.length === 0) return;
    const atomsByComponentAndName = new Map();
    const componentsByName = new Map();
    for (const atom of context.atoms) {
      atomsByComponentAndName.set(`${atom.componentId}|${atom.normalizedName}`, atom.atomId);
    }
    for (const component of context.componentById.values()) {
      const name = component.name.toUpperCase();
      if (!componentsByName.has(name)) componentsByName.set(name, []);
      componentsByName.get(name).push(component);
    }

    let skippedReferences = 0;
    const affectedComponents = new Set();
    const affectedTemplates = new Set();
    for (const template of this.componentBondTemplates) {
      const expectedName = String(template.componentName || "").toUpperCase();
      const matchingComponents = componentsByName.get(expectedName) ?? [];
      for (const component of matchingComponents) {
        const atomAId = atomsByComponentAndName.get(
          `${component.componentId}|${normalizeAtomName(template.atomAName)}`,
        );
        const atomBId = atomsByComponentAndName.get(
          `${component.componentId}|${normalizeAtomName(template.atomBName)}`,
        );
        if (!atomAId || !atomBId) {
          // chem_comp_bond describes a complete chemical component dictionary.
          // Coordinate models commonly omit hydrogens or unresolved atoms, so
          // absence is expected and must not flood diagnostics as an error.
          skippedReferences += 1;
          affectedComponents.add(component.componentId);
          affectedTemplates.add(
            `${expectedName}|${normalizeAtomName(template.atomAName)}|${normalizeAtomName(template.atomBName)}`,
          );
          continue;
        }
        addBond(
          atomAId,
          atomBId,
          BondProvenance.MMCIF_CHEM_COMP_BOND,
          template.order,
          { lineNumber: template.lineNumber ?? null, recordType: "chem_comp_bond" },
        );
      }
    }
    if (skippedReferences > 0) {
      this.diagnostics.info(
        ImportDiagnosticCode.PARTIAL_COMPONENT_TEMPLATE,
        "Chemical component template bonds for atoms absent from this coordinate model were skipped",
        {
          recordType: "chem_comp_bond",
          modelOrdinal: context.modelOrdinal,
          details: {
            skippedReferences,
            affectedComponents: affectedComponents.size,
            affectedTemplates: affectedTemplates.size,
          },
        },
      );
    }
  }

  #addPolymerBackboneBonds(context, addBond) {
    const atomByComponentAndName = new Map();
    for (const atom of context.atoms) {
      atomByComponentAndName.set(`${atom.componentId}|${atom.normalizedName}`, atom.atomId);
    }
    const componentById = context.componentById;
    for (const chain of context.chains) {
      for (let index = 1; index < chain.componentIds.length; index += 1) {
        const previous = componentById.get(chain.componentIds[index - 1]);
        const current = componentById.get(chain.componentIds[index]);
        if (!previous || !current) continue;
        if (chain.polymerType === PolymerType.PROTEIN) {
          addBond(
            atomByComponentAndName.get(`${previous.componentId}|C`),
            atomByComponentAndName.get(`${current.componentId}|N`),
            BondProvenance.POLYMER_TEMPLATE,
          );
        } else if ([PolymerType.DNA, PolymerType.RNA, PolymerType.DNA_RNA_HYBRID].includes(chain.polymerType)) {
          const previousO3 = atomByComponentAndName.get(`${previous.componentId}|O3'`)
            ?? atomByComponentAndName.get(`${previous.componentId}|O3*`);
          addBond(
            previousO3,
            atomByComponentAndName.get(`${current.componentId}|P`),
            BondProvenance.POLYMER_TEMPLATE,
          );
        }
      }
    }
  }

  #addIntraComponentBonds(context, addBond) {
    const atomsByComponent = new Map();
    for (const atom of context.atoms) {
      if (!atomsByComponent.has(atom.componentId)) atomsByComponent.set(atom.componentId, []);
      atomsByComponent.get(atom.componentId).push(atom);
    }
    for (const atoms of atomsByComponent.values()) {
      if (atoms.length > 512) continue;
      for (let leftIndex = 0; leftIndex < atoms.length; leftIndex += 1) {
        const left = atoms[leftIndex];
        const leftRadius = COVALENT_RADII[left.element] ?? 0.77;
        for (let rightIndex = leftIndex + 1; rightIndex < atoms.length; rightIndex += 1) {
          const right = atoms[rightIndex];
          if (left.element === "H" && right.element === "H") continue;
          const rightRadius = COVALENT_RADII[right.element] ?? 0.77;
          const maximumDistance = leftRadius + rightRadius + 0.45;
          const minimumDistance = 0.35;
          const distanceSquared = squaredDistance(context.coordinates, left.atomIndex, right.atomIndex);
          if (distanceSquared >= minimumDistance ** 2 && distanceSquared <= maximumDistance ** 2) {
            addBond(left.atomId, right.atomId, BondProvenance.DISTANCE_INFERRED);
          }
        }
      }
    }
  }

  #resolveSecondaryStructures({ modelId, modelOrdinal, components, chains }) {
    const chainsBySource = new Map();
    const registerChain = (value, chain) => {
      if (value == null) return;
      const key = String(value || "blank");
      if (!chainsBySource.has(key)) chainsBySource.set(key, []);
      const candidates = chainsBySource.get(key);
      if (!candidates.some((candidate) => candidate.chainId === chain.chainId)) {
        candidates.push(chain);
      }
    };
    for (const chain of chains) {
      registerChain(chain.sourceIdentifiers.authAsymId, chain);
      registerChain(chain.sourceIdentifiers.labelAsymId, chain);
      registerChain(chain.sourceIdentifiers.sourceChainId, chain);
    }
    const componentById = new Map(components.map((component) => [component.componentId, component]));
    const ranges = [];
    for (const range of this.secondaryRanges.filter(
      (item) => item.modelOrdinal === modelOrdinal || item.modelOrdinal == null,
    )) {
      const candidates = (chainsBySource.get(String(range.chainId || "blank")) ?? [])
        .filter((chain) => chain.polymerType === PolymerType.PROTEIN);
      if (candidates.length === 0) {
        this.diagnostics.warning(
          ImportDiagnosticCode.UNRESOLVED_SECONDARY_STRUCTURE,
          "Secondary structure protein chain could not be resolved",
          {
            lineNumber: range.lineNumber,
            recordType: range.recordType,
            modelOrdinal,
            details: { chainId: range.chainId },
          },
        );
        continue;
      }

      let resolved = false;
      for (const chain of candidates) {
        const matching = [];
        for (const componentId of chain.componentIds) {
          const component = componentById.get(componentId);
          if (!component || component.polymerType !== PolymerType.PROTEIN) continue;
          const sequence = component.sourceIdentifiers.authSeqId
            ?? component.sourceIdentifiers.labelSeqId;
          if (sequence == null) continue;
          const insertion = component.sourceIdentifiers.insertionCode || "";
          if (this.#isWithinRange(
            sequence,
            insertion,
            range.startSequence,
            range.startInsertion,
            range.endSequence,
            range.endInsertion,
          )) {
            matching.push(component.componentId);
          }
        }
        if (matching.length === 0) continue;
        if (ranges.length >= this.limits.maximumSecondaryStructuresPerModel) {
          throw this.#limitError(
            "secondary structure",
            ranges.length + 1,
            this.limits.maximumSecondaryStructuresPerModel,
            modelOrdinal,
          );
        }
        ranges.push(Object.freeze({
          secondaryStructureId: `${modelId}:secondary:${ranges.length + 1}`,
          type: range.type,
          chainId: chain.chainId,
          componentIds: Object.freeze(matching),
          source: Object.freeze({
            recordType: range.recordType,
            lineNumber: range.lineNumber ?? null,
            sourceId: range.sourceId || "",
          }),
        }));
        resolved = true;
      }
      if (!resolved) {
        this.diagnostics.warning(
          ImportDiagnosticCode.UNRESOLVED_SECONDARY_STRUCTURE,
          "Secondary structure range did not match any protein component",
          {
            lineNumber: range.lineNumber,
            recordType: range.recordType,
            modelOrdinal,
            details: {
              chainId: range.chainId,
              start: range.startSequence,
              end: range.endSequence,
            },
          },
        );
      }
    }
    return ranges;
  }

  #isWithinRange(sequence, insertion, startSequence, startInsertion, endSequence, endInsertion) {
    const compare = (leftSequence, leftInsertion, rightSequence, rightInsertion) => {
      const left = Number(leftSequence);
      const right = Number(rightSequence);
      if (left !== right) return left - right;
      return String(leftInsertion || "").localeCompare(String(rightInsertion || ""));
    };
    return compare(sequence, insertion, startSequence, startInsertion) >= 0
      && compare(sequence, insertion, endSequence, endInsertion) <= 0;
  }

  #limitError(kind, actual, maximum, modelOrdinal) {
    this.diagnostics.fatal(ImportDiagnosticCode.RESOURCE_LIMIT_EXCEEDED, `${kind} count exceeds the configured limit`, {
      modelOrdinal,
      details: { kind, actual, maximum },
    });
    return new StructureImportError(
      ImportDiagnosticCode.RESOURCE_LIMIT_EXCEEDED,
      `${kind} count exceeds the configured limit`,
      this.diagnostics.list(),
      { kind, actual, maximum, modelOrdinal },
    );
  }
}
