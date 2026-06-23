import * as THREE from "three";
import { RigidTransform3D } from "../../domain/molecular/RigidTransform3D.js";

/** Scene projection of one StructureInstance with one temporary manipulation preview. */
export class StructureSceneNode {
  #root = new THREE.Group();
  #representationRoots = new Map();
  #previewId = null;
  #disposed = false;

  constructor(instance) {
    this.instanceId = instance.instanceId;
    this.modelId = instance.modelId;
    this.#root.name = `structure-instance:${instance.instanceId}`;
    this.#root.matrixAutoUpdate = false;
    this.#root.matrix.identity();
    this.syncFromInstance(instance);
  }

  get root() { this.#assertActive(); return this.#root; }
  get representationCount() { this.#assertActive(); return this.#representationRoots.size; }
  get previewId() { return this.#previewId; }

  syncFromInstance(instance) {
    this.#assertActive();
    if (instance.instanceId !== this.instanceId) throw new RangeError("StructureSceneNode instance identity mismatch");
    this.#root.visible = instance.visible;
    this.#root.userData = Object.freeze({
      instanceId: instance.instanceId,
      modelId: instance.modelId,
      selectable: instance.selectable,
      locked: instance.locked,
    });
  }

  beginRigidPreview(previewId) {
    this.#assertActive();
    const key = String(previewId);
    if (this.#previewId && this.#previewId !== key) {
      throw new Error(`Structure scene node already has an active preview: ${this.#previewId}`);
    }
    this.#previewId = key;
    this.#root.matrix.identity();
    this.#root.matrixWorldNeedsUpdate = true;
  }

  updateRigidPreview(previewId, transform) {
    this.#assertActive();
    if (String(previewId) !== this.#previewId) throw new Error("Structure preview identity mismatch");
    this.#root.matrix.fromArray(RigidTransform3D.from(transform).toMatrix4());
    this.#root.matrixWorldNeedsUpdate = true;
  }

  clearRigidPreview(previewId) {
    this.#assertActive();
    if (!this.#previewId) return false;
    if (String(previewId) !== this.#previewId) return false;
    this.#previewId = null;
    this.#root.matrix.identity();
    this.#root.matrixWorldNeedsUpdate = true;
    return true;
  }

  addRepresentationRoot(root) {
    this.#assertActive();
    const key = root.name || root.uuid;
    if (this.#representationRoots.has(key)) throw new Error(`Representation root already exists: ${key}`);
    this.#representationRoots.set(key, root);
    this.#root.add(root);
    return root;
  }

  replaceRepresentationRoot(currentRoot, nextRoot) {
    this.#assertActive();
    if (!currentRoot || !nextRoot) throw new TypeError("Both representation roots are required");
    const currentKey = currentRoot.name || currentRoot.uuid;
    const nextKey = nextRoot.name || nextRoot.uuid;
    if (this.#representationRoots.get(currentKey) !== currentRoot) {
      throw new Error(`Current representation root is not attached: ${currentKey}`);
    }
    if (nextKey !== currentKey && this.#representationRoots.has(nextKey)) {
      throw new Error(`Replacement representation root already exists: ${nextKey}`);
    }
    const childIndex = this.#root.children.indexOf(currentRoot);
    this.#root.remove(currentRoot);
    this.#representationRoots.delete(currentKey);
    try {
      this.#representationRoots.set(nextKey, nextRoot);
      this.#root.add(nextRoot);
      if (childIndex >= 0) {
        const insertedIndex = this.#root.children.indexOf(nextRoot);
        this.#root.children.splice(insertedIndex, 1);
        this.#root.children.splice(Math.min(childIndex, this.#root.children.length), 0, nextRoot);
      }
      return nextRoot;
    } catch (error) {
      this.#representationRoots.delete(nextKey);
      this.#representationRoots.set(currentKey, currentRoot);
      this.#root.add(currentRoot);
      throw error;
    }
  }

  removeRepresentationRoot(root) {
    this.#assertActive();
    const key = root.name || root.uuid;
    if (this.#representationRoots.get(key) !== root) return false;
    this.#root.remove(root);
    return this.#representationRoots.delete(key);
  }

  dispose() {
    if (this.#disposed) return;
    if (this.#root.parent) this.#root.parent.remove(this.#root);
    this.#root.clear();
    this.#representationRoots.clear();
    this.#previewId = null;
    this.#disposed = true;
  }

  #assertActive() {
    if (this.#disposed) throw new Error(`StructureSceneNode is disposed: ${this.instanceId}`);
  }
}
