import { createOpaqueId, normalizeNonEmptyString } from "../shared/ImmutableJson.js";
import { ProjectError, ProjectErrorCode } from "./ProjectErrors.js";

export const PROJECT_SCHEMA_VERSION = 1;

export class ProjectIdentity {
  constructor({
    projectId = createOpaqueId("project"),
    title = "Untitled Project",
    schemaVersion = PROJECT_SCHEMA_VERSION,
    createdAt = new Date().toISOString(),
  } = {}) {
    try {
      this.projectId = normalizeNonEmptyString(projectId, "projectId", { maxLength: 192 });
      this.title = normalizeNonEmptyString(title, "title", { maxLength: 160 });
    } catch (error) {
      throw new ProjectError(ProjectErrorCode.INVALID_IDENTITY, error.message, {}, { cause: error });
    }
    if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
      throw new ProjectError(ProjectErrorCode.INVALID_IDENTITY, "schemaVersion must be a positive integer");
    }
    if (!Number.isFinite(Date.parse(createdAt))) {
      throw new ProjectError(ProjectErrorCode.INVALID_IDENTITY, "createdAt must be an ISO date-time string");
    }
    this.schemaVersion = schemaVersion;
    this.createdAt = new Date(createdAt).toISOString();
    Object.freeze(this);
  }

  toJSON() {
    return Object.freeze({
      projectId: this.projectId,
      title: this.title,
      schemaVersion: this.schemaVersion,
      createdAt: this.createdAt,
    });
  }
}
