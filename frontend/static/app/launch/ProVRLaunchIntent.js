export const ProVRLaunchIntentKind = Object.freeze({
  NONE: "none",
  BLANK_DESIGN: "blank-design",
  SERVER_STRUCTURE: "server-structure",
  SNAPSHOT: "snapshot",
  IMMEDIATE_TEXT: "immediate-text",
  FIXTURE: "fixture",
});

export const StartupDocumentKind = Object.freeze({
  NONE: "none",
  BLANK_DESIGN: "blank-design",
  DEFERRED_TEXT: "deferred-text",
  TEXT: "text",
  FIXTURE: "fixture",
});

export const ImmersiveEmptySceneMode = Object.freeze({
  BLANK_DESIGN: "blank-design",
  STRUCTURE_LOADING: "structure-loading",
});

function normalizeNonEmptyString(value, name) {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new TypeError(`${name} is required`);
  return normalized;
}

function normalizeTextSource(source) {
  if (!source || typeof source.text !== "string" || typeof source.sourceName !== "string") {
    throw new TypeError("A restorable structure source is required for VR launch");
  }
  const text = source.text;
  const sourceName = normalizeNonEmptyString(source.sourceName, "sourceName");
  if (!text.trim()) throw new TypeError("A restorable structure source is required for VR launch");
  return Object.freeze({ text, sourceName });
}

export function createEmptyStartupDocument() {
  return Object.freeze({
    kind: StartupDocumentKind.NONE,
    launchIntent: ProVRLaunchIntentKind.NONE,
  });
}

export function createBlankDesignStartupDocument() {
  return Object.freeze({
    kind: StartupDocumentKind.BLANK_DESIGN,
    launchIntent: ProVRLaunchIntentKind.BLANK_DESIGN,
  });
}

export function createTextStartupDocument(source, { launchIntent = ProVRLaunchIntentKind.IMMEDIATE_TEXT } = {}) {
  const normalized = normalizeTextSource(source);
  return Object.freeze({
    kind: StartupDocumentKind.TEXT,
    launchIntent,
    text: normalized.text,
    sourceName: normalized.sourceName,
  });
}

export function createDeferredTextStartupDocument({
  sourceName,
  loadSource,
  launchIntent,
  purpose,
}) {
  if (typeof loadSource !== "function") {
    throw new TypeError("Deferred structure startup requires a source loader");
  }
  const normalizedName = normalizeNonEmptyString(sourceName || "structure", "sourceName");
  const normalizedIntent = String(launchIntent || ProVRLaunchIntentKind.SERVER_STRUCTURE);
  return Object.freeze({
    kind: StartupDocumentKind.DEFERRED_TEXT,
    launchIntent: normalizedIntent,
    sourceName: normalizedName,
    purpose: String(purpose || normalizedIntent),
    loadSource: async () => createTextStartupDocument(await loadSource(), { launchIntent: normalizedIntent }),
  });
}

export function createFixtureStartupDocument(path) {
  return Object.freeze({
    kind: StartupDocumentKind.FIXTURE,
    launchIntent: ProVRLaunchIntentKind.FIXTURE,
    path,
  });
}

export function normalizeStartupDocument(startupDocument) {
  const startup = startupDocument ?? createEmptyStartupDocument();
  switch (startup.kind) {
    case StartupDocumentKind.NONE:
      return createEmptyStartupDocument();
    case StartupDocumentKind.BLANK_DESIGN:
      return createBlankDesignStartupDocument();
    case StartupDocumentKind.TEXT:
      return createTextStartupDocument(startup, {
        launchIntent: startup.launchIntent || ProVRLaunchIntentKind.IMMEDIATE_TEXT,
      });
    case StartupDocumentKind.DEFERRED_TEXT:
      return createDeferredTextStartupDocument({
        sourceName: startup.sourceName,
        loadSource: startup.loadSource,
        launchIntent: startup.launchIntent || startup.purpose || ProVRLaunchIntentKind.SERVER_STRUCTURE,
        purpose: startup.purpose,
      });
    case StartupDocumentKind.FIXTURE:
      return createFixtureStartupDocument(startup.path);
    default:
      throw new RangeError(`Unknown startup document kind: ${startup.kind}`);
  }
}

export function isDeferredTextStartupDocument(startupDocument) {
  return startupDocument?.kind === StartupDocumentKind.DEFERRED_TEXT;
}

export function createImmersiveStartupPlan(startupDocument) {
  const startup = normalizeStartupDocument(startupDocument);
  let emptySceneMode = null;
  let deferredStructureLoad = false;
  if (startup.kind === StartupDocumentKind.BLANK_DESIGN) {
    emptySceneMode = ImmersiveEmptySceneMode.BLANK_DESIGN;
  } else if (startup.kind === StartupDocumentKind.DEFERRED_TEXT) {
    emptySceneMode = ImmersiveEmptySceneMode.STRUCTURE_LOADING;
    deferredStructureLoad = true;
  }
  return Object.freeze({
    startupDocument: startup,
    launchIntent: startup.launchIntent || ProVRLaunchIntentKind.NONE,
    emptySceneMode,
    deferredStructureLoad,
    requiresVisibleStructureBeforeImmersive: emptySceneMode == null,
  });
}
