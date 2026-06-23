import { MolecularTargetDescriptor } from "../../domain/molecular/MolecularTargetDescriptor.js";
import { createOpaqueId, normalizeNonEmptyString } from "../../project/shared/ImmutableJson.js";
import { ManipulationLifecycleState } from "./ManipulationLifecycle.js";

function normalizeRevision(value, label) {
  const revision = Number(value);
  if (!Number.isInteger(revision) || revision < 0) throw new RangeError(`${label} must be a non-negative integer`);
  return revision;
}

/** One target-agnostic grab-to-release transaction. Policy owns only candidate generation. */
export class MolecularManipulationSession {
  #sessionId;
  #previewId;
  #target;
  #source;
  #intent;
  #policy;
  #policyState;
  #instanceRevision;
  #coordinateRevision;
  #topologyRevision;
  #transientOperationToken;
  #startedAt;
  #state = ManipulationLifecycleState.ACTIVE;

  constructor({ target, inputPose, instanceRevision, coordinateRevision, topologyRevision, source, transientOperationToken, policy, policyState, intent }) {
    this.#sessionId = createOpaqueId("molecular-manipulation");
    this.#previewId = createOpaqueId("coordinate-preview");
    this.#target = MolecularTargetDescriptor.from(target);
    this.#source = normalizeNonEmptyString(source || "spatial.direct_grab", "source", { maxLength: 96 });
    this.#intent = normalizeNonEmptyString(intent || "direct", "intent", { maxLength: 96 });
    this.#instanceRevision = normalizeRevision(instanceRevision, "instanceRevision");
    this.#coordinateRevision = normalizeRevision(coordinateRevision, "coordinateRevision");
    this.#topologyRevision = normalizeRevision(topologyRevision, "topologyRevision");
    this.#transientOperationToken = normalizeNonEmptyString(transientOperationToken, "transientOperationToken", { maxLength: 256 });
    this.#startedAt = new Date().toISOString();
    this.#policy = policy;
    this.#policyState = policyState ?? policy.begin({ descriptor: this.#target, inputPose });
  }

  get sessionId() { return this.#sessionId; }
  get previewId() { return this.#previewId; }
  get target() { return this.#target; }
  get instanceId() { return this.#target.instanceId; }
  get modelId() { return this.#target.modelId; }
  get source() { return this.#source; }
  get intent() { return this.#intent; }
  get instanceRevision() { return this.#instanceRevision; }
  get coordinateRevision() { return this.#coordinateRevision; }
  get topologyRevision() { return this.#topologyRevision; }
  get transientOperationToken() { return this.#transientOperationToken; }
  get state() { return this.#state; }
  get policyType() { return this.#policy.policyType; }

  updateInputPose(inputPose) {
    this.#assertActive("update input pose");
    this.#policyState = this.#policy.updateFromInputPose(this.#policyState, inputPose);
    return this.snapshot();
  }

  updateTransform(transform) {
    this.#assertActive("update transform");
    this.#policyState = this.#policy.updateTransform(this.#policyState, transform);
    return this.snapshot();
  }

  preview() { return this.#policy.preview(this.#policyState); }
  commandPayload() { return Object.freeze({ ...this.#policy.payload(this.#policyState), previewId: this.#previewId }); }

  beginCommit() { this.#assertActive("commit"); this.#state = ManipulationLifecycleState.COMMITTING; }
  markCommitted() {
    if (this.#state !== ManipulationLifecycleState.COMMITTING) throw new Error(`Cannot mark manipulation committed from state ${this.#state}`);
    this.#state = ManipulationLifecycleState.COMMITTED;
  }
  cancel() {
    if ([ManipulationLifecycleState.CANCELLED, ManipulationLifecycleState.DISPOSED].includes(this.#state)) return false;
    if (this.#state === ManipulationLifecycleState.COMMITTED) return false;
    this.#state = ManipulationLifecycleState.CANCELLED;
    return true;
  }
  dispose() {
    if (this.#state === ManipulationLifecycleState.DISPOSED) return;
    if (![ManipulationLifecycleState.COMMITTED, ManipulationLifecycleState.CANCELLED].includes(this.#state)) this.#state = ManipulationLifecycleState.CANCELLED;
    this.#state = ManipulationLifecycleState.DISPOSED;
  }

  snapshot() {
    return Object.freeze({
      sessionId: this.#sessionId,
      previewId: this.#previewId,
      target: this.#target.toJSON(),
      source: this.#source,
      intent: this.#intent,
      state: this.#state,
      policyType: this.policyType,
      preview: this.preview(),
      instanceRevision: this.#instanceRevision,
      coordinateRevision: this.#coordinateRevision,
      topologyRevision: this.#topologyRevision,
      startedAt: this.#startedAt,
    });
  }

  #assertActive(operation) {
    if (this.#state !== ManipulationLifecycleState.ACTIVE) throw new Error(`Cannot ${operation} while manipulation state is ${this.#state}`);
  }
}
