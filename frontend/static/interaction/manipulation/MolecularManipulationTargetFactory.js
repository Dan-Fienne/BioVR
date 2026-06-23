import { MolecularCoordinateTargetKind } from "../../domain/molecular/MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "../../domain/molecular/MolecularTargetDescriptor.js";
import { MolecularTargetKind as InteractionTargetKind } from "../InteractionConstants.js";
import { MolecularTarget } from "../targeting/MolecularTarget.js";

/** One bridge from semantic selection targets to authoritative coordinate targets. */
export class MolecularManipulationTargetFactory {
  fromInteractionTarget(value, { kind = null } = {}) {
    if (!(value instanceof MolecularTarget)) {
      throw new TypeError("MolecularManipulationTargetFactory requires a MolecularTarget");
    }
    const requested = kind ?? this.#defaultKind(value);
    if (requested === MolecularCoordinateTargetKind.STRUCTURE) {
      return MolecularTargetDescriptor.structure({ instanceId: value.instanceId, modelId: value.modelId });
    }
    if (requested === MolecularCoordinateTargetKind.CHAIN) {
      if (!value.chainId) throw new RangeError("The interaction target does not identify a chain");
      return MolecularTargetDescriptor.chain({
        instanceId: value.instanceId,
        modelId: value.modelId,
        chainId: value.chainId,
      });
    }
    if (requested === MolecularCoordinateTargetKind.RESIDUE) {
      if (!value.componentId) throw new RangeError("The interaction target does not identify a residue");
      return MolecularTargetDescriptor.residue({
        instanceId: value.instanceId,
        modelId: value.modelId,
        componentId: value.componentId,
      });
    }
    if (requested === MolecularCoordinateTargetKind.COMPONENT) {
      if (!value.componentId) throw new RangeError("The interaction target does not identify a molecular component");
      return MolecularTargetDescriptor.component({
        instanceId: value.instanceId,
        modelId: value.modelId,
        componentId: value.componentId,
      });
    }
    if (requested === MolecularCoordinateTargetKind.ATOM) {
      if (!value.atomId) throw new RangeError("The interaction target does not identify an atom");
      return MolecularTargetDescriptor.atom({
        instanceId: value.instanceId,
        modelId: value.modelId,
        atomId: value.atomId,
      });
    }
    throw new RangeError(`Unsupported manipulation target kind: ${requested}`);
  }

  #defaultKind(target) {
    if (target.kind === InteractionTargetKind.CHAIN) return MolecularCoordinateTargetKind.CHAIN;
    if (target.kind === InteractionTargetKind.RESIDUE) return MolecularCoordinateTargetKind.RESIDUE;
    if (target.kind === InteractionTargetKind.COMPONENT) return MolecularCoordinateTargetKind.COMPONENT;
    return MolecularCoordinateTargetKind.STRUCTURE;
  }
}
