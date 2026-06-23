import * as THREE from "three";
import { AtomSphereRepresentation } from "./AtomSphereRepresentation.js";
import { BondCylinderRepresentation } from "./BondCylinderRepresentation.js";
import { PolymerTraceRepresentation } from "./PolymerTraceRepresentation.js";
import { CartoonRepresentation } from "../high-fidelity/cartoon/CartoonRepresentation.js";
import { NucleicRepresentation } from "../high-fidelity/nucleic/NucleicRepresentation.js";
import { LineRepresentation } from "../high-fidelity/line/LineRepresentation.js";
import { SurfaceRepresentation } from "../high-fidelity/surface/SurfaceRepresentation.js";
import { MolecularColorSystem } from "../high-fidelity/color/MolecularColorSystem.js";
import { RepresentationQualityProfile } from "../high-fidelity/quality/RepresentationQualityProfile.js";
import { MolecularVisualScope } from "./PrimitiveUtilities.js";

function mergeDiagnostics(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "number" && typeof target[key] === "number") target[key] += value;
    else if (target[key] == null) target[key] = value;
    else if (typeof value === "object" && value && typeof target[key] === "object" && target[key]) {
      target[key] = { ...target[key], ...value };
    } else target[key] = value;
  }
  return target;
}

/** Composite projection layering permanent primitives and high-fidelity molecular views. */
export class CompositeStructureRepresentation {
  #model;
  #instance;
  #spec;
  #pickRegistry;
  #visualPolicy;
  #intentProfile;
  #root = new THREE.Group();
  #children = [];
  #colorSystem = new MolecularColorSystem();
  #qualityProfile;

  constructor({ model, instance, spec, pickRegistry, visualPolicy, intentProfile }) {
    this.#model = model;
    this.#instance = instance;
    this.#spec = spec;
    this.#pickRegistry = pickRegistry;
    this.#visualPolicy = visualPolicy;
    this.#intentProfile = intentProfile;
    this.#qualityProfile = RepresentationQualityProfile.for(spec.quality);
    this.#root.name = `${spec.representationId}:root`;
  }

