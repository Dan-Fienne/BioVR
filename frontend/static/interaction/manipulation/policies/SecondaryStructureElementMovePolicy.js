import { MolecularCoordinateTargetKind } from "../../../domain/molecular/MolecularCoordinateTargetKind.js";
import { SecondaryStructureElementMoveSolver } from "../../../domain/molecular/conformation/SecondaryStructureElementMoveSolver.js";
import { SecondaryStructureElementResolver } from "../../../domain/molecular/conformation/SecondaryStructureElementResolver.js";
import { SecondaryStructureElementStatus } from "../../../domain/molecular/conformation/SecondaryStructureElementConstants.js";
import { RigidTransform3D } from "../../../domain/molecular/RigidTransform3D.js";
import { ProjectError, ProjectErrorCode } from "../../../project/domain/ProjectErrors.js";
import { MolecularManipulationIntent } from "../MolecularManipulationIntent.js";
import {
  MolecularManipulationOperationKind,
  MolecularManipulationPolicyType,
} from "./MolecularManipulationPolicyType.js";

function typedArrayToList(values) { return Object.freeze(Array.from(values, Number)); }

/** Shared Helix/Sheet element movement policy. Structure-specific data comes from the resolver. */
export class SecondaryStructureElementMovePolicy {
  #workspace;
  #resolver;
  #solver;

  constructor({
    workspace,
    resolver = new SecondaryStructureElementResolver(),
    solver = new SecondaryStructureElementMoveSolver(),
  }) {
    if (!workspace) throw new TypeError("SecondaryStructureElementMovePolicy requires MolecularWorkspace");
    this.#workspace = workspace;
    this.#resolver = resolver;
    this.#solver = solver;
  }

  get policyType() { return MolecularManipulationPolicyType.SECONDARY_STRUCTURE_ELEMENT_MOVE; }

  begin({ descriptor, resolvedTarget, inputPose, intent, policyContext = null }) {
    if (descriptor.kind !== MolecularCoordinateTargetKind.RESIDUE) {
      throw new ProjectError(
        ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED,
        "Secondary-structure element movement requires a Residue target",
        { target: descriptor.toJSON() },
      );
    }
    if (intent !== MolecularManipulationIntent.MOVE_SECONDARY_STRUCTURE_ELEMENT) {
      throw new ProjectError(
        ProjectErrorCode.MANIPULATION_INTENT_UNSUPPORTED,
        "Secondary-structure element movement requires the move-element intent",
        { target: descriptor.toJSON(), intent },
      );
    }
    const model = this.#workspace.requireModel(descriptor.modelId);
    const context = policyContext ?? this.#resolver.resolve(model, descriptor);
    if (context.status !== SecondaryStructureElementStatus.READY) {
      throw new ProjectError(
        ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED,
        context.issue?.message ?? "Secondary-structure element cannot be moved",
        { target: descriptor.toJSON(), issue: context.issue ?? null },
      );
    }
    const solverState = this.#solver.createState({ model, context });
    return Object.freeze({
      policyType: this.policyType,
      operationKind: MolecularManipulationOperationKind.COORDINATE_CANDIDATE,
      resolvedTarget,
      context,
      solverState,
      intent,
      startPoseInverse: RigidTransform3D.from(inputPose).inverse(),
      currentTransform: RigidTransform3D.identity(),
      candidate: Object.freeze({
        atomIndexes: solverState.atomIndexes,
        afterCoordinates: solverState.beforeCoordinates,
        requestedTransform: RigidTransform3D.identity(),
        effectiveTransform: RigidTransform3D.identity(),
        elementReachRatio: 1,
        connectorMetrics: Object.freeze([]),
        covalentGeometry: null,
      }),
    });
  }

  updateFromInputPose(state, inputPose) {
    const currentPose = RigidTransform3D.from(inputPose);
    return this.updateTransform(state, currentPose.multiply(state.startPoseInverse));
  }

  updateTransform(state, transformValue) {
    const transform = RigidTransform3D.from(transformValue);
    const candidate = this.#solver.update(state.solverState, transform);
    return Object.freeze({ ...state, currentTransform: transform, candidate });
  }

  preview(state) {
    return Object.freeze({
      kind: MolecularManipulationOperationKind.COORDINATE_CANDIDATE,
      policyType: this.policyType,
      intent: state.intent,
      target: state.resolvedTarget.toProjectionTarget(),
      affectedAtomIndexes: state.candidate.atomIndexes,
      afterCoordinates: state.candidate.afterCoordinates,
      previewDescriptor: this.previewDescriptor(state),
    });
  }

  payload(state) {
    return Object.freeze({
      strategy: this.policyType,
      intent: state.intent,
      target: state.resolvedTarget.descriptor.toJSON(),
      transform: state.candidate.effectiveTransform.toJSON(),
      coordinateChange: Object.freeze({
        atomIndexes: typedArrayToList(state.candidate.atomIndexes),
        afterCoordinates: typedArrayToList(state.candidate.afterCoordinates),
      }),
      secondaryStructure: Object.freeze({
        policyVersion: 1,
        targetResidueId: state.context.targetResidueId,
        element: state.context.element,
        segments: state.context.segments,
        connectors: Object.freeze(state.context.connectors.map((connector) => Object.freeze({
          connectorId: connector.connectorId,
          chainId: connector.chainId,
          side: connector.side,
          residueCount: connector.residueCount,
          wasClamped: connector.wasClamped,
          fixedAnchorComponentId: connector.fixedAnchorComponentId,
          movingAnchorComponentId: connector.movingAnchorComponentId,
        }))),
        elementReachRatio: state.candidate.elementReachRatio,
        connectorMetrics: state.candidate.connectorMetrics,
        covalentGeometry: state.candidate.covalentGeometry,
      }),
    });
  }

  previewDescriptor(state) {
    return Object.freeze({
      policyType: this.policyType,
      intent: state.intent,
      targetResidueId: state.context.targetResidueId,
      element: state.context.element,
      segments: state.context.segments,
      connectorCount: state.context.connectors.length,
      elementReachRatio: state.candidate.elementReachRatio,
      connectorMetrics: state.candidate.connectorMetrics,
      covalentGeometry: state.candidate.covalentGeometry,
    });
  }
}
