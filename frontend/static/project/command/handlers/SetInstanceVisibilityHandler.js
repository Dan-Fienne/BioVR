import { CommandValidation } from "../CommandValidation.js";
import { CommandRevisionConflictError } from "../../domain/ProjectErrors.js";

export class SetInstanceVisibilityHandler {
  expectedRevisions(context, payload) {
    const instance = context.workspace.requireInstance(payload.instanceId);
    return Object.freeze({ instanceRevision: instance.revision });
  }

  targets(payload) {
    return Object.freeze([{ kind: "structure_instance", id: String(payload.instanceId) }]);
  }

  validate(context, envelope) {
    const { instanceId, visible } = envelope.payload;
    if (typeof instanceId !== "string" || !instanceId) {
      return CommandValidation.invalid("INSTANCE_ID_REQUIRED", "instanceId is required", "payload.instanceId");
    }
    if (typeof visible !== "boolean") {
      return CommandValidation.invalid("VISIBILITY_BOOLEAN_REQUIRED", "visible must be boolean", "payload.visible");
    }
    const instance = context.workspace.getInstance(instanceId);
    if (!instance) return CommandValidation.invalid("INSTANCE_UNKNOWN", `Unknown instance: ${instanceId}`, "payload.instanceId");
    const expected = envelope.expectedRevisions.instanceRevision;
    if (!Number.isInteger(expected) || expected < 0) {
      return CommandValidation.invalid("INSTANCE_REVISION_REQUIRED", "instanceRevision is required", "expectedRevisions.instanceRevision");
    }
    if (expected !== instance.revision) {
      throw new CommandRevisionConflictError(instanceId, expected, instance.revision);
    }
    return CommandValidation.valid();
  }

  async prepare(context, envelope) {
    const instance = context.workspace.requireInstance(envelope.payload.instanceId);
    return Object.freeze({
      noChange: instance.visible === envelope.payload.visible,
      instanceId: instance.instanceId,
      beforeVisible: instance.visible,
      afterVisible: envelope.payload.visible,
      beforeRevision: instance.revision,
      afterRevision: instance.revision + 1,
    });
  }

  describe(envelope, prepared) {
    return Object.freeze({
      undoPayload: Object.freeze({ instanceId: prepared.instanceId, visible: prepared.beforeVisible }),
      redoPayload: Object.freeze({ instanceId: prepared.instanceId, visible: prepared.afterVisible }),
      affectedTargets: this.targets(envelope.payload),
      revisionsBefore: Object.freeze({ instanceRevision: prepared.beforeRevision }),
      revisionsAfter: Object.freeze({ instanceRevision: prepared.afterRevision }),
    });
  }

  apply(context, envelope, prepared) {
    const instance = context.workspace.requireInstance(prepared.instanceId);
    const mutation = instance.setVisibility(prepared.afterVisible, envelope.expectedRevisions.instanceRevision);
    if (!mutation.changed || mutation.committedRevision !== prepared.afterRevision) {
      throw new Error("Instance visibility mutation did not match the prepared change");
    }
    return this.describe(envelope, prepared);
  }

  rollback(context, prepared) {
    const instance = context.workspace.requireInstance(prepared.instanceId);
    if (instance.visible === prepared.beforeVisible) return false;
    instance.setVisibility(prepared.beforeVisible, instance.revision);
    return true;
  }

  async project(context, envelope) {
    context.projection.syncInstance(envelope.payload.instanceId);
  }

  async discard() { return false; }
}
