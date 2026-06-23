const LEVELS = Object.freeze({ debug: "debug", info: "info", warn: "warn", error: "error" });
const BLOCKED_KEYS = new Set([
  "authorization",
  "cookie",
  "password",
  "secret",
  "token",
  "access_token",
  "refresh_token",
  "api_key",
]);

/** Structured browser diagnostics with bounded recursive redaction. */
export class DiagnosticsLogger {
  constructor(scope = "provr", sink = console) {
    this.scope = scope;
    this.sink = sink;
  }

  child(scope) {
    return new DiagnosticsLogger(`${this.scope}.${scope}`, this.sink);
  }

  debug(event, message, details = {}) { this.#write(LEVELS.debug, event, message, details); }
  info(event, message, details = {}) { this.#write(LEVELS.info, event, message, details); }
  warn(event, message, details = {}) { this.#write(LEVELS.warn, event, message, details); }
  error(event, message, details = {}) { this.#write(LEVELS.error, event, message, details); }

  #write(level, event, message, details) {
    const record = Object.freeze({
      timestamp: new Date().toISOString(),
      level,
      event,
      scope: this.scope,
      message,
      details: this.#sanitize(details),
    });
    const method = this.sink[level] ?? this.sink.log;
    method.call(this.sink, record);
  }

  #sanitize(value, key = "", depth = 0) {
    if (BLOCKED_KEYS.has(key.toLowerCase())) return "[REDACTED]";
    if (depth > 5) return "[MAX_DEPTH]";
    if (value instanceof Error) {
      return { name: value.name, message: value.message, stack: value.stack };
    }
    if (Array.isArray(value)) return value.map((item) => this.#sanitize(item, "", depth + 1));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([itemKey, itemValue]) => [
          itemKey,
          this.#sanitize(itemValue, itemKey, depth + 1),
        ]),
      );
    }
    return value;
  }
}
