export class TargetResolutionError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "TargetResolutionError";
    this.code = String(code);
    this.details = Object.freeze({ ...details });
  }
}
