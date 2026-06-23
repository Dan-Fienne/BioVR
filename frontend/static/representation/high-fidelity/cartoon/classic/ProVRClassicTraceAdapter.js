import { SecondaryStructureType } from "../../../../domain/molecular/MolecularConstants.js";

function vec3ToArray(vector) {
  return [Number(vector.x), Number(vector.y), Number(vector.z)];
}

function residueLabel(component) {
  const auth = component.sourceIdentifiers?.authSeqId;
  const label = component.sourceIdentifiers?.labelSeqId;
  const sequence = auth ?? label ?? component.sourceOrder ?? component.componentId;
  const insertion = component.sourceIdentifiers?.insertionCode ?? "";
  return `${sequence}${insertion || ""}`;
}

function makePoint(item, index, chainId) {
  return Object.freeze({
    position: vec3ToArray(item.point),
    normalHint: item.normalHint ? vec3ToArray(item.normalHint) : null,
    normalHintProvenance: item.normalHintProvenance || "missing_carbonyl_orientation",
    atomId: item.atom.atomId,
    componentId: item.component.componentId,
    residueId: item.component.componentId,
    residueLabel: residueLabel(item.component),
    residueKind: "PROTEIN",
    chainId,
    sse: item.secondaryStructure ?? SecondaryStructureType.LOOP,
    index,
    sourceItem: item,
  });
}

function buildSegments(points, chainId) {
  const segments = [];
  let current = null;
  for (const point of points) {
    if (!current || current.sse !== point.sse) {
      if (current) segments.push(Object.freeze(current));
      current = {
        sse: point.sse,
        chainId,
        startIndex: point.index,
        endIndex: point.index,
        points: [point],
        residueIds: [point.componentId],
        componentIds: [point.componentId],
        atomIds: [point.atomId],
      };
    } else {
      current.points.push(point);
      current.residueIds.push(point.componentId);
      current.componentIds.push(point.componentId);
      current.atomIds.push(point.atomId);
      current.endIndex = point.index;
    }
  }
  if (current) segments.push(Object.freeze(current));
  return Object.freeze(segments);
}

/** Adapts the renderer-neutral molecular path to the approved legacy ProVR cartoon algorithm. */
export function adaptPathForProVRClassic(path) {
  if (!path?.chain || !Array.isArray(path.points)) {
    throw new TypeError("adaptPathForProVRClassic requires a chain path");
  }
  const chainId = path.chain.chainId;
  const points = Object.freeze(path.points.map((item, index) => makePoint(item, index, chainId)));
  return Object.freeze({
    chainId,
    sourceChain: path.chain,
    points,
    segments: buildSegments(points, chainId),
  });
}
