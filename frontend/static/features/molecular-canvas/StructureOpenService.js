const ACCEPTED_EXTENSIONS = new Set(["pdb", "ent", "cif", "mmcif"]);

export class StructureOpenService {
  constructor({ maximumBytes = 32 * 1024 * 1024 } = {}) { this.maximumBytes = maximumBytes; }

  async read(file, { signal } = {}) {
    if (!(file instanceof File)) throw new TypeError("A browser File is required");
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!ACCEPTED_EXTENSIONS.has(extension)) throw new RangeError(`Unsupported structure extension: .${extension}`);
    if (file.size > this.maximumBytes) throw new RangeError(`Structure file exceeds ${this.maximumBytes} bytes`);
    if (signal?.aborted) throw new DOMException("Structure read aborted", "AbortError");
    const text = await file.text();
    if (signal?.aborted) throw new DOMException("Structure read aborted", "AbortError");
    return Object.freeze({ text, sourceName: file.name, byteLength: file.size });
  }
}
