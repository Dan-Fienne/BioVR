import { PolymerType } from "../domain/molecular/MolecularConstants.js";
import { ProductIntent } from "../app/ProductIntent.js";
import { RepresentationQuality } from "./RepresentationConstants.js";
import { RepresentationSpec } from "./RepresentationSpec.js";
import { IntentVisualPolicy } from "./style/IntentVisualPolicy.js";

/** Maps molecular semantics and a product lens to a persistable visual request. */
export class RepresentationPolicy {
  #intentPolicy = new IntentVisualPolicy();

  createDefaultSpec(instance, model, intent = ProductIntent.DESIGN) {
    model.assertIntegrity();
    instance.assertIntegrity();
    const statistics = model.topology.statistics();
    const profile = this.#intentPolicy.profileFor(intent);
    const atomCount = model.topology.atomCount;
    const quality = atomCount > 50000 ? RepresentationQuality.INTERACTIVE
      : atomCount > 15000 ? RepresentationQuality.BALANCED
        : RepresentationQuality.PRESENTATION;
    const hasProtein = model.topology.getChainsByPolymerType(PolymerType.PROTEIN).length > 0;
    const hasDna = model.topology.getChainsByPolymerType(PolymerType.DNA).length > 0;
    const hasRna = model.topology.getChainsByPolymerType(PolymerType.RNA).length > 0;
    const hasNucleic = [PolymerType.DNA, PolymerType.RNA, PolymerType.DNA_RNA_HYBRID]
      .some((polymerType) => model.topology.getChainsByPolymerType(polymerType).length > 0);
    const atomFallbackRequired = !hasProtein && !hasNucleic && atomCount > 0;
    const filter = {
      waterVisible: false,
      atomsVisible: atomFallbackRequired,
      bondsVisible: atomFallbackRequired,
      heterogenVisible: atomFallbackRequired,
      polymerTraceVisible: false,
      cartoonVisible: hasProtein && profile.cartoonVisible,
      nucleicVisible: !hasProtein && hasNucleic && profile.nucleicVisible,
      lineVisible: false,
      surfaceVisible: false,
      componentTypes: Object.freeze({ ...statistics.componentsByType }),
      polymerTypes: Object.freeze({ ...statistics.chainsByPolymerType }),
    };
    const style = {
      intent,
      colorMode: "semantic",
      atomFallbackRequired,
      hasProtein,
      hasDna,
      hasRna,
      hasNucleic,
    };
    return new RepresentationSpec({
      representationId: `representation:${instance.instanceId}:primary`,
      instanceId: instance.instanceId,
      filter,
      style,
      quality,
      visible: true,
      pickable: instance.selectable,
    });
  }
}
