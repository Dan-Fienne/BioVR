import { MolecularTargetKind, SelectionScopeKind } from "../InteractionConstants.js";

function freezeScope(scope) {
  return scope ? Object.freeze({ ...scope }) : null;
}

function chainLabel(chain) {
  const source = chain?.sourceIdentifiers ?? {};
  return source.sourceChainId || source.authAsymId || source.labelAsymId || chain?.chainId || "?";
}

/** Builds the stable Protein / Chain / Residue hierarchy consumed by the future Scope Ring. */
export class ScopeHierarchyResolver {
  #workspace;

  constructor({ workspace }) {
    if (!workspace) throw new TypeError("ScopeHierarchyResolver requires MolecularWorkspace");
    this.#workspace = workspace;
  }

  resolve(target) {
    if (!target) return Object.freeze({ protein: null, chain: null, residue: null, component: null });
    const instance = this.#workspace.requireInstance(target.instanceId);
    const model = this.#workspace.requireModel(target.modelId);
    const chain = target.chainId ? model.topology.getChain(target.chainId) : null;
    const component = target.componentId ? model.topology.getComponent(target.componentId) : null;
    const protein = freezeScope({
      kind: SelectionScopeKind.PROTEIN,
      documentId: target.documentId,
      modelId: target.modelId,
      instanceId: target.instanceId,
      label: instance.displayName,
    });
    const chainScope = chain ? freezeScope({
      kind: SelectionScopeKind.CHAIN,
      documentId: target.documentId,
      modelId: target.modelId,
      instanceId: target.instanceId,
      chainId: chain.chainId,
      label: chainLabel(chain),
    }) : null;
    const residue = component && target.kind === MolecularTargetKind.RESIDUE ? freezeScope({
      kind: SelectionScopeKind.RESIDUE,
      documentId: target.documentId,
      modelId: target.modelId,
      instanceId: target.instanceId,
      chainId: component.chainId,
      componentId: component.componentId,
      label: target.label,
    }) : null;
    const componentScope = component ? freezeScope({
      kind: SelectionScopeKind.COMPONENT,
      documentId: target.documentId,
      modelId: target.modelId,
      instanceId: target.instanceId,
      chainId: component.chainId,
      componentId: component.componentId,
      label: target.label,
    }) : null;
    return Object.freeze({ protein, chain: chainScope, residue, component: componentScope });
  }
}
