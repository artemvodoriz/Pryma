import type {
  DocumentNode,
  FolderNode,
  LayerNode,
  TimelineCel,
  TimelineData,
  TimelineTrack,
} from "../../core";

export const MIN_TIMELINE_FRAMES = 24;

export interface FlattenedTimelineRow {
  track: TimelineTrack;
  node: DocumentNode;
  depth: number;
  isFolder: boolean;
  isContainer: boolean;
  isIndependentTrack: boolean;
  hasAnimatedChildren: boolean;
  hiddenInUi: boolean;
}

/**
 * Pure helper functions for normalizing, syncing, and manipulating TimelineData.
 */
export function createDefaultTimelineData(): TimelineData {
  return {
    version: 1,
    fps: 12,
    currentFrame: 0,
    totalFrames: MIN_TIMELINE_FRAMES,
    tracks: [],
  };
}

export function cloneTimelineData(data: TimelineData): TimelineData {
  return {
    version: data.version,
    fps: data.fps,
    currentFrame: data.currentFrame,
    totalFrames: data.totalFrames,
    tracks: data.tracks.map((t) => ({
      ...t,
      cels: t.cels.map((c) => ({ ...c })),
      keyframes: t.keyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      opacityKeyframes: t.opacityKeyframes.map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
    })),
  };
}

export function computeTimelineMaxFrame(data: TimelineData): number {
  let maxEnd = MIN_TIMELINE_FRAMES;
  for (const track of data.tracks) {
    for (const cel of track.cels) {
      const end = cel.startFrame + Math.max(1, cel.duration);
      if (end > maxEnd) maxEnd = end;
    }
    for (const key of track.keyframes) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
    for (const key of track.opacityKeyframes) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
  }
  return Math.max(MIN_TIMELINE_FRAMES, data.totalFrames, maxEnd);
}

export function computePlaybackEndFrame(data: TimelineData): number {
  let maxEnd = 0;
  for (const track of data.tracks) {
    for (const cel of track.cels) {
      const end = cel.startFrame + Math.max(1, cel.duration);
      if (end > maxEnd) maxEnd = end;
    }
    for (const key of track.keyframes) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
    for (const key of track.opacityKeyframes) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
  }
  return maxEnd > 0 ? maxEnd : MIN_TIMELINE_FRAMES;
}

function collectAnimatedRows(
  nodes: DocumentNode[],
  depth: number,
  inAnimatedFolder: boolean,
  ancestorCollapsed: boolean,
  collapsedByNodeId: Map<string, boolean>,
  out: Array<{
    node: DocumentNode;
    depth: number;
    isIndependentTrack: boolean;
    hasAnimatedChildren: boolean;
    hiddenInUi: boolean;
  }>
): void {
  // Iterate top-to-bottom (matching Layers panel visual order)
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node.kind === "folder") {
      if (node.isAnimated) {
        const hasAnimatedChildren = node.children.some(
          (ch) =>
            (ch.kind === "folder" && ch.isAnimated) ||
            (ch.kind === "layer" && ch.timelineRole === "track")
        );
        const isCollapsed = collapsedByNodeId.get(node.id) ?? false;
        out.push({
          node,
          depth,
          isIndependentTrack: false,
          hasAnimatedChildren,
          hiddenInUi: ancestorCollapsed,
        });
        collectAnimatedRows(
          node.children,
          depth + 1,
          true,
          ancestorCollapsed || isCollapsed,
          collapsedByNodeId,
          out
        );
      } else {
        collectAnimatedRows(
          node.children,
          depth,
          inAnimatedFolder,
          ancestorCollapsed,
          collapsedByNodeId,
          out
        );
      }
    } else if (inAnimatedFolder && node.timelineRole === "track") {
      out.push({
        node,
        depth,
        isIndependentTrack: true,
        hasAnimatedChildren: false,
        hiddenInUi: ancestorCollapsed,
      });
    }
  }
}

/**
 * Synchronizes TimelineData tracks and cels with the current DocumentStore node tree
 * while preserving existing frame positions, durations, clones, and keyframes.
 */
