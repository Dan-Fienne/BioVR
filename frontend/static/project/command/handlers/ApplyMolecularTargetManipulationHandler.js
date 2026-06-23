import { MolecularCoordinateTargetResolver } from "../../../domain/molecular/MolecularCoordinateTargetResolver.js";
import { MolecularCoordinateTargetKind } from "../../../domain/molecular/MolecularCoordinateTargetKind.js";
import { MolecularTargetDescriptor } from "../../../domain/molecular/MolecularTargetDescriptor.js";
import { RigidTransform3D } from "../../../domain/molecular/RigidTransform3D.js";
import { LoopRegionResolver } from "../../../domain/molecular/conformation/LoopRegionResolver.js";
import { LoopConformationStatus } from "../../../domain/molecular/conformation/LoopConformationConstants.js";
import { LoopConformationValidator } from "../../../domain/molecular/conformation/LoopConformationValidator.js";
import { SecondaryStructureElementResolver } from "../../../domain/molecular/conformation/SecondaryStructureElementResolver.js";
import { SecondaryStructureElementStatus } from "../../../domain/molecular/conformation/SecondaryStructureElementConstants.js";
import { SecondaryStructureElementMoveValidator } from "../../../domain/molecular/conformation/SecondaryStructureElementMoveValidator.js";
import { MolecularManipulationPolicyType } from "../../../interaction/manipulation/policies/MolecularManipulationPolicyType.js";
import { CommandValidation } from "../CommandValidation.js";
import { CommandRevisionConflictError } from "../../domain/ProjectErrors.js";

function sameCoordinates(a, b) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

function resolver(context) { return new MolecularCoordinateTargetResolver({ workspace: context.workspace }); }
function typedArray(values, label) {
  const array = Float64Array.from(values ?? []);
  for (let index = 0; index < array.length; index += 1) if (!Number.isFinite(array[index])) throw new TypeError(`${label}[${index}] must be finite`);
  return array;
}
function indexes(values) {
  const list = Array.from(values ?? [], Number);
  const seen = new Set();
  for (const index of list) {
    if (!Number.isInteger(index) || index < 0) throw new RangeError(`Invalid manipulation atom index: ${index}`);
    if (seen.has(index)) throw new RangeError(`Duplicate manipulation atom index: ${index}`);
    seen.add(index);
  }
  return Uint32Array.from(list);
}
function sameIndexes(left, right) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

/** Applies one validated molecular manipulation outcome. Strategies share one command/history path. */
export class ApplyMolecularTargetManipulationHandler {
  expectedRevisions(context, payload) {
    const target = resolver(context).resolve(payload.target, { requireManipulationEnabled: false });
    return Object.freeze({ instanceRevision: target.instanceRevision, coordinateRevision: target.coordinateRevision, topologyRevision: target.topologyRevision });
  }

  targets(payload) {
    const target = MolecularTargetDescriptor.from(payload.target);
    return Object.freeze([
      { kind: "structure_instance", id: target.instanceId },
      { kind: "structure_model", id: target.modelId },
      { kind: "molecular_target", id: target.identityKey },
    ]);
  }

