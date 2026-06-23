import { CommandHistoryArtifact } from "./CommandHistoryArtifact.js";
import { createOpaqueId, estimateJsonBytes, immutableJson } from "../shared/ImmutableJson.js";

function normalizeArtifacts(artifacts) {
  if (artifacts == null) return Object.freeze({});
  if (typeof artifacts !== "object" || Array.isArray(artifacts)) {
    throw new TypeError("historyArtifacts must be a plain object");
  }
  const result = {};
  for (const [name, value] of Object.entries(artifacts)) {
    if (!name) throw new TypeError("history artifact names must be non-empty");
    result[name] = value instanceof CommandHistoryArtifact
      ? value
      : new CommandHistoryArtifact(value);
  }
  return Object.freeze(result);
}

export class CommandHistoryEntry {
  #artifacts;

  constructor({
    historyEntryId = createOpaqueId("history"),
    envelope,
    beforeStateId,
    afterStateId,
    undoPayload,
    redoPayload,
    affectedTargets,
    revisionsBefore = {},
    revisionsAfter = {},
    historyArtifacts = {},
  }) {
    this.historyEntryId = String(historyEntryId);
    this.commandId = envelope.commandId;
    this.commandType = envelope.commandType;
    this.source = envelope.source;
    this.transactionId = envelope.transactionId;
    this.beforeStateId = String(beforeStateId);
    this.afterStateId = String(afterStateId);
    this.undoPayload = immutableJson(undoPayload, "undoPayload");
    this.redoPayload = immutableJson(redoPayload, "redoPayload");
    this.affectedTargets = immutableJson(affectedTargets, "affectedTargets");
    this.revisionsBefore = immutableJson(revisionsBefore, "revisionsBefore");
    this.revisionsAfter = immutableJson(revisionsAfter, "revisionsAfter");
    this.#artifacts = normalizeArtifacts(historyArtifacts);
    this.artifactNames = Object.freeze(Object.keys(this.#artifacts));
    this.createdAt = new Date().toISOString();
    const artifactBytes = Object.values(this.#artifacts).reduce((total, artifact) => total + artifact.byteLength, 0);
    this.byteLength = estimateJsonBytes({
      commandId: this.commandId,
      commandType: this.commandType,
      beforeStateId: this.beforeStateId,
      afterStateId: this.afterStateId,
      undoPayload: this.undoPayload,
      redoPayload: this.redoPayload,
      affectedTargets: this.affectedTargets,
      revisionsBefore: this.revisionsBefore,
      revisionsAfter: this.revisionsAfter,
      artifacts: Object.fromEntries(
        Object.entries(this.#artifacts).map(([name, artifact]) => [name, artifact.metadata()]),
      ),
    }) + artifactBytes;
    Object.freeze(this);
  }

  artifact(name) {
    const artifact = this.#artifacts[String(name)];
    if (!artifact) throw new RangeError(`Unknown command history artifact: ${name}`);
    return artifact.copy();
  }
}