export function syncTimelineWithDocument(
  data: TimelineData,
  docNodes: DocumentNode[],
  findNode: (id: string) => DocumentNode | null
): { data: TimelineData; rows: FlattenedTimelineRow[]; changed: boolean } {
  const existingByNodeId = new Map<string, TimelineTrack>();
  const collapsedByNodeId = new Map<string, boolean>();
  for (const t of data.tracks) {
    existingByNodeId.set(t.nodeId, t);
    collapsedByNodeId.set(t.nodeId, Boolean(t.collapsed));
  }

  const rawRows: Array<{
    node: DocumentNode;
    depth: number;
    isIndependentTrack: boolean;
    hasAnimatedChildren: boolean;
    hiddenInUi: boolean;
  }> = [];
  collectAnimatedRows(docNodes, 0, false, false, collapsedByNodeId, rawRows);

  const nextTracks: TimelineTrack[] = [];
  const rows: FlattenedTimelineRow[] = [];

  for (const item of rawRows) {
    const prev = existingByNodeId.get(item.node.id);
    if (item.node.kind === "folder") {
      const folder: FolderNode = item.node;
      const celLayers: LayerNode[] = [];
      for (let i = folder.children.length - 1; i >= 0; i--) {
        const ch = folder.children[i];
        if (ch.kind === "layer" && (ch.timelineRole ?? "cel") === "cel") {
          celLayers.push(ch);
        }
      }

      const validCelLayerIds = new Set(celLayers.map((l) => l.id));
      const keptCels: TimelineCel[] = [];
      const seenOriginalLayerIds = new Set<string>();

      if (prev) {
        for (const cel of prev.cels) {
          if (!validCelLayerIds.has(cel.layerId)) continue;
          keptCels.push({ ...cel });
          if (!cel.isClone) {
            seenOriginalLayerIds.add(cel.layerId);
          }
        }
      }

      let cursorFrame = findNextFreeFrame(keptCels);
      for (const layer of celLayers) {
        if (seenOriginalLayerIds.has(layer.id)) continue;
        keptCels.push({
          id: `cel_${layer.id}`,
          layerId: layer.id,
          startFrame: cursorFrame,
          duration: 1,
          isClone: false,
        });
        cursorFrame += 1;
      }

      const track: TimelineTrack = {
        id: prev?.id ?? `trk_${folder.id}`,
        nodeId: folder.id,
        mode: prev?.mode ?? "animated",
        collapsed: prev?.collapsed ?? false,
        cels: keptCels,
        keyframes: prev ? prev.keyframes.map((k) => ({ ...k })) : [],
        opacityKeyframes: prev ? prev.opacityKeyframes.map((k) => ({ ...k })) : [],
      };
      nextTracks.push(track);

      const isContainer =
        celLayers.length === 0 &&
        folder.children.some((c) => c.kind === "folder" && c.isAnimated);
      rows.push({
        track,
        node: folder,
        depth: item.depth,
        isFolder: true,
        isContainer,
        isIndependentTrack: false,
        hasAnimatedChildren: item.hasAnimatedChildren,
        hiddenInUi: item.hiddenInUi,
      });
    } else {
      const layer = item.node;
      const track: TimelineTrack = {
        id: prev?.id ?? `trk_${layer.id}`,
        nodeId: layer.id,
        mode: prev?.mode ?? "static",
        collapsed: false,
        cels: [],
        keyframes: prev ? prev.keyframes.map((k) => ({ ...k })) : [],
        opacityKeyframes: prev ? prev.opacityKeyframes.map((k) => ({ ...k })) : [],
      };
      nextTracks.push(track);
      rows.push({
        track,
        node: layer,
        depth: item.depth,
        isFolder: false,
        isContainer: false,
        isIndependentTrack: true,
        hasAnimatedChildren: false,
        hiddenInUi: item.hiddenInUi,
      });
    }
  }

  const changed =
    nextTracks.length !== data.tracks.length ||
    nextTracks.some((t, i) => {
      const p = data.tracks[i];
      if (!p || p.nodeId !== t.nodeId || p.cels.length !== t.cels.length) return true;
      return t.cels.some((c, j) => {
        const pc = p.cels[j];
        return (
          !pc ||
          pc.layerId !== c.layerId ||
          pc.startFrame !== c.startFrame ||
          pc.duration !== c.duration ||
          pc.isClone !== c.isClone
        );
      });
    });

  void findNode;

  const nextData: TimelineData = {
    ...data,
    tracks: nextTracks,
  };
  nextData.totalFrames = computeTimelineMaxFrame(nextData);
  if (nextData.currentFrame >= nextData.totalFrames) {
    nextData.currentFrame = Math.max(0, nextData.totalFrames - 1);
  }

  return { data: nextData, rows, changed };
}