  validate(context, envelope) {
    let target;
    try { target = resolver(context).resolve(envelope.payload.target, { requireManipulationEnabled: false }); }
    catch (error) { return CommandValidation.invalid("MOLECULAR_TARGET_INVALID", String(error?.message ?? error), "payload.target"); }
    const expected = envelope.expectedRevisions;
    for (const [field, actual] of [["instanceRevision", target.instanceRevision], ["coordinateRevision", target.coordinateRevision], ["topologyRevision", target.topologyRevision]]) {
      if (!Number.isInteger(expected[field]) || expected[field] < 0) return CommandValidation.invalid("REVISION_REQUIRED", `${field} is required`, `expectedRevisions.${field}`);
      if (expected[field] !== actual) throw new CommandRevisionConflictError(`${target.descriptor.identityKey}:${field}`, expected[field], actual);
    }
    if (!envelope.payload.historyArtifact) {
      try { this.#prepareChange(context, envelope.payload, target); }
      catch (error) { return CommandValidation.invalid("MOLECULAR_MANIPULATION_INVALID", String(error?.message ?? error), "payload"); }
    } else {
      try { indexes(envelope.payload.atomIndexes ?? target.atomIndexes); }
      catch (error) { return CommandValidation.invalid("MOLECULAR_MANIPULATION_INVALID", String(error?.message ?? error), "payload.atomIndexes"); }
    }
    return CommandValidation.valid();
  }

  async prepare(context, envelope, replayContext = null) {
    const target = resolver(context).resolve(envelope.payload.target, { requireManipulationEnabled: false });
    const model = context.workspace.requireModel(target.descriptor.modelId);
    const preparedChange = replayContext?.targetCoordinates
      ? this.#prepareReplayChange(model, envelope.payload, target, replayContext.targetCoordinates)
      : this.#prepareChange(context, envelope.payload, target);
    const beforeCoordinates = model.coordinates.getMany(preparedChange.atomIndexes);
    const afterCoordinates = preparedChange.afterCoordinates;
    return Object.freeze({
      noChange: sameCoordinates(beforeCoordinates, afterCoordinates),
      target,
      strategy: preparedChange.strategy,
      atomIndexes: preparedChange.atomIndexes,
      beforeCoordinates,
      afterCoordinates,
      patch: model.createCoordinatePatch(preparedChange.atomIndexes, afterCoordinates, model.coordinateRevision),
      beforeCoordinateRevision: model.coordinateRevision,
      afterCoordinateRevision: model.coordinateRevision + 1,
      topologyRevision: model.topologyRevision,
      previewId: envelope.payload.previewId ?? null,
      projectionTransform: preparedChange.projectionTransform ?? null,
      conformation: preparedChange.conformation ?? null,
    });
  }

  describe(envelope, prepared) {
    const target = prepared.target.descriptor.toJSON();
    return Object.freeze({
      undoPayload: Object.freeze({ target, strategy: prepared.strategy, historyArtifact: "beforeCoordinates", atomIndexes: Array.from(prepared.atomIndexes) }),
      redoPayload: Object.freeze({ target, strategy: prepared.strategy, historyArtifact: "afterCoordinates", atomIndexes: Array.from(prepared.atomIndexes) }),
      affectedTargets: Object.freeze([
        { kind: "structure_instance", id: target.instanceId },
        { kind: "structure_model", id: target.modelId },
        { kind: "molecular_target", id: target.identityKey, targetKind: target.kind, atomCount: prepared.target.atomCount, boundaryBondCount: prepared.target.boundaryBondIds.length, changedAtomCount: prepared.atomIndexes.length, strategy: prepared.strategy, conformation: prepared.conformation },
      ]),
      revisionsBefore: Object.freeze({ coordinateRevision: prepared.beforeCoordinateRevision, topologyRevision: prepared.topologyRevision }),
      revisionsAfter: Object.freeze({ coordinateRevision: prepared.afterCoordinateRevision, topologyRevision: prepared.topologyRevision }),
      historyArtifacts: Object.freeze({ beforeCoordinates: prepared.beforeCoordinates, afterCoordinates: prepared.afterCoordinates }),
    });
  }

  createReplayContext(context, entry, direction, payload) { return Object.freeze({ direction, targetCoordinates: entry.artifact(payload.historyArtifact) }); }

  apply(context, envelope, prepared) {
    const model = context.workspace.requireModel(prepared.target.descriptor.modelId);
    const mutation = model.commitCoordinatePatch(prepared.patch);
    if (mutation.committedRevision !== prepared.afterCoordinateRevision) throw new Error("Molecular manipulation coordinate revision mismatch");
    return this.describe(envelope, prepared);
  }

  rollback(context, prepared) {
    const model = context.workspace.requireModel(prepared.target.descriptor.modelId);
    if (model.coordinateRevision !== prepared.afterCoordinateRevision) return false;
    model.commitCoordinatePatch(model.createCoordinatePatch(prepared.atomIndexes, prepared.beforeCoordinates, model.coordinateRevision));
    return true;
  }

  async project(context, envelope, prepared) {
    await context.projection.commitTargetCoordinateChange(prepared.target.toProjectionTarget(), {
      previewId: prepared.previewId,
      transform: prepared.projectionTransform,
      strategy: prepared.strategy,
      coordinateRevision: prepared.afterCoordinateRevision,
      changedAtomIndexes: prepared.atomIndexes,
      conformation: prepared.conformation,
      coordinateCandidate: prepared.strategy !== MolecularManipulationPolicyType.RIGID_TARGET,
    });
  }

  async discard() { return false; }

  #prepareReplayChange(model, payload, target, coordinates) {
    const after = typedArray(coordinates, "historyCoordinates");
    const atomIndexes = payload.atomIndexes ? indexes(payload.atomIndexes) : target.atomIndexes;
    if (after.length !== atomIndexes.length * 3) throw new RangeError("History coordinate length does not match replay atom set");
    return Object.freeze({ strategy: payload.strategy, atomIndexes, afterCoordinates: after });
  }

