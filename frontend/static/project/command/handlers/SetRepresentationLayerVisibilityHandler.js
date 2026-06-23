import { CommandValidation } from "../CommandValidation.js";
import { CommandRevisionConflictError } from "../../domain/ProjectErrors.js";

export const REPRESENTATION_LAYER_KEYS = Object.freeze([
  "cartoon",
  "nucleic",
  "atoms",
  "bonds",
  "heterogen",
  "line",
  "surface",
  "water",
]);

const LAYERS = new Set(REPRESENTATION_LAYER_KEYS);

export class SetRepresentationLayerVisibilityHandler {
  expectedRevisions(context, payload) {
    const spec = context.representationState.require(payload.instanceId);
    return Object.freeze({ representationSpecRevision: spec.specRevision });
  }

  targets(payload) {
    return Object.freeze([{ kind: "representation", id: String(payload.instanceId) }]);
  }

  validate(context, envelope) {
    const { instanceId, layer, visible } = envelope.payload;
    if (typeof instanceId !== "string" || !instanceId) {
      return CommandValidation.invalid("INSTANCE_ID_REQUIRED", "instanceId is required", "payload.instanceId");
    }
    if (!LAYERS.has(layer)) {
      return CommandValidation.invalid("REPRESENTATION_LAYER_UNKNOWN", `Unknown representation layer: ${layer}`, "payload.layer");
    }
    if (typeof visible !== "boolean") {
      return CommandValidation.invalid("VISIBILITY_BOOLEAN_REQUIRED", "visible must be boolean", "payload.visible");
    }
    const spec = context.representationState.get(instanceId);
    if (!spec) return CommandValidation.invalid("REPRESENTATION_STATE_UNKNOWN", `Unknown representation state: ${instanceId}`, "payload.instanceId");
    const expected = envelope.expectedRevisions.representationSpecRevision;
    if (!Number.isInteger(expected) || expected < 1) {
      return CommandValidation.invalid("SPEC_REVISION_REQUIRED", "representationSpecRevision is required", "expectedRevisions.representationSpecRevision");
    }
    if (expected !== spec.specRevision) throw new CommandRevisionConflictError(instanceId, expected, spec.specRevision);
    return CommandValidation.valid();
  }

  async prepare(context, envelope) {
    const current = context.representationState.require(envelope.payload.instanceId);
    const key = `${envelope.payload.layer}Visible`;
    if (!(key in current.filter)) {
      throw new RangeError(`Representation filter does not contain ${key}`);
    }
    const desired = envelope.payload.visible;
    if (Boolean(current.filter[key]) === desired) return Object.freeze({ noChange: true });
    const nextSpec = current.withChanges({ filter: { ...current.filter, [key]: desired } });
    const replacement = await context.projection.prepareReplacement(current.instanceId, nextSpec, {
      intent: context.intentController.intent,
    });
    return Object.freeze({ noChange: false, current, nextSpec, replacement });
  }

  describe(envelope, prepared) {
    const key = `${envelope.payload.layer}Visible`;
    return Object.freeze({
      undoPayload: Object.freeze({
        instanceId: envelope.payload.instanceId,
        layer: envelope.payload.layer,
        visible: Boolean(prepared.current.filter[key]),
      }),
      redoPayload: Object.freeze({
        instanceId: envelope.payload.instanceId,
        layer: envelope.payload.layer,
        visible: Boolean(prepared.nextSpec.filter[key]),
      }),
      affectedTargets: this.targets(envelope.payload),
      revisionsBefore: Object.freeze({ representationSpecRevision: prepared.current.specRevision }),
      revisionsAfter: Object.freeze({ representationSpecRevision: prepared.nextSpec.specRevision }),
    });
  }

  apply(context, envelope, prepared) {
    context.representationState.replace(
      envelope.payload.instanceId,
      prepared.nextSpec,
      envelope.expectedRevisions.representationSpecRevision,
    );
    return this.describe(envelope, prepared);
  }

  rollback(context, prepared) {
    const current = context.representationState.require(prepared.current.instanceId);
    if (current.filter === prepared.current.filter) return false;
    const restored = current.withChanges({ filter: prepared.current.filter });
    context.representationState.replace(current.instanceId, restored, current.specRevision);
    return true;
  }

  async project(context, envelope, prepared) {
    await context.projection.activatePreparedReplacement(prepared.replacement);
  }

  async discard(context, prepared) {
    if (!prepared?.replacement) return false;
    return context.projection.discardPreparedReplacement(prepared.replacement);
  }
}
