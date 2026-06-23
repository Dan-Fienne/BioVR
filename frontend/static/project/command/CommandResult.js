import { immutableJson } from "../shared/ImmutableJson.js";

export class CommandResult {
  constructor({
    status,
    commandId,
    commandType,
    historyEntryId = null,
    changed,
    projectRevisionBefore,
    projectRevisionAfter,
    stateIdBefore,
    stateIdAfter,
    affectedTargets = [],
    auditEventIds = [],
    issues = [],
  }) {
    this.status = String(status);
    this.commandId = String(commandId);
    this.commandType = String(commandType);
    this.historyEntryId = historyEntryId == null ? null : String(historyEntryId);
    this.changed = Boolean(changed);
    this.projectRevisionBefore = projectRevisionBefore;
    this.projectRevisionAfter = projectRevisionAfter;
    this.stateIdBefore = String(stateIdBefore);
    this.stateIdAfter = String(stateIdAfter);
    this.affectedTargets = immutableJson(affectedTargets, "affectedTargets");
    this.auditEventIds = immutableJson(auditEventIds, "auditEventIds");
    this.issues = immutableJson(issues, "issues");
    Object.freeze(this);
  }
}
