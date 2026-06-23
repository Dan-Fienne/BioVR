import * as THREE from "three";
import {
  InteractionAppearancePolicy,
  InteractionAppearanceToken,
  InteractionVisualState,
} from "./InteractionAppearancePolicy.js";

const CACHE_LIMIT = 18;
const TRIANGLE_BUDGET = Object.freeze({
  residue: 36_000,
  component: 36_000,
  chain: 160_000,
  protein: 240_000,
});

function finiteVector(vector) {
  return vector && Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z);
}

function descriptorKey(descriptor) {
  if (!descriptor) return "none";
  return [descriptor.kind, descriptor.instanceId, descriptor.chainId ?? "", descriptor.componentId ?? ""].join("|");
}

function ownerMatches(owner, descriptor) {
  if (!owner || !descriptor) return false;
  if (descriptor.kind === "protein") return true;
  const componentIds = Array.isArray(owner.componentIds)
    ? owner.componentIds
    : owner.componentId ? [owner.componentId] : [];
  const chainIds = Array.isArray(owner.chainIds)
    ? owner.chainIds
    : owner.chainId ? [owner.chainId] : [];
  if (descriptor.kind === "chain") return chainIds.includes(descriptor.chainId);
  if (descriptor.kind === "residue" || descriptor.kind === "component") {
    return componentIds.includes(descriptor.componentId);
  }
  return false;
}

function geometrySignature(root, model, instance) {
  const parts = [`c${model.coordinateRevision}`, `i${instance.revision}`];
  root.traverse((object) => {
    if (!object.visible || !object.geometry) return;
    parts.push(`${object.uuid}:${object.geometry.uuid}:${object.count ?? ""}`);
  });
  return parts.join(";");
}

function triangleOwner(geometry, faceIndex, model) {
  const cartoon = geometry.userData?.provrCartoonOwners;
  const nucleic = geometry.userData?.provrNucleicOwners;
  const owners = cartoon ?? nucleic;
  if (owners) {
    const ownerIndex = owners.triangleOwnerIndices?.[faceIndex];
    if (!Number.isInteger(ownerIndex)) return null;
    return Object.freeze({
      componentId: owners.componentIds?.[ownerIndex] ?? null,
      chainId: owners.chainIds?.[ownerIndex] ?? null,
    });
  }

  const surface = geometry.userData?.provrSurfaceOwners;
  if (surface) {
    const componentIds = [];
    const chainIds = [];
    for (let corner = 0; corner < 3; corner += 1) {
      const scalarIndex = faceIndex * 3 + corner;
      const vertexIndex = geometry.index ? geometry.index.getX(scalarIndex) : scalarIndex;
      const ownerAtomIndex = surface.ownerAtomIndices?.[vertexIndex];
      if (!Number.isInteger(ownerAtomIndex)) continue;
      const componentId = surface.componentIds?.[ownerAtomIndex] ?? null;
      const chainId = surface.chainIds?.[ownerAtomIndex] ?? null;
      if (componentId && !componentIds.includes(componentId)) componentIds.push(componentId);
      if (chainId && !chainIds.includes(chainId)) chainIds.push(chainId);
    }
    if (componentIds.length === 0 && chainIds.length === 0) return null;
    return { componentIds, chainIds };
  }

  if (geometry.userData?.provrInteractionOwner) {
    return geometry.userData.provrInteractionOwner;
  }

  if (model && geometry.userData?.componentId) {
    const component = model.topology.getComponent(geometry.userData.componentId);
    return Object.freeze({ componentId: component?.componentId ?? null, chainId: component?.chainId ?? null });
  }
  return null;
}

function appendVertex(positionAttribute, normalAttribute, index, positions, normals, offset = 0) {
  const x = positionAttribute.getX(index);
  const y = positionAttribute.getY(index);
  const z = positionAttribute.getZ(index);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  positions.push(x, y, z);
  if (normalAttribute) {
    const nx = normalAttribute.getX(index);
    const ny = normalAttribute.getY(index);
    const nz = normalAttribute.getZ(index);
    if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
      normals.push(nx, ny, nz);
      if (offset !== 0) {
        positions[positions.length - 3] += nx * offset;
        positions[positions.length - 2] += ny * offset;
        positions[positions.length - 1] += nz * offset;
      }
      return true;
    }
  }
  normals.push(0, 0, 0);
  return true;
}