export function findNextFreeFrame(cels: TimelineCel[]): number {
  let maxEnd = 0;
  for (const cel of cels) {
    const end = cel.startFrame + Math.max(1, cel.duration);
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

export function getFolderSpanRange(
  rows: FlattenedTimelineRow[],
  rowIndex: number
): { start: number; end: number } | null {
  const root = rows[rowIndex];
  if (!root) return null;
  let minStart = Infinity;
  let maxEnd = -Infinity;

  for (let i = rowIndex + 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.depth <= root.depth) break;
    for (const cel of r.track.cels) {
      if (cel.startFrame < minStart) minStart = cel.startFrame;
      const end = cel.startFrame + Math.max(1, cel.duration);
      if (end > maxEnd) maxEnd = end;
    }
  }

  if (minStart === Infinity || maxEnd <= minStart) return null;
  return { start: minStart, end: maxEnd };
}

export function shiftClipSubtree(
  data: TimelineData,
  rows: FlattenedTimelineRow[],
  rowIndex: number,
  deltaFrames: number
): TimelineData {
  if (deltaFrames === 0) return data;
  const root = rows[rowIndex];
  if (!root) return data;

  const targetNodeIds = new Set<string>([root.node.id]);
  for (let i = rowIndex + 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.depth <= root.depth) break;
    targetNodeIds.add(r.node.id);
  }

  // Prevent shifting any cel/keyframe below frame 0
  let minAllowedDelta = deltaFrames;
  for (const track of data.tracks) {
    if (!targetNodeIds.has(track.nodeId)) continue;
    for (const cel of track.cels) {
      if (cel.startFrame + minAllowedDelta < 0) {
        minAllowedDelta = -cel.startFrame;
      }
    }
    for (const k of track.keyframes) {
      if (k.frame + minAllowedDelta < 0) {
        minAllowedDelta = -k.frame;
      }
    }
    for (const k of track.opacityKeyframes) {
      if (k.frame + minAllowedDelta < 0) {
        minAllowedDelta = -k.frame;
      }
    }
  }
  if (minAllowedDelta === 0) return data;

  const next = cloneTimelineData(data);
  for (const track of next.tracks) {
    if (!targetNodeIds.has(track.nodeId)) continue;
    for (const cel of track.cels) {
      cel.startFrame += minAllowedDelta;
    }
    for (const k of track.keyframes) {
      k.frame += minAllowedDelta;
    }
    for (const k of track.opacityKeyframes) {
      k.frame += minAllowedDelta;
    }
  }
  next.totalFrames = computeTimelineMaxFrame(next);
  return next;
}

/**
 * Moves a cel to `targetStart` and pushes colliding neighbors forward or backward
 * while preserving non-overlapping gaps.
 */
export function pushCelWithTail(
  origCels: TimelineCel[],
  celId: string,
  targetStart: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const moving = cels[idx];
  const clampedStart = Math.max(0, Math.round(targetStart));
  const delta = clampedStart - moving.startFrame;
  if (delta === 0) return cels;

  moving.startFrame = clampedStart;

  if (delta > 0) {
    let cursorEnd = moving.startFrame + Math.max(1, moving.duration);
    for (let i = idx + 1; i < cels.length; i++) {
      if (cels[i].startFrame < cursorEnd) {
        cels[i].startFrame = cursorEnd;
      }
      cursorEnd = Math.max(cursorEnd, cels[i].startFrame + Math.max(1, cels[i].duration));
    }
  } else {
    let cursorStart = moving.startFrame;
    for (let i = idx - 1; i >= 0; i--) {
      const dur = Math.max(1, cels[i].duration);
      if (cels[i].startFrame + dur > cursorStart) {
        cels[i].startFrame = Math.max(0, cursorStart - dur);
      }
      cursorStart = cels[i].startFrame;
    }
    // Re-clamp forward if pushed against frame 0
    let minEnd = 0;
    for (let i = 0; i < cels.length; i++) {
      if (cels[i].startFrame < minEnd) {
        cels[i].startFrame = minEnd;
      }
      minEnd = cels[i].startFrame + Math.max(1, cels[i].duration);
    }
  }

  return cels;
}

/**
 * Point-inserts a cel at `insertFrame` between existing cels, shifting only
 * overlapped neighbors to the right.
 */
