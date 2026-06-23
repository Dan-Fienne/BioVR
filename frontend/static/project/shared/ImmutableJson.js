function cloneValue(value, path, depth, seen) {
  if (depth > 12) throw new RangeError(`${path} exceeds the maximum supported depth`);
  if (value == null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path} must contain only finite numbers`);
    return value;
  }
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new TypeError(`${path} must contain only JSON-compatible values`);
  }
  if (seen.has(value)) throw new TypeError(`${path} must not contain circular references`);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return Object.freeze(value.map((item, index) => cloneValue(item, `${path}[${index}]`, depth + 1, seen)));
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`${path} must contain only plain objects`);
    }
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = cloneValue(item, `${path}.${key}`, depth + 1, seen);
    }
    return Object.freeze(result);
  } finally {
    seen.delete(value);
  }
}

export function immutableJson(value, label = "value") {
  return cloneValue(value, label, 0, new Set());
}

export function estimateJsonBytes(value) {
  const json = JSON.stringify(value);
  if (typeof TextEncoder === "function") return new TextEncoder().encode(json).byteLength;
  return json.length * 2;
}

let fallbackSequence = 0;

export function createOpaqueId(prefix) {
  const normalizedPrefix = String(prefix || "id").replace(/[^a-zA-Z0-9._-]/g, "-");
  const random = globalThis.crypto?.randomUUID?.();
  if (random) return `${normalizedPrefix}:${random}`;
  fallbackSequence += 1;
  return `${normalizedPrefix}:${Date.now().toString(36)}:${fallbackSequence.toString(36)}`;
}

export function normalizeNonEmptyString(value, label, { maxLength = 256 } = {}) {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new TypeError(`${label} must be a non-empty string`);
  if (normalized.length > maxLength) throw new RangeError(`${label} exceeds ${maxLength} characters`);
  return normalized;
}
