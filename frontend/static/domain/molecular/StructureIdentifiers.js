const SAFE_IDENTIFIER = /[^a-zA-Z0-9._~-]+/g;
const SHA256_ENVELOPE = /^sha256:([a-f0-9]{64})$/;

export function normalizeIdentifierPart(value, fallback = "unknown") {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(SAFE_IDENTIFIER, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return normalized || fallback;
}

/** Non-authoritative compact hash retained only for deterministic local bond IDs. */
export function fnv1a64(value) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const bytes = new TextEncoder().encode(String(value));
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * prime);
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Create a collision-resistant content identity from an already-verified SHA-256 envelope.
 *
 * The source label is human-readable only. The digest is the authoritative identity part.
 */
export function createDocumentId({ sourceName, sourceId = "", checksum }) {
  const match = SHA256_ENVELOPE.exec(String(checksum ?? "").trim().toLowerCase());
  if (!match) throw new TypeError("checksum must use the sha256:<64 lowercase hex characters> format");
  const source = sourceId || sourceName || "structure";
  return `document:${normalizeIdentifierPart(source)}:sha256:${match[1]}`;
}

export function createModelId(documentId, modelOrdinal) {
  return `${documentId}:model:${Number(modelOrdinal)}`;
}

export function createChainId(modelId, sourceIdentity, ordinal) {
  const identity = sourceIdentity || `generated-${ordinal}`;
  return `${modelId}:chain:${normalizeIdentifierPart(identity)}:${Number(ordinal)}`;
}

export function createResidueId(chainId, sourceIdentity, ordinal) {
  const identity = sourceIdentity || `generated-${ordinal}`;
  return `${chainId}:component:${normalizeIdentifierPart(identity)}:${Number(ordinal)}`;
}

export function createAtomId(residueId, atomIdentity, sourceOrdinal) {
  return `${residueId}:atom:${normalizeIdentifierPart(atomIdentity)}:${Number(sourceOrdinal)}`;
}

export function createBondId(modelId, atomAId, atomBId) {
  const [lower, upper] = [atomAId, atomBId].sort();
  return `${modelId}:bond:${fnv1a64(`${lower}|${upper}`)}`;
}

export function createInstanceId(modelId, ordinal) {
  return `${modelId}:instance:${Number(ordinal)}`;
}