  get root() { return this.#root; }

  async build() {
    const factories = [];
    if (this.#spec.filter.cartoonVisible !== false && this.#spec.style.hasProtein) {
      factories.push(() => this.#create(CartoonRepresentation));
    }
    if (this.#spec.filter.nucleicVisible !== false && this.#spec.style.hasNucleic) {
      factories.push(() => this.#create(NucleicRepresentation));
    }
    if (this.#spec.filter.polymerTraceVisible === true) {
      factories.push(() => this.#create(PolymerTraceRepresentation));
    }
    if (this.#spec.filter.lineVisible === true) {
      factories.push(() => this.#create(LineRepresentation));
    }
    if (this.#spec.filter.bondsVisible !== false) {
      factories.push(() => this.#create(BondCylinderRepresentation, { scope: MolecularVisualScope.POLYMER }));
    }
    if (this.#spec.filter.atomsVisible !== false) {
      factories.push(() => this.#create(AtomSphereRepresentation, { scope: MolecularVisualScope.POLYMER }));
    }
    if (this.#spec.filter.heterogenVisible !== false) {
      factories.push(() => this.#create(BondCylinderRepresentation, { scope: MolecularVisualScope.HETEROGEN }));
      factories.push(() => this.#create(AtomSphereRepresentation, { scope: MolecularVisualScope.HETEROGEN }));
    }
    if (this.#spec.filter.surfaceVisible === true) {
      factories.push(() => this.#create(SurfaceRepresentation));
    }

    try {
      for (const factory of factories) {
        const child = factory();
        const result = await child.build();
        this.#children.push(Object.freeze({ child, root: result.root, surface: child instanceof SurfaceRepresentation }));
        this.#root.add(result.root);
      }
      this.#root.visible = this.#spec.visible;
      // The composite owns every child and every child owns its Three.js resources.
      // Returning those resources to the outer lifecycle would cause double-dispose.
      return Object.freeze({ root: this.#root, resources: Object.freeze([]) });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  updateCoordinates() {
    for (const record of this.#children) {
      record.child.updateCoordinates();
      if (!record.surface) this.#resetRootTransform(record.root);
    }
  }

  applyRigidCoordinateTransform(transformMatrix, { coordinateRevision } = {}) {
    const matrix = transformMatrix instanceof THREE.Matrix4
      ? transformMatrix
      : new THREE.Matrix4().fromArray(transformMatrix);
    for (const record of this.#children) {
      if (record.surface) {
        // Surface keeps the final preview pose while its authoritative-coordinate rebuild runs.
        record.child.applyRigidCoordinateTransform(matrix, { coordinateRevision });
        continue;
      }
      // Non-Surface projections normalize immediately from authoritative coordinates.
      // Persistent runtime matrices would become a second position authority and would
      // compose incorrectly when a later partial target is manipulated.
      record.child.updateCoordinates();
      this.#resetRootTransform(record.root);
    }
  }

  beginTargetRigidPreview(target, previewId) {
    const outcomes = [];
    const started = [];
    try {
      for (const { child } of this.#children) {
        if (typeof child.beginTargetRigidPreview !== "function") continue;
        outcomes.push(child.beginTargetRigidPreview(target, previewId));
        started.push(child);
      }
      return Object.freeze(outcomes);
    } catch (error) {
      for (const child of started.reverse()) {
        try { child.clearTargetRigidPreview?.(target, previewId, { commit: false }); } catch { /* preserve begin failure */ }
      }
      throw error;
    }
  }

  updateTargetRigidPreview(target, previewId, transformMatrix) {
    const outcomes = [];
    for (const { child } of this.#children) {
      if (typeof child.updateTargetRigidPreview === "function") {
        outcomes.push(child.updateTargetRigidPreview(target, previewId, transformMatrix));
      }
    }
    return Object.freeze(outcomes);
  }

  clearTargetRigidPreview(target, previewId, options = {}) {
    const outcomes = [];
    for (const { child } of this.#children) {
      if (typeof child.clearTargetRigidPreview === "function") {
        outcomes.push(child.clearTargetRigidPreview(target, previewId, options));
      }
    }
    return Object.freeze(outcomes);
  }

  beginTargetCoordinatePreview(target, previewId, preview) {
    const outcomes = [];
    const started = [];
    try {
      for (const { child } of this.#children) {
        if (typeof child.beginTargetCoordinatePreview !== "function") continue;
        outcomes.push(child.beginTargetCoordinatePreview(target, previewId, preview));
        started.push(child);
      }
      return Object.freeze(outcomes);
    } catch (error) {
      for (const child of started.reverse()) {
        try { child.clearTargetCoordinatePreview?.(target, previewId); } catch { /* preserve begin failure */ }
      }
      throw error;
    }
  }

  updateTargetCoordinatePreview(target, previewId, preview) {
    const outcomes = [];
    for (const { child } of this.#children) {
      if (typeof child.updateTargetCoordinatePreview === "function") {
        outcomes.push(child.updateTargetCoordinatePreview(target, previewId, preview));
      }
    }
    return Object.freeze(outcomes);
  }

  clearTargetCoordinatePreview(target, previewId) {
    const outcomes = [];
    for (const { child } of this.#children) {
      if (typeof child.clearTargetCoordinatePreview === "function") {
        outcomes.push(child.clearTargetCoordinatePreview(target, previewId));
      }
    }
    return Object.freeze(outcomes);
  }

  async commitTargetCoordinateChange(
    target,
    transformMatrix,
    { coordinateRevision, previewId = null, coordinateCandidate = false } = {},
  ) {
    const outcomes = [];
    for (const { child } of this.#children) {
      if (typeof child.commitTargetCoordinateChange === "function") {
        outcomes.push(await child.commitTargetCoordinateChange(target, transformMatrix, {
          coordinateRevision,
          previewId,
          coordinateCandidate,
        }));
      } else {
        child.updateCoordinates();
        outcomes.push(Object.freeze({ updated: true, rebuildRequired: true }));
      }
    }
    return Object.freeze(outcomes);
  }

  setVisible(visible) {
    this.#root.visible = Boolean(visible);
    for (const { child } of this.#children) child.setVisible(visible);
  }

  diagnostics() {
    const result = {
      representationQuality: this.#spec.quality,
      intent: this.#spec.style.intent,
      heterogenLayerVisible: this.#spec.filter.heterogenVisible !== false,
    };
    for (const { child } of this.#children) mergeDiagnostics(result, child.diagnostics());
    result.atoms = (result.polymerAtoms ?? 0) + (result.heterogenAtoms ?? 0);
    result.bonds = (result.polymerBonds ?? 0) + (result.heterogenBonds ?? 0);
    return Object.freeze(result);
  }

  dispose() {
    for (const { child } of [...this.#children].reverse()) child.dispose();
    this.#children.length = 0;
    if (this.#root.parent) this.#root.parent.remove(this.#root);
    this.#root.clear();
  }


  #resetRootTransform(root) {
    root.matrixAutoUpdate = false;
    root.matrix.identity();
    root.matrixWorldNeedsUpdate = true;
  }

  #create(Constructor, overrides = {}) {
    return new Constructor({
      model: this.#model,
      instance: this.#instance,
      spec: this.#spec,
      pickRegistry: this.#pickRegistry,
      visualPolicy: this.#visualPolicy,
      intentProfile: this.#intentProfile,
      colorSystem: this.#colorSystem,
      qualityProfile: this.#qualityProfile,
      intent: this.#spec.style.intent,
      ...overrides,
    });
  }
}