  #prepareChange(context, payload, target) {
    if (payload.strategy === MolecularManipulationPolicyType.RIGID_TARGET) {
      const transform = RigidTransform3D.from(payload.transform);
      const model = context.workspace.requireModel(target.descriptor.modelId);
      const before = model.coordinates.getMany(target.atomIndexes);
      return Object.freeze({
        strategy: payload.strategy,
        atomIndexes: target.atomIndexes,
        afterCoordinates: transform.applyToCoordinates(before),
        projectionTransform: transform.toJSON(),
      });
    }
    if (payload.strategy === MolecularManipulationPolicyType.LOOP_CONFORMATION) {
      if (target.descriptor.kind !== MolecularCoordinateTargetKind.RESIDUE) throw new RangeError("Loop conformation requires a residue target");
      const model = context.workspace.requireModel(target.descriptor.modelId);
      const region = new LoopRegionResolver().resolve(model, target.descriptor);
      if (region.status !== LoopConformationStatus.READY) throw new RangeError(region.issue?.message ?? "Loop region is not editable");
      const atomIndexes = indexes(payload.coordinateChange?.atomIndexes);
      if (!sameIndexes(atomIndexes, region.atomIndexes)) throw new RangeError("Loop conformation atom set does not match the authoritative loop window");
      const afterCoordinates = typedArray(payload.coordinateChange?.afterCoordinates, "afterCoordinates");
      const validation = new LoopConformationValidator().validate({
        model,
        region,
        atomIndexes,
        afterCoordinates,
      });
      return Object.freeze({
        strategy: payload.strategy,
        atomIndexes,
        afterCoordinates,
        conformation: Object.freeze({
          ...(payload.conformation ?? {}),
          policyType: payload.strategy,
          validation,
        }),
      });
    }
    if (payload.strategy === MolecularManipulationPolicyType.SECONDARY_STRUCTURE_ELEMENT_MOVE) {
      if (target.descriptor.kind !== MolecularCoordinateTargetKind.RESIDUE) {
        throw new RangeError("Secondary-structure element movement requires a residue target");
      }
      const model = context.workspace.requireModel(target.descriptor.modelId);
      const elementContext = new SecondaryStructureElementResolver().resolve(model, target.descriptor);
      if (elementContext.status !== SecondaryStructureElementStatus.READY) {
        throw new RangeError(elementContext.issue?.message ?? "Secondary-structure element is not movable");
      }
      const atomIndexes = indexes(payload.coordinateChange?.atomIndexes);
      const afterCoordinates = typedArray(payload.coordinateChange?.afterCoordinates, "afterCoordinates");
      const effectiveTransform = RigidTransform3D.from(payload.transform);
      const validation = new SecondaryStructureElementMoveValidator().validate({
        model,
        context: elementContext,
        atomIndexes,
        afterCoordinates,
        effectiveTransform,
      });
      return Object.freeze({
        strategy: payload.strategy,
        atomIndexes,
        afterCoordinates,
        projectionTransform: effectiveTransform.toJSON(),
        conformation: Object.freeze({
          ...(payload.secondaryStructure ?? {}),
          policyType: payload.strategy,
          validation,
        }),
      });
    }
    throw new RangeError(`Unsupported molecular manipulation strategy: ${payload.strategy}`);
  }
}
