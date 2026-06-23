import * as THREE from "three";

/** Reusable preview state for already-built objects that can move as one rigid target partition. */
export class TargetRigidObjectPreview {
  #previewId = null;
  #objects = [];
  #baseMatrices = [];

  get active() { return this.#previewId != null; }

  begin(previewId, objects) {
    const key = String(previewId);
    if (this.#previewId && this.#previewId !== key) throw new Error("A target rigid object preview is already active");
    this.#previewId = key;
    this.#objects = [...objects];
    this.#baseMatrices = this.#objects.map((object) => {
      object.updateMatrix();
      return object.matrix.clone();
    });
    return this.#objects.length;
  }

  update(previewId, transformMatrix) {
    if (String(previewId) !== this.#previewId) throw new Error("Target rigid object preview identity mismatch");
    const matrix = transformMatrix instanceof THREE.Matrix4
      ? transformMatrix
      : new THREE.Matrix4().fromArray(transformMatrix);
    this.#objects.forEach((object, index) => {
      object.matrixAutoUpdate = false;
      object.matrix.copy(matrix).multiply(this.#baseMatrices[index]);
      object.matrixWorldNeedsUpdate = true;
    });
    return this.#objects.length;
  }

  clear(previewId, { commit = false } = {}) {
    if (String(previewId) !== this.#previewId) return false;
    if (!commit) {
      this.#objects.forEach((object, index) => {
        object.matrixAutoUpdate = false;
        object.matrix.copy(this.#baseMatrices[index]);
        object.matrixWorldNeedsUpdate = true;
      });
    }
    this.#previewId = null;
    this.#objects = [];
    this.#baseMatrices = [];
    return true;
  }
}
