const SUPPORTED = new Map([
  [Float64Array, "float64"],
  [Float32Array, "float32"],
  [Uint32Array, "uint32"],
  [Uint16Array, "uint16"],
  [Uint8Array, "uint8"],
]);

const CONSTRUCTORS = new Map([...SUPPORTED.entries()].map(([constructor, name]) => [name, constructor]));

/** Immutable, bounded binary payload retained by one CommandHistoryEntry. */
export class CommandHistoryArtifact {
  #values;

  constructor(values) {
    const type = [...SUPPORTED.keys()].find((constructor) => values instanceof constructor);
    if (!type) throw new TypeError("Command history artifacts must use a supported typed array");
    this.type = SUPPORTED.get(type);
    this.length = values.length;
    this.#values = new type(values);
    this.byteLength = this.#values.byteLength;
    Object.freeze(this);
  }

  copy() {
    const Constructor = CONSTRUCTORS.get(this.type);
    return new Constructor(this.#values);
  }

  metadata() {
    return Object.freeze({ type: this.type, length: this.length, byteLength: this.byteLength });
  }
}
