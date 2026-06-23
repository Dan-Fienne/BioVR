import { RigidTransform3D } from "../../../domain/molecular/RigidTransform3D.js";
import { MolecularManipulationOperationKind, MolecularManipulationPolicyType } from "./MolecularManipulationPolicyType.js";

/** Shared rigid policy used by Structure and Chain targets. */
export class RigidTargetManipulationPolicy {
  get policyType() { return MolecularManipulationPolicyType.RIGID_TARGET; }

  begin({ resolvedTarget, inputPose, intent }) {
    return Object.freeze({
      policyType: this.policyType,
      operationKind: MolecularManipulationOperationKind.RIGID_TRANSFORM,
      resolvedTarget,
      intent,
      startPoseInverse: RigidTransform3D.from(inputPose).inverse(),
      currentTransform: RigidTransform3D.identity(),
    });
  }

  updateFromInputPose(state, inputPose) {
    const currentPose = RigidTransform3D.from(inputPose);
    return this.updateTransform(state, currentPose.multiply(state.startPoseInverse));
  }

  updateTransform(state, transform) {
    return Object.freeze({ ...state, currentTransform: RigidTransform3D.from(transform) });
  }

  preview(state) {
    return Object.freeze({
      kind: MolecularManipulationOperationKind.RIGID_TRANSFORM,
      policyType: this.policyType,
      intent: state.intent,
      target: state.resolvedTarget.toProjectionTarget(),
      transform: state.currentTransform.toJSON(),
    });
  }

  payload(state) {
    return Object.freeze({
      strategy: this.policyType,
      intent: state.intent,
      target: state.resolvedTarget.descriptor.toJSON(),
      transform: state.currentTransform.toJSON(),
    });
  }
}
