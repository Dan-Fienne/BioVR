function defaultYield() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Parses acquired structure text, then delegates the authoritative commit to ProjectSession. */
export class MolecularImportCoordinator {
  #workspaceController;
  #importer;
  #onPhase;
  #yieldToBrowser;

  constructor({
    workspaceController,
    importer,
    onPhase = () => {},
    yieldToBrowser = defaultYield,
  }) {
    if (!workspaceController || typeof workspaceController.importStructure !== "function") {
      throw new TypeError("MolecularImportCoordinator requires MolecularWorkspaceController");
    }
    if (!importer || typeof importer.importText !== "function") {
      throw new TypeError("MolecularImportCoordinator requires StructureImporter");
    }
    if (typeof onPhase !== "function") throw new TypeError("onPhase must be a function");
    if (typeof yieldToBrowser !== "function") throw new TypeError("yieldToBrowser must be a function");
    this.#workspaceController = workspaceController;
    this.#importer = importer;
    this.#onPhase = onPhase;
    this.#yieldToBrowser = yieldToBrowser;
  }

  async importAndCommit({ text, sourceName, setActive = true }) {
    this.#phase(`正在解析 ${sourceName}…`);
    await this.#yieldToBrowser();
    const importResult = this.#importer.importText({ text, sourceName });

    this.#phase(`正在验证并提交 ${sourceName}…`);
    await this.#yieldToBrowser();
    return this.#workspaceController.importStructure(importResult, {
      setActive,
      source: "structure-import",
    });
  }

  #phase(message) { this.#onPhase(String(message)); }
}
