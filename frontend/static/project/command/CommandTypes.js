export const ProjectCommandType = Object.freeze({
  SET_INSTANCE_VISIBILITY: "project.instance.set_visibility",
  SET_REPRESENTATION_LAYER_VISIBILITY: "project.representation.set_layer_visibility",
  SET_REPRESENTATION_QUALITY: "project.representation.set_quality",
  APPLY_MOLECULAR_TARGET_MANIPULATION: "project.molecular_target.apply_manipulation",
});

export const CommandExecutionStatus = Object.freeze({
  COMMITTED: "committed",
  COMMITTED_WITH_PROJECTION_DEGRADED: "committed_with_projection_degraded",
  NO_CHANGE: "no_change",
  UNDONE: "undone",
  REDONE: "redone",
});