function extractTriangleGeometry(sourceGeometry, descriptor, model, budget, shellOffset = 0) {
  const position = sourceGeometry.getAttribute("position");
  if (!position?.count) return null;
  const normal = sourceGeometry.getAttribute("normal");
  const index = sourceGeometry.index;
  const triangleCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
  const positions = [];
  const normals = [];
  let accepted = 0;
  for (let face = 0; face < triangleCount && accepted < budget.remaining; face += 1) {
    const owner = triangleOwner(sourceGeometry, face, model);
    if (!ownerMatches(owner, descriptor)) continue;
    const a = index ? index.getX(face * 3) : face * 3;
    const b = index ? index.getX(face * 3 + 1) : face * 3 + 1;
    const c = index ? index.getX(face * 3 + 2) : face * 3 + 2;
    const startLength = positions.length;
    if (!appendVertex(position, normal, a, positions, normals, shellOffset)
      || !appendVertex(position, normal, b, positions, normals, shellOffset)
      || !appendVertex(position, normal, c, positions, normals, shellOffset)) {
      positions.length = startLength;
      normals.length = startLength;
      continue;
    }
    accepted += 1;
  }
  budget.remaining -= accepted;
  if (accepted === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  if (!normal) geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function instanceOwner(metadata, index) {
  if (!metadata) return null;
  return Object.freeze({
    componentIds: metadata.componentIds?.[index] ?? [],
    chainIds: metadata.chainIds?.[index] ?? [],
  });
}

function extractInstanceMesh(source, descriptor, material, scaleFactor) {
  const metadata = source.userData?.provrInteractionInstances;
  if (!metadata || !source.geometry || source.count <= 0) return null;
  const matching = [];
  for (let index = 0; index < source.count; index += 1) {
    if (ownerMatches(instanceOwner(metadata, index), descriptor)) matching.push(index);
  }
  if (matching.length === 0) return null;
  const geometry = source.geometry.clone();
  const mesh = new THREE.InstancedMesh(geometry, material, matching.length);
  mesh.count = matching.length;
  mesh.frustumCulled = false;
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  matching.forEach((sourceIndex, targetIndex) => {
    source.getMatrixAt(sourceIndex, matrix);
    matrix.decompose(position, quaternion, scale);
    scale.multiplyScalar(scaleFactor);
    matrix.compose(position, quaternion, scale);
    mesh.setMatrixAt(targetIndex, matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

function extractLineGeometry(source, descriptor) {
  const metadata = source.userData?.provrInteractionSegments
    ?? source.geometry?.userData?.provrInteractionSegments;
  const position = source.geometry?.getAttribute("position");
  if (!metadata || !position) return null;
  const positions = [];
  const segmentCount = Math.min(metadata.length, Math.floor(position.count / 2));
  for (let segment = 0; segment < segmentCount; segment += 1) {
    if (!ownerMatches(metadata[segment], descriptor)) continue;
    for (const index of [segment * 2, segment * 2 + 1]) {
      positions.push(position.getX(index), position.getY(index), position.getZ(index));
    }
  }
  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function disposeGroup(group) {
  group.traverse((object) => {
    object.geometry?.dispose?.();
  });
  group.clear();
}

class ProjectionCache {
  #root;
  #entries = new Map();
  #activeKey = null;
  #limit;

  constructor(root, limit = CACHE_LIMIT) {
    this.#root = root;
    this.#limit = limit;
  }

  show(key, factory) {
    if (this.#activeKey === key) return this.#entries.get(key)?.group ?? null;
    this.clearActive();
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = Object.freeze({ group: factory() });
      this.#entries.set(key, entry);
      this.#evict();
    } else {
      this.#entries.delete(key);
      entry = Object.freeze({ group: entry.group });
      this.#entries.set(key, entry);
    }
    this.#activeKey = key;
    this.#root.add(entry.group);
    return entry.group;
  }

  clearActive() {
    if (!this.#activeKey) return;
    const entry = this.#entries.get(this.#activeKey);
    if (entry?.group.parent === this.#root) this.#root.remove(entry.group);
    this.#activeKey = null;
  }

  dispose() {
    this.clearActive();
    for (const entry of this.#entries.values()) disposeGroup(entry.group);
    this.#entries.clear();
  }

  diagnostics() {
    return Object.freeze({ entries: this.#entries.size, active: this.#activeKey });
  }

  #evict() {
    while (this.#entries.size > this.#limit) {
      const [oldestKey, oldest] = this.#entries.entries().next().value;
      if (oldestKey === this.#activeKey) break;
      this.#entries.delete(oldestKey);
      disposeGroup(oldest.group);
    }
  }
}

class ProjectionLayer {
  #workspace;
  #canvas;
  #state;
  #root = new THREE.Group();
  #fillMaterial;
  #outlineMaterial;
  #lineMaterial;
  #cache;
  #lastBuild = null;
  #style;
  #visibility = 0;
  #targetVisibility = 0;
  #clearWhenHidden = false;
  #enterMs;
  #exitMs;

  constructor({ workspace, canvas, policy, state, colorToken, highContrast, reducedMotion }) {
    this.#workspace = workspace;
    this.#canvas = canvas;
    this.#state = state;
    this.#style = policy.styleFor(state, { highContrast });
    const motion = policy.motion({ reducedMotion });
    const duration = state === InteractionVisualState.FOCUS
      ? [motion.focusEnterMs, motion.hoverExitMs]
      : state === InteractionVisualState.HOVER
        ? [motion.hoverEnterMs, motion.hoverExitMs]
        : state === InteractionVisualState.SELECTED
          ? [motion.selectionMs, motion.selectionMs]
          : [motion.scopePreviewMs, motion.scopePreviewMs];
    [this.#enterMs, this.#exitMs] = duration;
    const color = policy.color(colorToken);
    this.#root.name = `provr:focus-layer:${state}`;
    this.#root.visible = false;
    this.#fillMaterial = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.#outlineMaterial = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      depthTest: true,
      depthWrite: false,
      side: THREE.BackSide,
      toneMapped: false,
    });
    this.#lineMaterial = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.#cache = new ProjectionCache(this.#root);
  }

  get root() { return this.#root; }

  set(descriptor, anchor) {
    if (!descriptor) {
      this.clear();
      return;
    }
    const instance = this.#workspace.getInstance(descriptor.instanceId);
    const model = descriptor.modelId ? this.#workspace.getModel(descriptor.modelId) : instance ? this.#workspace.getModel(instance.modelId) : null;
    if (!instance || !model || !instance.visible) {
      this.clear({ immediate: true });
      return;
    }
    const node = this.#canvas.requireStructureNode(instance.instanceId);
    node.root.updateWorldMatrix(true, true);
    const signature = geometrySignature(node.root, model, instance);
    const key = `${descriptorKey(descriptor)}|${signature}`;
    const group = this.#cache.show(key, () => this.#build(node.root, model, descriptor, anchor));
    group.visible = true;
    this.#root.visible = true;
    this.#clearWhenHidden = false;
    this.#targetVisibility = 1;
  }

  clear({ immediate = false } = {}) {
    this.#targetVisibility = 0;
    this.#clearWhenHidden = true;
    if (immediate || this.#exitMs === 0) this.#finishHidden();
  }

  update(deltaMs) {
    const duration = this.#targetVisibility > this.#visibility ? this.#enterMs : this.#exitMs;
    if (duration === 0) this.#visibility = this.#targetVisibility;
    else {
      const distance = this.#targetVisibility - this.#visibility;
      const step = Math.min(Math.abs(distance), Math.max(0, deltaMs) / duration);
      this.#visibility += Math.sign(distance) * step;
    }
    const eased = this.#visibility * this.#visibility * (3 - 2 * this.#visibility);
    this.#fillMaterial.opacity = this.#style.fillOpacity * eased;
    this.#outlineMaterial.opacity = this.#style.outlineOpacity * eased;
    this.#lineMaterial.opacity = Math.max(this.#style.fillOpacity, this.#style.outlineOpacity) * eased;
    if (this.#visibility <= 0.001 && this.#targetVisibility === 0) this.#finishHidden();
    return Math.abs(this.#targetVisibility - this.#visibility) > 0.001;
  }

  diagnostics() {
    return Object.freeze({
      state: this.#state,
      visibility: this.#visibility,
      targetVisibility: this.#targetVisibility,
      cache: this.#cache.diagnostics(),
      lastBuild: this.#lastBuild,
    });
  }

  dispose() {
    this.#cache.dispose();
    this.#fillMaterial.dispose();
    this.#outlineMaterial.dispose();
    this.#lineMaterial.dispose();
    this.#root.clear();
  }

  #finishHidden() {
    this.#visibility = 0;
    this.#root.visible = false;
    if (this.#clearWhenHidden) {
      this.#cache.clearActive();
      this.#clearWhenHidden = false;
    }
  }

  #build(sourceRoot, model, descriptor, anchor) {
    const group = new THREE.Group();
    group.name = `provr:focus-projection:${this.#state}:${descriptorKey(descriptor)}`;
    group.raycast = () => {};
    const style = this.#style;
    const budget = { remaining: TRIANGLE_BUDGET[descriptor.kind] ?? TRIANGLE_BUDGET.residue };
    let meshes = 0;
    let instances = 0;
    let lines = 0;
    const inverseMolecular = this.#canvas.molecularStageLayer.matrixWorld.clone().invert();

    sourceRoot.traverse((source) => {
      if (!source.visible || source.userData?.provrInteractionProjection === true) return;
      if (source.isInstancedMesh) {
        const overlay = extractInstanceMesh(source, descriptor, this.#fillMaterial, style.instanceScale);
        if (!overlay) return;
        overlay.name = `${group.name}:instances`;
        overlay.matrixAutoUpdate = false;
        overlay.matrix.copy(inverseMolecular.clone().multiply(source.matrixWorld));
        overlay.userData.provrInteractionProjection = true;
        overlay.raycast = () => {};
        group.add(overlay);
        instances += overlay.count;
        return;
      }
      if (source.isLineSegments) {
        const geometry = extractLineGeometry(source, descriptor);
        if (!geometry) return;
        const line = new THREE.LineSegments(geometry, this.#lineMaterial);
        line.matrixAutoUpdate = false;
        line.matrix.copy(inverseMolecular.clone().multiply(source.matrixWorld));
        line.userData.provrInteractionProjection = true;
        line.raycast = () => {};
        group.add(line);
        lines += geometry.getAttribute("position").count / 2;
        return;
      }
      if (!source.isMesh || !source.geometry || budget.remaining <= 0) return;
      const fillGeometry = extractTriangleGeometry(source.geometry, descriptor, model, budget, 0);
      if (!fillGeometry) return;
      const fill = new THREE.Mesh(fillGeometry, this.#fillMaterial);
      fill.matrixAutoUpdate = false;
      fill.matrix.copy(inverseMolecular.clone().multiply(source.matrixWorld));
      fill.userData.provrInteractionProjection = true;
      fill.raycast = () => {};
      group.add(fill);
      meshes += 1;
      if (style.outlineOpacity > 0 && style.shellOffset > 0) {
        const outlineBudget = { remaining: Number.MAX_SAFE_INTEGER };
        const outlineGeometry = extractTriangleGeometry(source.geometry, descriptor, model, outlineBudget, style.shellOffset);
        if (outlineGeometry) {
          const outline = new THREE.Mesh(outlineGeometry, this.#outlineMaterial);
          outline.matrixAutoUpdate = false;
          outline.matrix.copy(fill.matrix);
          outline.userData.provrInteractionProjection = true;
          outline.raycast = () => {};
          group.add(outline);
        }
      }
    });

    if (group.children.length === 0 && anchor?.molecularPosition && finiteVector(anchor.molecularPosition)) {
      const radius = this.#state === InteractionVisualState.SELECTED ? 0.24 : 0.19;
      const geometry = new THREE.TorusGeometry(radius, 0.035, 8, 28);
      geometry.rotateX(Math.PI / 2);
      const marker = new THREE.Mesh(geometry, this.#outlineMaterial);
      marker.position.copy(anchor.molecularPosition);
      marker.userData.provrInteractionProjection = true;
      marker.raycast = () => {};
      group.add(marker);
    }

    this.#lastBuild = Object.freeze({
      descriptor: descriptorKey(descriptor),
      meshes,
      instances,
      lines,
      triangleBudgetRemaining: budget.remaining,
      truncated: budget.remaining === 0,
    });
    return group;
  }
}

/**
 * Representation-aware, non-authoritative molecular feedback projection.
 * It uses existing residue/triangle/instance ownership metadata and never
 * modifies scientific colors, topology, coordinates, or Selection state.
 */
export class MolecularFocusOverlay {
  #root = new THREE.Group();
  #layers;
  #policy;
  #canvas;
  #unsubscribeRender;
  #lastTick = performance.now();
  #disposed = false;
  #highContrast;
  #reducedMotion;

  constructor({ workspace, canvas, policy = new InteractionAppearancePolicy(), windowObject = window }) {
    if (!workspace) throw new TypeError("MolecularFocusOverlay requires MolecularWorkspace");
    if (!canvas) throw new TypeError("MolecularFocusOverlay requires MolecularCanvas");
    this.#policy = policy;
    this.#canvas = canvas;
    this.#highContrast = Boolean(windowObject.matchMedia?.("(prefers-contrast: more)")?.matches);
    this.#reducedMotion = Boolean(windowObject.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    this.#root.name = "provr:molecular-focus-projection";
    this.#root.userData.provrInteractionProjection = true;
    this.#layers = Object.freeze({
      focus: new ProjectionLayer({
        workspace, canvas, policy, state: InteractionVisualState.FOCUS,
        colorToken: InteractionAppearanceToken.FOCUS_COLOR,
        highContrast: this.#highContrast, reducedMotion: this.#reducedMotion,
      }),
      hover: new ProjectionLayer({
        workspace, canvas, policy, state: InteractionVisualState.HOVER,
        colorToken: InteractionAppearanceToken.HOVER_COLOR, highContrast: this.#highContrast, reducedMotion: this.#reducedMotion,
      }),
      selected: new ProjectionLayer({
        workspace, canvas, policy, state: InteractionVisualState.SELECTED,
        colorToken: InteractionAppearanceToken.SELECTED_COLOR, highContrast: this.#highContrast, reducedMotion: this.#reducedMotion,
      }),
      scope: new ProjectionLayer({
        workspace, canvas, policy, state: InteractionVisualState.SCOPE_PREVIEW,
        colorToken: InteractionAppearanceToken.SCOPE_PREVIEW_COLOR, highContrast: this.#highContrast, reducedMotion: this.#reducedMotion,
      }),
    });
    this.#root.add(
      this.#layers.scope.root,
      this.#layers.selected.root,
      this.#layers.hover.root,
      this.#layers.focus.root,
    );
    this.#unsubscribeRender = this.#canvas.subscribeRender(() => this.#update());
  }

  get root() { return this.#root; }

  setFocus(target, anchor) { this.#setLayer(this.#layers.focus, target, anchor); }
  setHover(target, anchor) { this.#setLayer(this.#layers.hover, target, anchor); }
  setSelection(target, anchor) { this.#setLayer(this.#layers.selected, target, anchor); }
  setScopePreview(scope, anchor) { this.#setLayer(this.#layers.scope, scope, anchor); }
  clearFocus(options) { this.#clearLayer(this.#layers.focus, options); }
  clearHover(options) { this.#clearLayer(this.#layers.hover, options); }
  clearSelection(options) { this.#clearLayer(this.#layers.selected, options); }
  clearScopePreview(options) { this.#clearLayer(this.#layers.scope, options); }

  hide() {
    this.clearFocus();
    this.clearHover();
    this.clearSelection();
    this.clearScopePreview();
  }

  diagnostics() {
    return Object.freeze({
      signature: "provr_molecular_focus_projection_v1",
      highContrast: this.#highContrast,
      reducedMotion: this.#reducedMotion,
      layer: "molecular_workspace",
      inheritsWorkspaceScale: true,
      appearance: this.#policy.diagnostics(),
      focus: this.#layers.focus.diagnostics(),
      hover: this.#layers.hover.diagnostics(),
      selected: this.#layers.selected.diagnostics(),
      scope: this.#layers.scope.diagnostics(),
    });
  }

  dispose() {
    if (this.#disposed) return;
    this.#unsubscribeRender?.();
    this.#unsubscribeRender = null;
    for (const layer of Object.values(this.#layers)) layer.dispose();
    if (this.#root.parent) this.#root.parent.remove(this.#root);
    this.#root.clear();
    this.#disposed = true;
  }

  #setLayer(layer, descriptor, anchor) {
    this.#assertActive();
    layer.set(descriptor, anchor);
    this.#canvas.scheduleRender();
  }

  #clearLayer(layer, options) {
    if (this.#disposed) return;
    layer.clear(options);
    this.#canvas.scheduleRender();
  }

  #update() {
    if (this.#disposed) return;
    const now = performance.now();
    const delta = Math.max(0, Math.min(80, now - this.#lastTick));
    this.#lastTick = now;
    let animating = false;
    for (const layer of Object.values(this.#layers)) animating = layer.update(delta) || animating;
    if (animating) this.#canvas.scheduleRender();
  }

  #assertActive() {
    if (this.#disposed) throw new Error("MolecularFocusOverlay is disposed");
  }
}
