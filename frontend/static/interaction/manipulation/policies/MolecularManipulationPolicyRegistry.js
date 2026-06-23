import { SecondaryStructureType } from "../../../domain/molecular/MolecularConstants.js";
import { MolecularCoordinateTargetKind } from "../../../domain/molecular/MolecularCoordinateTargetKind.js";
import { SecondaryStructureElementResolver } from "../../../domain/molecular/conformation/SecondaryStructureElementResolver.js";
import { SecondaryStructureElementStatus } from "../../../domain/molecular/conformation/SecondaryStructureElementConstants.js";
import { ProjectError, ProjectErrorCode } from "../../../project/domain/ProjectErrors.js";
import {
  MolecularManipulationIntent,
  normalizeMolecularManipulationIntent,
} from "../MolecularManipulationIntent.js";
import { RigidTargetManipulationPolicy } from "./RigidTargetManipulationPolicy.js";
import { LoopConformationManipulationPolicy } from "./LoopConformationManipulationPolicy.js";
import { SecondaryStructureElementMovePolicy } from "./SecondaryStructureElementMovePolicy.js";

/** Chooses one shared manipulation policy from target semantics and explicit user intent. */
export class MolecularManipulationPolicyRegistry {
  #workspace;
  #rigid;
  #loop;
  #elementResolver;
  #elementMove;

  constructor({ workspace }) {
    if (!workspace) throw new TypeError("MolecularManipulationPolicyRegistry requires MolecularWorkspace");
    this.#workspace = workspace;
    this.#rigid = new RigidTargetManipulationPolicy();
    this.#loop = new LoopConformationManipulationPolicy({ workspace });
    this.#elementResolver = new SecondaryStructureElementResolver();
    this.#elementMove = new SecondaryStructureElementMovePolicy({
      workspace,
      resolver: this.#elementResolver,
    });
  }

  select({ descriptor, intent = null }) {
    const requestedIntent = normalizeMolecularManipulationIntent(intent, { allowNull: true });
    if (
      descriptor.kind === MolecularCoordinateTargetKind.STRUCTURE
      || descriptor.kind === MolecularCoordinateTargetKind.CHAIN
    ) {
      const resolvedIntent = requestedIntent ?? MolecularManipulationIntent.DIRECT;
      if (resolvedIntent !== MolecularManipulationIntent.DIRECT) {
        throw this.#unsupportedIntent(descriptor, resolvedIntent, [MolecularManipulationIntent.DIRECT]);
      }
      return Object.freeze({ policy: this.#rigid, intent: resolvedIntent, policyContext: null });
    }

    if (descriptor.kind !== MolecularCoordinateTargetKind.RESIDUE) return null;
    const model = this.#workspace.requireModel(descriptor.modelId);
    const component = model.topology.requireComponent(descriptor.entityId);
    if (component.secondaryStructure === SecondaryStructureType.LOOP) {
      const resolvedIntent = requestedIntent ?? MolecularManipulationIntent.RESHAPE_LOCAL_CONFORMATION;
      if (resolvedIntent !== MolecularManipulationIntent.RESHAPE_LOCAL_CONFORMATION) {
        throw this.#unsupportedIntent(
          descriptor,
          resolvedIntent,
          [MolecularManipulationIntent.RESHAPE_LOCAL_CONFORMATION],
        );
      }
      return Object.freeze({ policy: this.#loop, intent: resolvedIntent, policyContext: null });
    }

    if (
      component.secondaryStructure === SecondaryStructureType.HELIX
      || component.secondaryStructure === SecondaryStructureType.SHEET
    ) {
      if (requestedIntent == null) {
        throw new ProjectError(
          ProjectErrorCode.MANIPULATION_INTENT_REQUIRED,
          "Helix and Sheet residues require an explicit move-or-reshape intent",
          {
            target: descriptor.toJSON(),
            secondaryStructure: component.secondaryStructure,
            allowedIntents: Object.freeze([
              MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT,
              MolecularManipulationIntent.RESHAPE_SECONDARY_STRUCTURE_ELEMENT,
            ]),
          },
        );
      }
      if (requestedIntent === MolecularManipulationIntent.RESHAPE_SECONDARY_STRUCTURE_ELEMENT) {
        throw new ProjectError(
          ProjectErrorCode.MANIPULATION_INTENT_UNSUPPORTED,
          "Helix and Sheet reshaping is not enabled in this release",
          {
            target: descriptor.toJSON(),
            secondaryStructure: component.secondaryStructure,
            intent: requestedIntent,
            enabledIntent: MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT,
          },
        );
      }
      if (requestedIntent !== MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT) {
        throw this.#unsupportedIntent(
          descriptor,
          requestedIntent,
          [MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT],
        );
      }
      const policyContext = this.#elementResolver.resolve(model, descriptor);
      if (policyContext.status !== SecondaryStructureElementStatus.READY) {
        throw new ProjectError(
          ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED,
          policyContext.issue?.message ?? "Secondary-structure element cannot be moved",
          { target: descriptor.toJSON(), issue: policyContext.issue ?? null },
        );
      }
      return Object.freeze({ policy: this.#elementMove, intent: requestedIntent, policyContext });
    }

    return null;
  }

  #unsupportedIntent(descriptor, intent, allowedIntents) {
    return new ProjectError(
      ProjectErrorCode.MANIPULATION_INTENT_UNSUPPORTED,
      "The requested manipulation intent is not valid for this molecular target",
      { target: descriptor.toJSON(), intent, allowedIntents: Object.freeze(allowedIntents) },
    );
  }
}