export function reorderCel(
  origCels: TimelineCel[],
  celId: string,
  insertFrame: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const [moving] = cels.splice(idx, 1);
  moving.startFrame = Math.max(0, Math.round(insertFrame));
  cels.push(moving);
  cels.sort((a, b) => {
    if (a.startFrame !== b.startFrame) return a.startFrame - b.startFrame;
    return a.id === moving.id ? -1 : 1;
  });

  const movedIdx = cels.findIndex((c) => c.id === celId);
  let cursorEnd = cels[movedIdx].startFrame + Math.max(1, cels[movedIdx].duration);
  for (let i = movedIdx + 1; i < cels.length; i++) {
    if (cels[i].startFrame < cursorEnd) {
      cels[i].startFrame = cursorEnd;
    }
    cursorEnd = Math.max(cursorEnd, cels[i].startFrame + Math.max(1, cels[i].duration));
  }

  return cels;
}

/**
 * Resizes a cel's right edge (`duration`), rippling neighbors to the right only on collision.
 */
export function resizeCelRight(
  origCels: TimelineCel[],
  celId: string,
  newDuration: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const target = cels[idx];
  target.duration = Math.max(1, Math.round(newDuration));
  let cursorEnd = target.startFrame + target.duration;

  for (let i = idx + 1; i < cels.length; i++) {
    if (cels[i].startFrame < cursorEnd) {
      cels[i].startFrame = cursorEnd;
    }
    cursorEnd = Math.max(cursorEnd, cels[i].startFrame + Math.max(1, cels[i].duration));
  }

  return cels;
}

/**
 * Resizes a cel's left edge (`startFrame` + `duration`) up to the previous cel's end.
 */
export function resizeCelLeft(
  origCels: TimelineCel[],
  celId: string,
  newStart: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const target = cels[idx];
  const origEnd = target.startFrame + Math.max(1, target.duration);
  const prevEnd =
    idx > 0
      ? cels[idx - 1].startFrame + Math.max(1, cels[idx - 1].duration)
      : 0;
  const clampedStart = Math.max(prevEnd, Math.min(origEnd - 1, Math.round(newStart)));

  target.startFrame = clampedStart;
  target.duration = Math.max(1, origEnd - clampedStart);
  return cels;
}

/**
 * Rescales all cels, keyframes, and currentFrame proportionally when switching FPS
 * (e.g., 10<->20, 12<->24, 10<->12, 20<->24) while preserving real-time timing.
 */
export function rescaleTimelineFps(
  data: TimelineData,
  targetFps: number
): TimelineData {
  const safeOldFps = Math.max(1, data.fps);
  const safeNewFps = Math.max(1, Math.round(targetFps));
  if (safeOldFps === safeNewFps) return cloneTimelineData(data);

  const ratio = safeNewFps / safeOldFps;
  const next = cloneTimelineData(data);
  next.fps = safeNewFps;
  next.currentFrame = Math.max(0, Math.round(data.currentFrame * ratio));

  for (const track of next.tracks) {
    track.cels.sort((a, b) => a.startFrame - b.startFrame);
    let cursorEnd = 0;
    for (const cel of track.cels) {
      const scaledStart = Math.max(cursorEnd, Math.round(cel.startFrame * ratio));
      const origEnd = cel.startFrame + Math.max(1, cel.duration);
      const scaledEnd = Math.max(scaledStart + 1, Math.round(origEnd * ratio));
      cel.startFrame = scaledStart;
      cel.duration = Math.max(1, scaledEnd - scaledStart);
      cursorEnd = cel.startFrame + cel.duration;
    }

    for (const key of track.keyframes) {
      key.frame = Math.max(0, Math.round(key.frame * ratio));
    }
    for (const key of track.opacityKeyframes) {
      key.frame = Math.max(0, Math.round(key.frame * ratio));
    }
  }

  next.totalFrames = computeTimelineMaxFrame(next);
  return next;
}

/**
 * Sets a cel's duration to 1 frame and pulls subsequent cels back by the removed delta
 * if they were touching or close, preserving relative spacing.
 */
export function makeOneFrameCel(
  origCels: TimelineCel[],
  celId: string
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const target = cels[idx];
  const oldDur = Math.max(1, target.duration);
  if (oldDur <= 1) return cels;

  const delta = oldDur - 1;
  target.duration = 1;
  for (let i = idx + 1; i < cels.length; i++) {
    cels[i].startFrame = Math.max(
      i === idx + 1
        ? target.startFrame + 1
        : cels[i - 1].startFrame + Math.max(1, cels[i - 1].duration),
      cels[i].startFrame - delta
    );
  }
  return cels;
}

