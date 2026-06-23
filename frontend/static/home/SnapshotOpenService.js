const SNAPSHOT_SCHEMA = "provr.snapshot";
const SNAPSHOT_VERSION = 1;

export class SnapshotOpenService {
  async read(file) {
    if (!(file instanceof File)) throw new TypeError("Choose a ProVR snapshot file.");
    if (!file.name.toLowerCase().endsWith(".provr")) {
      throw new RangeError("Choose a .provr snapshot file.");
    }
    let payload;
    try {
      payload = JSON.parse(await file.text());
    } catch (error) {
      throw new TypeError("This snapshot is not valid JSON.", { cause: error });
    }
    if (payload?.schema !== SNAPSHOT_SCHEMA || payload?.version !== SNAPSHOT_VERSION) {
      throw new RangeError("This snapshot format is not supported by this ProVR version.");
    }
    const source = payload?.source;
    if (typeof source?.name !== "string" || !source.name.trim()) {
      throw new TypeError("The snapshot does not include a restorable structure name.");
    }
    if (typeof source?.text !== "string" || !source.text.trim()) {
      throw new TypeError("The snapshot does not include restorable structure text.");
    }
    return Object.freeze({
      text: source.text,
      sourceName: source.name,
      snapshotName: file.name,
    });
  }
}
