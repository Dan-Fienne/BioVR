import { immutableJson } from "../shared/ImmutableJson.js";
import { CommandContractError, ProjectErrorCode } from "../domain/ProjectErrors.js";

export class CommandValidation {
  constructor(issues = []) {
    this.issues = immutableJson(issues, "command validation issues");
    this.valid = this.issues.length === 0;
    Object.freeze(this);
  }

  static valid() { return new CommandValidation(); }

  static invalid(code, message, path = "payload") {
    return new CommandValidation([{ code: String(code), message: String(message), path: String(path) }]);
  }

  assertValid(commandType) {
    if (this.valid) return;
    throw new CommandContractError(
      ProjectErrorCode.COMMAND_INVALID,
      `Command validation failed for ${commandType}`,
      { commandType, issues: this.issues },
    );
  }
}