/**
 * Trims the left edge of a cel to `playheadFrame` if playhead lies inside the cel.
 */
export function trimCelLeft(
  origCels: TimelineCel[],
  celId: string,
  playheadFrame: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const target = cels[idx];
  const origEnd = target.startFrame + Math.max(1, target.duration);
  if (playheadFrame <= target.startFrame || playheadFrame >= origEnd) {
    return cels;
  }

  target.startFrame = playheadFrame;
  target.duration = Math.max(1, origEnd - playheadFrame);
  return cels;
}

/**
 * Trims the right edge of a cel so it ends at `playheadFrame` (inclusive),
 * pulling subsequent cels left by the trimmed amount.
 */
export function trimCelRight(
  origCels: TimelineCel[],
  celId: string,
  playheadFrame: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const target = cels[idx];
  const origEnd = target.startFrame + Math.max(1, target.duration);
  const newEnd = playheadFrame + 1;
  if (newEnd <= target.startFrame || newEnd >= origEnd) {
    return cels;
  }

  const delta = origEnd - newEnd;
  target.duration = Math.max(1, newEnd - target.startFrame);
  for (let i = idx + 1; i < cels.length; i++) {
    cels[i].startFrame = Math.max(
      cels[i - 1].startFrame + Math.max(1, cels[i - 1].duration),
      cels[i].startFrame - delta
    );
  }
  return cels;
}

/**
 * Inserts a new cel at `targetFrame` and shifts any colliding cels to the right.
 */
export function insertCelAtFrame(
  origCels: TimelineCel[],
  newCel: TimelineCel,
  targetFrame: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const insertFrame = Math.max(0, Math.round(targetFrame));
  const inserted: TimelineCel = { ...newCel, startFrame: insertFrame };
  const dur = Math.max(1, inserted.duration);

  for (const cel of cels) {
    if (cel.startFrame >= insertFrame) {
      cel.startFrame += dur;
    } else if (cel.startFrame + Math.max(1, cel.duration) > insertFrame) {
      // Split/push colliding cel after inserted cel
      cel.startFrame = insertFrame + dur;
    }
  }

  cels.push(inserted);
  cels.sort((a, b) => a.startFrame - b.startFrame);

  // Resolve any remaining overlaps
  for (let i = 1; i < cels.length; i++) {
    const prevEnd = cels[i - 1].startFrame + Math.max(1, cels[i - 1].duration);
    if (cels[i].startFrame < prevEnd) {
      cels[i].startFrame = prevEnd;
    }
  }
  return cels;
}

/**
 * Staggers multiple tracks by 1 frame per track ("down" = top-to-bottom, "up" = bottom-to-top).
 * If only a single track is provided, staggers its cels by +1 frame each.
 */
export function staggerTimeline(
  data: TimelineData,
  trackIds: string[],
  direction: "down" | "up"
): TimelineData {
  const next = cloneTimelineData(data);
  if (trackIds.length === 0) return next;

  if (trackIds.length === 1) {
    const track = next.tracks.find((t) => t.id === trackIds[0]);
    if (!track || track.cels.length <= 1) return next;
    track.cels.sort((a, b) => a.startFrame - b.startFrame);
    const count = track.cels.length;
    for (let i = 0; i < count; i++) {
      const shift = direction === "down" ? i : count - 1 - i;
      track.cels[i].startFrame += shift;
    }
    // Ensure non-overlapping order
    for (let i = 1; i < track.cels.length; i++) {
      const prevEnd =
        track.cels[i - 1].startFrame + Math.max(1, track.cels[i - 1].duration);
      if (track.cels[i].startFrame < prevEnd) {
        track.cels[i].startFrame = prevEnd;
      }
    }
    next.totalFrames = computeTimelineMaxFrame(next);
    return next;
  }

  const ordered = direction === "down" ? trackIds : [...trackIds].reverse();
  for (let i = 0; i < ordered.length; i++) {
    const track = next.tracks.find((t) => t.id === ordered[i]);
    if (!track) continue;
    const shift = i;
    if (shift === 0) continue;
    for (const cel of track.cels) {
      cel.startFrame = Math.max(0, cel.startFrame + shift);
    }
    for (const key of track.keyframes) {
      key.frame = Math.max(0, key.frame + shift);
    }
    for (const key of track.opacityKeyframes) {
      key.frame = Math.max(0, key.frame + shift);
    }
  }

  next.totalFrames = computeTimelineMaxFrame(next);
  return next;
}
