import { createOpaqueId, immutableJson, normalizeNonEmptyString } from "../shared/ImmutableJson.js";
import { CommandContractError, ProjectErrorCode } from "../domain/ProjectErrors.js";

export const COMMAND_SCHEMA_VERSION = 1;

export class CommandEnvelope {
  constructor({
    commandId = createOpaqueId("command"),
    commandType,
    schemaVersion = COMMAND_SCHEMA_VERSION,
    projectId,
    transactionId = createOpaqueId("transaction"),
    source = "user",
    productIntent = "design",
    issuedAt = new Date().toISOString(),
    targets = [],
    expectedRevisions = {},
    payload = {},
  }) {
    this.commandId = normalizeNonEmptyString(commandId, "commandId", { maxLength: 192 });
    this.commandType = normalizeNonEmptyString(commandType, "commandType", { maxLength: 128 });
    this.projectId = normalizeNonEmptyString(projectId, "projectId", { maxLength: 192 });
    this.transactionId = normalizeNonEmptyString(transactionId, "transactionId", { maxLength: 192 });
    this.source = normalizeNonEmptyString(source || "user", "source", { maxLength: 96 });
    this.productIntent = normalizeNonEmptyString(productIntent || "design", "productIntent", { maxLength: 64 });
    if (schemaVersion !== COMMAND_SCHEMA_VERSION) {
      throw new CommandContractError(
        ProjectErrorCode.COMMAND_SCHEMA_UNSUPPORTED,
        `Unsupported command schema version: ${schemaVersion}`,
        { schemaVersion, supported: COMMAND_SCHEMA_VERSION },
      );
    }
    if (!Number.isFinite(Date.parse(issuedAt))) {
      throw new CommandContractError(ProjectErrorCode.COMMAND_INVALID, "issuedAt must be an ISO date-time string");
    }
    this.schemaVersion = schemaVersion;
    this.issuedAt = new Date(issuedAt).toISOString();
    this.targets = immutableJson(targets, "targets");
    this.expectedRevisions = immutableJson(expectedRevisions, "expectedRevisions");
    this.payload = immutableJson(payload, "payload");
    Object.freeze(this);
  }

  toJSON() {
    return Object.freeze({
      commandId: this.commandId,
      commandType: this.commandType,
      schemaVersion: this.schemaVersion,
      projectId: this.projectId,
      transactionId: this.transactionId,
      source: this.source,
      productIntent: this.productIntent,
      issuedAt: this.issuedAt,
      targets: this.targets,
      expectedRevisions: this.expectedRevisions,
      payload: this.payload,
    });
  }
}
