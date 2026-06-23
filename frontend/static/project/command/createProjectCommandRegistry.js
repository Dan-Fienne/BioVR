import { CommandRegistry } from "./CommandRegistry.js";
import { ProjectCommandType } from "./CommandTypes.js";
import { SetInstanceVisibilityHandler } from "./handlers/SetInstanceVisibilityHandler.js";
import { SetRepresentationLayerVisibilityHandler } from "./handlers/SetRepresentationLayerVisibilityHandler.js";
import { SetRepresentationQualityHandler } from "./handlers/SetRepresentationQualityHandler.js";
import { ApplyMolecularTargetManipulationHandler } from "./handlers/ApplyMolecularTargetManipulationHandler.js";

export function createProjectCommandRegistry() {
  return new CommandRegistry()
    .register(ProjectCommandType.SET_INSTANCE_VISIBILITY, new SetInstanceVisibilityHandler())
    .register(ProjectCommandType.SET_REPRESENTATION_LAYER_VISIBILITY, new SetRepresentationLayerVisibilityHandler())
    .register(ProjectCommandType.SET_REPRESENTATION_QUALITY, new SetRepresentationQualityHandler())
    .register(ProjectCommandType.APPLY_MOLECULAR_TARGET_MANIPULATION, new ApplyMolecularTargetManipulationHandler())
    .seal();
}
