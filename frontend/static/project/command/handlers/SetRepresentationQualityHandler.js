import { RepresentationQuality } from "../../../representation/RepresentationConstants.js";
import { CommandValidation } from "../CommandValidation.js";
import { CommandRevisionConflictError } from "../../domain/ProjectErrors.js";

const QUALITIES = new Set(Object.values(RepresentationQuality));

export class SetRepresentationQualityHandler {
  expectedRevisions(context, payload) {
    const spec = context.representationState.require(payload.instanceId);
    return Object.freeze({ representationSpecRevision: spec.specRevision });
  }

  targets(payload) {
    return Object.freeze([{ kind: "representation", id: String(payload.instanceId) }]);
  }

  validate(context, envelope) {
    const { instanceId, quality } = envelope.payload;
    if (typeof instanceId !== "string" || !instanceId) {
      return CommandValidation.invalid("INSTANCE_ID_REQUIRED", "instanceId is required", "payload.instanceId");
    }
    if (!QUALITIES.has(quality)) {
      return CommandValidation.invalid("REPRESENTATION_QUALITY_UNKNOWN", `Unknown representation quality: ${quality}`, "payload.quality");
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
    if (current.quality === envelope.payload.quality) return Object.freeze({ noChange: true });
    const nextSpec = current.withChanges({ quality: envelope.payload.quality });
    const replacement = await context.projection.prepareReplacement(current.instanceId, nextSpec, {
      intent: context.intentController.intent,
    });
    return Object.freeze({ noChange: false, current, nextSpec, replacement });
  }

  describe(envelope, prepared) {
    return Object.freeze({
      undoPayload: Object.freeze({ instanceId: envelope.payload.instanceId, quality: prepared.current.quality }),
      redoPayload: Object.freeze({ instanceId: envelope.payload.instanceId, quality: prepared.nextSpec.quality }),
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
    if (current.quality === prepared.current.quality) return false;
    const restored = current.withChanges({ quality: prepared.current.quality });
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
