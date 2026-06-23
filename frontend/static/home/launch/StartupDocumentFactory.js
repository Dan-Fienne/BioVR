import {
  ProVRLaunchIntentKind,
  createBlankDesignStartupDocument,
  createDeferredTextStartupDocument,
} from "../../app/launch/ProVRLaunchIntent.js?v=0.15.8";
import { requireStructureId } from "./LaunchSourceCache.js?v=0.15.8";

function structureDisplayName(structure) {
  const candidates = [structure?.filename, structure?.original_filename, structure?.name];
  for (const value of candidates) {
    const normalized = String(value ?? "").trim();
    if (normalized) return normalized;
  }
  return "structure";
}

export class StartupDocumentFactory {
  blankDesign() {
    return createBlankDesignStartupDocument();
  }

  serverStructure(structure, { loadSource }) {
    const id = requireStructureId(structure);
    return createDeferredTextStartupDocument({
      sourceName: structureDisplayName({ ...structure, id }),
      launchIntent: ProVRLaunchIntentKind.SERVER_STRUCTURE,
      purpose: "server-structure",
      loadSource,
    });
  }

  snapshot(file, { loadSource }) {
    const sourceName = String(file?.name ?? "snapshot.provr").trim() || "snapshot.provr";
    return createDeferredTextStartupDocument({
      sourceName,
      launchIntent: ProVRLaunchIntentKind.SNAPSHOT,
      purpose: "snapshot",
      loadSource,
    });
  }
}
