import type {
  ParsedPsdDocument,
  ParsedPsdNode,
  PsdOpacityKey,
  PsdPositionKey,
  SplitAnimationGroup,
} from "./psdTypes";

const POS_TOLERANCE = 0.5;
const OPACITY_TOLERANCE = 1.0;

interface NodeRange {
  node: ParsedPsdNode;
  start: number;
  end: number;
}

function getNodeRange(node: ParsedPsdNode): NodeRange | null {
  const tl = node.timeline;
  if (!tl) return null;
  const start = tl.startFrame + tl.inFrame;
  const end = tl.startFrame + tl.outFrame;
  if (end <= start) return null;
  const hasAnim = tl.positionKeys.length > 0 || tl.opacityKeys.length > 0;
  if (!hasAnim) return null;
  return { node, start, end };
}

function samplePosAt(keys: PsdPositionKey[], frame: number): { x: number; y: number } {
  if (keys.length === 0) return { x: 0, y: 0 };
  if (frame <= keys[0].frame) return { x: keys[0].x, y: keys[0].y };
  const last = keys[keys.length - 1];
  if (frame >= last.frame) return { x: last.x, y: last.y };
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      if (a.interp === "hold" || b.frame === a.frame) {
        return { x: a.x, y: a.y };
      }
      const t = (frame - a.frame) / (b.frame - a.frame);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
  }
  return { x: last.x, y: last.y };
}

function sampleOpacityAt(keys: PsdOpacityKey[], frame: number): number {
  if (keys.length === 0) return 100;
  if (frame <= keys[0].frame) return keys[0].opacity;
  const last = keys[keys.length - 1];
  if (frame >= last.frame) return last.opacity;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      if (a.interp === "hold" || b.frame === a.frame) {
        return a.opacity;
      }
      const t = (frame - a.frame) / (b.frame - a.frame);
      return a.opacity + (b.opacity - a.opacity) * t;
    }
  }
  return last.opacity;
}

function posCurvesMatchWithOffset(
  seed: PsdPositionKey[],
  cand: PsdPositionKey[],
  rangeStart: number,
  rangeEnd: number
): { matches: boolean; dx: number; dy: number } {
  if (seed.length === 0 && cand.length === 0) {
    return { matches: true, dx: 0, dy: 0 };
  }
  if (seed.length === 0 || cand.length === 0) {
    return { matches: false, dx: 0, dy: 0 };
  }

  // In Photoshop, moving a split layer shifts all of its position keyframes by
  // a constant integer pixel offset (dx, dy) relative to the base curve.
  const refFrame = seed[0].frame;
  const seedRef = samplePosAt(seed, refFrame);
  const candRef = samplePosAt(cand, refFrame);
  const dx = Math.round(candRef.x - seedRef.x);
  const dy = Math.round(candRef.y - seedRef.y);

  const checkFrames = new Set<number>([rangeStart, rangeEnd]);
  for (const k of seed) checkFrames.add(k.frame);
  for (const k of cand) checkFrames.add(k.frame);
  for (const f of checkFrames) {
    const ps = samplePosAt(seed, f);
    const pc = samplePosAt(cand, f);
    if (
      Math.abs(pc.x - ps.x - dx) > POS_TOLERANCE ||
      Math.abs(pc.y - ps.y - dy) > POS_TOLERANCE
    ) {
      return { matches: false, dx: 0, dy: 0 };
    }
  }
  return { matches: true, dx, dy };
}

function opacityCurvesMatch(
  a: PsdOpacityKey[],
  b: PsdOpacityKey[],
  rangeStart: number,
  rangeEnd: number
): boolean {
  if (a.length === 0 && b.length === 0) return true;
  if (a.length === 0 || b.length === 0) return false;
  const checkFrames = new Set<number>([rangeStart, rangeEnd]);
  for (const k of a) checkFrames.add(k.frame);
  for (const k of b) checkFrames.add(k.frame);
  for (const f of checkFrames) {
    const oa = sampleOpacityAt(a, f);
    const ob = sampleOpacityAt(b, f);
    if (Math.abs(oa - ob) > OPACITY_TOLERANCE) return false;
  }
  return true;
}

function checkContiguousBoundary(prev: NodeRange, next: NodeRange): boolean {
  if (Math.abs(next.start - prev.end) > 1) return false;
  const pt = prev.node.timeline!;
  const nt = next.node.timeline!;
  const seam = prev.end;
  if (pt.positionKeys.length > 0 || nt.positionKeys.length > 0) {
    if (pt.positionKeys.length === 0 || nt.positionKeys.length === 0) return false;
    const pa = samplePosAt(pt.positionKeys, seam);
    const pb = samplePosAt(nt.positionKeys, seam);
    if (Math.abs(pa.x - pb.x) > POS_TOLERANCE || Math.abs(pa.y - pb.y) > POS_TOLERANCE) {
      return false;
    }
  }
  if (pt.opacityKeys.length > 0 || nt.opacityKeys.length > 0) {
    if (pt.opacityKeys.length === 0 || nt.opacityKeys.length === 0) return false;
    const oa = sampleOpacityAt(pt.opacityKeys, seam);
    const ob = sampleOpacityAt(nt.opacityKeys, seam);
    if (Math.abs(oa - ob) > OPACITY_TOLERANCE) return false;
  }
  return true;
}

