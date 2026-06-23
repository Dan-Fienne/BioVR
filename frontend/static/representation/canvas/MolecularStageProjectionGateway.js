/** Stable projection port for view-only Molecular Stage state. */
export class MolecularStageProjectionGateway {
  #canvas = null;
  #bindingRevision = 0;

  get bound() { return this.#canvas != null; }

  bind(canvas) {
    if (!canvas) throw new TypeError("MolecularStageProjectionGateway requires MolecularCanvas");
    if (this.#canvas && this.#canvas !== canvas) throw new Error("MolecularStageProjectionGateway is already bound");
    this.#canvas = canvas;
    this.#bindingRevision += 1;
  }

  unbind(canvas) {
    if (this.#canvas !== canvas) return false;
    this.#canvas = null;
    this.#bindingRevision += 1;
    return true;
  }

  apply(snapshot) {
    if (!this.#canvas) return false;
    this.#canvas.applyMolecularStage(snapshot);
    return true;
  }

  diagnostics() {
    return Object.freeze({ bound: this.bound, bindingRevision: this.#bindingRevision });
  }
}
