function collectSceneResources(scene) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();

  scene?.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    const objectMaterials = Array.isArray(object.material)
      ? object.material
      : object.material
        ? [object.material]
        : [];
    for (const material of objectMaterials) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value?.isTexture) textures.add(value);
      }
    }
  });

  return Object.freeze({
    geometries: geometries.size,
    materials: materials.size,
    textures: textures.size,
  });
}

/** Stable diagnostics based on ProVR-owned scene resources plus advisory renderer telemetry. */
export class CanvasDiagnostics {
  constructor(canvas) { this.canvas = canvas; }

  snapshot() {
    const renderer = this.canvas.renderer;
    const info = renderer?.info;
    const owned = collectSceneResources(this.canvas.scene);
    return Object.freeze({
      contextState: this.canvas.contextState,
      xrPresenting: this.canvas.xrPresenting,
      structureRoots: this.canvas.structureNodeCount,
      molecularStageLayers: this.canvas.scene?.children.filter(
        (child) => child.name === "provr:molecular-stage-layer",
      ).length ?? 0,
      spatialUiLayers: this.canvas.scene?.children.filter(
        (child) => child.name === "provr:spatial-ui-layer",
      ).length ?? 0,
      renderObservers: this.canvas.renderObserverCount,
      width: renderer?.domElement.width ?? 0,
      height: renderer?.domElement.height ?? 0,
      renderCalls: info?.render.calls ?? 0,
      triangles: info?.render.triangles ?? 0,
      lines: info?.render.lines ?? 0,
      points: info?.render.points ?? 0,
      geometries: owned.geometries,
      materials: owned.materials,
      textures: owned.textures,
      rendererGeometries: info?.memory.geometries ?? 0,
      rendererTextures: info?.memory.textures ?? 0,
      lastRenderDurationMs: this.canvas.lastRenderDurationMs,
    });
  }
}
