import { MolecularCoordinateTargetResolver } from "../../../domain/molecular/MolecularCoordinateTargetResolver.js";
import { MolecularCoordinateTargetKind } from "../../../domain/molecular/MolecularCoordinateTargetKind.js";
import { LoopRegionResolver } from "../../../domain/molecular/conformation/LoopRegionResolver.js";
import { InteractiveLoopSolver } from "../../../domain/molecular/conformation/InteractiveLoopSolver.js";
import { LoopConformationStatus } from "../../../domain/molecular/conformation/LoopConformationConstants.js";
import { RigidTransform3D } from "../../../domain/molecular/RigidTransform3D.js";
import { ProjectError, ProjectErrorCode } from "../../../project/domain/ProjectErrors.js";
import { MolecularManipulationOperationKind, MolecularManipulationPolicyType } from "./MolecularManipulationPolicyType.js";

function typedArrayToList(values) { return Object.freeze(Array.from(values, Number)); }

/** Structure-aware first-stage Loop residue manipulation policy. */
export class LoopConformationManipulationPolicy {
  #workspace;
  #regionResolver;
  #targetResolver;
  #solver;

  constructor({ workspace, regionResolver = new LoopRegionResolver(), solver = new InteractiveLoopSolver() }) {
    if (!workspace) throw new TypeError("LoopConformationManipulationPolicy requires MolecularWorkspace");
    this.#workspace = workspace;
    this.#regionResolver = regionResolver;
    this.#targetResolver = new MolecularCoordinateTargetResolver({ workspace });
    this.#solver = solver;
  }

  get policyType() { return MolecularManipulationPolicyType.LOOP_CONFORMATION; }

  begin({ descriptor, resolvedTarget, inputPose, intent }) {
    if (descriptor.kind !== MolecularCoordinateTargetKind.RESIDUE) {
      throw new ProjectError(ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED, "Loop conformation requires a residue target", { target: descriptor.toJSON() });
    }
    const model = this.#workspace.requireModel(descriptor.modelId);
    const region = this.#regionResolver.resolve(model, descriptor);
    if (region.status !== LoopConformationStatus.READY) {
      throw new ProjectError(
        ProjectErrorCode.MANIPULATION_TARGET_UNSUPPORTED,
        region.issue?.message ?? "Residue cannot use Loop conformation manipulation",
        { target: descriptor.toJSON(), issue: region.issue ?? null },
      );
    }
    const affectedTarget = this.#targetResolver.resolve({
      kind: descriptor.kind,
      instanceId: descriptor.instanceId,
      modelId: descriptor.modelId,
      entityId: descriptor.entityId,
    }, { requireManipulationEnabled: false });
    const solverState = this.#solver.createState({ model, region });
    return Object.freeze({
      policyType: this.policyType,
      operationKind: MolecularManipulationOperationKind.COORDINATE_CANDIDATE,
      resolvedTarget,
      affectedTarget,
      intent,
      region,
      solverState,
      startPoseInverse: RigidTransform3D.from(inputPose).inverse(),
      currentTransform: RigidTransform3D.identity(),
      candidate: Object.freeze({
        atomIndexes: solverState.atomIndexes,
        afterCoordinates: solverState.beforeCoordinates,
        targetReachRatio: 1,
        covalentReachRatio: 1,
        covalentGeometry: null,
      }),
    });
  }

  updateFromInputPose(state, inputPose) {
    const currentPose = RigidTransform3D.from(inputPose);
    return this.updateTransform(state, currentPose.multiply(state.startPoseInverse));
  }

  updateTransform(state, transform) {
    const normalized = RigidTransform3D.from(transform);
    const candidate = this.#solver.update(state.solverState, normalized.toJSON());
    return Object.freeze({ ...state, currentTransform: normalized, candidate });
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
      coordinateChange: Object.freeze({
        atomIndexes: typedArrayToList(state.candidate.atomIndexes),
        afterCoordinates: typedArrayToList(state.candidate.afterCoordinates),
      }),
      conformation: Object.freeze({
        policyVersion: 1,
        targetResidueId: state.region.targetComponentId,
        chainId: state.region.chainId,
        fullLoop: state.region.fullLoop,
        movableRegion: state.region.movableRegion,
        anchors: state.region.anchors,
        movableComponentIds: state.region.movableComponentIds,
        targetReachRatio: state.candidate.targetReachRatio,
        covalentReachRatio: state.candidate.covalentReachRatio,
        covalentGeometry: state.candidate.covalentGeometry,
      }),
    });
  }

  previewDescriptor(state) {
    return Object.freeze({
      policyType: this.policyType,
      intent: state.intent,
      targetResidueId: state.region.targetComponentId,
      chainId: state.region.chainId,
      fullLoop: state.region.fullLoop,
      movableRegion: state.region.movableRegion,
      anchors: state.region.anchors,
      targetReachRatio: state.candidate.targetReachRatio,
      covalentReachRatio: state.candidate.covalentReachRatio,
      covalentGeometry: state.candidate.covalentGeometry,
    });
  }
}