function mergePositionKeys(ranges: NodeRange[]): PsdPositionKey[] {
  const byFrame = new Map<number, PsdPositionKey>();
  for (const r of ranges) {
    for (const k of r.node.timeline?.positionKeys ?? []) {
      if (!byFrame.has(k.frame)) {
        byFrame.set(k.frame, { ...k });
      }
    }
  }
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame);
}

function mergeOpacityKeys(ranges: NodeRange[]): PsdOpacityKey[] {
  const byFrame = new Map<number, PsdOpacityKey>();
  for (const r of ranges) {
    for (const k of r.node.timeline?.opacityKeys ?? []) {
      if (!byFrame.has(k.frame)) {
        byFrame.set(k.frame, { ...k });
      }
    }
  }
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame);
}

function deriveGroupName(ranges: NodeRange[]): string {
  const first = ranges[0].node.name.trim();
  const stripped = first.replace(/[\s_-]*(copy\s*\d*|\d+|#\d+)$/i, "").trim();
  return stripped || first || "Split Animation";
}

function rangesNonOverlapping(a: NodeRange, b: NodeRange): boolean {
  return a.end <= b.start || b.end <= a.start;
}

/**
 * Detects groups of non-overlapping sibling layers that represent a single
 * animated layer split in Photoshop (e.g., identical Motion/Opacity curves or
 * contiguous trimmed segments matching at every seam).
 */
export function detectSplitAnimations(doc: ParsedPsdDocument): SplitAnimationGroup[] {
  const groups: SplitAnimationGroup[] = [];
  let seq = 0;

  const inspectSiblings = (children: ParsedPsdNode[], parentId: string | null): void => {
    const candidates: NodeRange[] = [];
    for (const node of children) {
      if (node.kind === "folder" && node.children) {
        inspectSiblings(node.children, node.id);
        continue;
      }
      if (node.isVideo || node.isAdjustment) continue;
      const r = getNodeRange(node);
      if (r) candidates.push(r);
    }

    if (candidates.length < 2) return;

    // Sort by time so contiguous chains are straightforward to build
    candidates.sort((a, b) => a.start - b.start || a.end - b.end);
    const used = new Set<string>();

    for (let i = 0; i < candidates.length; i++) {
      const seed = candidates[i];
      if (used.has(seed.node.id)) continue;

      const chain: NodeRange[] = [seed];
      const memberOffsets: Record<string, { dx: number; dy: number }> = {
        [seed.node.id]: { dx: 0, dy: 0 },
      };
      let variant: SplitAnimationGroup["variant"] = "identical";
      const minStart = seed.start;
      let maxEnd = seed.end;

      for (let j = i + 1; j < candidates.length; j++) {
        const cand = candidates[j];
        if (used.has(cand.node.id)) continue;
        if (!chain.every((c) => rangesNonOverlapping(c, cand))) continue;

        const prev = chain[chain.length - 1];
        const stl = seed.node.timeline!;
        const ctl = cand.node.timeline!;
        const spanStart = Math.min(minStart, cand.start);
        const spanEnd = Math.max(maxEnd, cand.end);
        const posMatch = posCurvesMatchWithOffset(
          stl.positionKeys,
          ctl.positionKeys,
          spanStart,
          spanEnd
        );
        const opMatch = opacityCurvesMatch(
          stl.opacityKeys,
          ctl.opacityKeys,
          spanStart,
          spanEnd
        );

        if (posMatch.matches && opMatch) {
          if (posMatch.dx !== 0 || posMatch.dy !== 0) {
            variant = "offset-identical";
          }
          memberOffsets[cand.node.id] = { dx: posMatch.dx, dy: posMatch.dy };
          chain.push(cand);
          maxEnd = Math.max(maxEnd, cand.end);
          continue;
        }

        if (checkContiguousBoundary(prev, cand)) {
          variant = "contiguous-trimmed";
          memberOffsets[cand.node.id] = { dx: 0, dy: 0 };
          chain.push(cand);
          maxEnd = Math.max(maxEnd, cand.end);
        }
      }

      if (chain.length >= 2) {
        for (const r of chain) used.add(r.node.id);
        // Use the seed curve directly for offset-identical groups so all
        // memberOffsets stay aligned to the exact same base curve.
        const posKeys =
          variant === "contiguous-trimmed"
            ? mergePositionKeys(chain)
            : (seed.node.timeline?.positionKeys ?? []).map((k) => ({ ...k }));
        groups.push({
          id: `split-group-${++seq}`,
          parentId,
          suggestedName: deriveGroupName(chain),
          nodeIds: chain.map((r) => r.node.id),
          variant,
          memberOffsets,
          positionKeys: posKeys,
          opacityKeys: mergeOpacityKeys(chain),
          startFrame: chain[0].start,
          endFrame: chain[chain.length - 1].end,
        });
      }
    }
  };

  inspectSiblings(doc.children, null);
  return groups;
}
