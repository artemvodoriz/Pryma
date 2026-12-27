import {
  computePlaybackEndFrame,
  MIN_TIMELINE_FRAMES,
  type DocumentNode,
  type FolderNode,
  type LayerNode,
  type TimelineCel,
  type TimelineData,
  type TimelineTrack,
} from "../../core";

export { computePlaybackEndFrame, MIN_TIMELINE_FRAMES };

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
    panelOpen: false,
    tracks: [],
  };
}

export function cloneTimelineData(data: TimelineData): TimelineData {
  return {
    version: data.version,
    fps: data.fps,
    currentFrame: data.currentFrame,
    totalFrames: data.totalFrames,
    panelOpen: Boolean(data.panelOpen),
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
      levelsKeyframes: (t.levelsKeyframes ?? []).map((k) => ({
        ...k,
        levels: { ...k.levels },
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      hsbKeyframes: (t.hsbKeyframes ?? []).map((k) => ({
        ...k,
        hsb: { ...k.hsb },
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
      transformKeyframes: (t.transformKeyframes ?? []).map((k) => ({
        ...k,
        inEase: { ...k.inEase },
        outEase: { ...k.outEase },
      })),
    })),
    playRanges: Array.isArray(data.playRanges)
      ? data.playRanges.map((r) => ({ ...r }))
      : [],
    activeRangeId: data.activeRangeId ?? null,
  };
}

export function computeTimelineMaxFrame(data: TimelineData): number {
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
    for (const key of track.levelsKeyframes ?? []) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
    for (const key of track.hsbKeyframes ?? []) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
    for (const key of track.transformKeyframes ?? []) {
      if (key.frame + 1 > maxEnd) maxEnd = key.frame + 1;
    }
  }
  if (data.playRanges) {
    for (const range of data.playRanges) {
      if (range.endFrame + 1 > maxEnd) maxEnd = range.endFrame + 1;
    }
  }
  return Math.max(MIN_TIMELINE_FRAMES, maxEnd + 5);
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
      if (node.timelineRole === "ignore") {
        continue;
      }
      if (node.isAnimated || inAnimatedFolder) {
        const hasAnimatedChildren = node.children.some(
          (ch) =>
            (ch.kind === "folder" && ch.timelineRole !== "ignore") ||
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
          false,
          ancestorCollapsed,
          collapsedByNodeId,
          out
        );
      }
    } else if (node.kind === "layer" && node.timelineRole === "track") {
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

function collectCelLayerIdsInAnimatedFolders(
  nodes: DocumentNode[],
  inAnimatedFolder: boolean,
  out: Set<string>
): void {
  for (const node of nodes) {
    if (node.kind === "folder") {
      collectCelLayerIdsInAnimatedFolders(
        node.children,
        inAnimatedFolder || Boolean(node.isAnimated),
        out
      );
    } else if (inAnimatedFolder && (node.timelineRole ?? "cel") === "cel") {
      out.add(node.id);
    }
  }
}

/**
 * Synchronizes TimelineData tracks and cels with the current DocumentStore node tree
 * while preserving existing frame positions, durations, clones, and keyframes.
 * Cel layers pulled out of all animated folders are automatically promoted to
 * independent timeline tracks (`timelineRole = "track"`) with their data intact
 * unless explicitly set to `"ignore"`.
 */
export function syncTimelineWithDocument(
  data: TimelineData,
  docNodes: DocumentNode[],
  findNode: (id: string) => DocumentNode | null
): {
  data: TimelineData;
  rows: FlattenedTimelineRow[];
  changed: boolean;
  promotedLayerIds: string[];
} {
  const existingByNodeId = new Map<string, TimelineTrack>();
  const collapsedByNodeId = new Map<string, boolean>();
  for (const t of data.tracks) {
    existingByNodeId.set(t.nodeId, t);
    collapsedByNodeId.set(t.nodeId, Boolean(t.collapsed));
  }

  const activeFolderCelLayerIds = new Set<string>();
  collectCelLayerIdsInAnimatedFolders(docNodes, false, activeFolderCelLayerIds);

  const migratedCelsByLayerId = new Map<string, TimelineCel[]>();
  const relocatedCelByLayerId = new Map<string, TimelineCel>();
  const promotedLayerIds: string[] = [];

  for (const track of data.tracks) {
    const owner = findNode(track.nodeId);
    if (!owner || owner.kind !== "folder") continue;
    for (const cel of track.cels) {
      if (cel.isClone) continue;
      const layer = findNode(cel.layerId);
      if (!layer || layer.kind !== "layer") continue;
      if (layer.timelineRole === "ignore") continue;

      const isPulledOut = !activeFolderCelLayerIds.has(cel.layerId);
      const isSwitchedToTrack = layer.timelineRole === "track";
      if (!isPulledOut && !isSwitchedToTrack) {
        if (layer.parentId !== owner.id && !relocatedCelByLayerId.has(layer.id)) {
          relocatedCelByLayerId.set(layer.id, { ...cel });
        }
        continue;
      }

      if (isPulledOut && layer.timelineRole !== "track") {
        layer.timelineRole = "track";
        promotedLayerIds.push(layer.id);
      }
      const list = migratedCelsByLayerId.get(layer.id) ?? [];
      list.push({ ...cel });
      migratedCelsByLayerId.set(layer.id, list);
    }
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
          if (cel.isClone) {
            const srcNode = findNode(cel.layerId);
            if (!srcNode || srcNode.kind !== "layer") continue;
          } else if (!validCelLayerIds.has(cel.layerId)) {
            continue;
          }
          keptCels.push({ ...cel });
          if (!cel.isClone) {
            seenOriginalLayerIds.add(cel.layerId);
          }
        }
      }

      let nextCels = keptCels;
      if (!prev || nextCels.length === 0) {
        let cursorFrame = 0;
        for (const layer of celLayers) {
          if (seenOriginalLayerIds.has(layer.id)) continue;
          const prevIndep = existingByNodeId.get(layer.id);
          if (prevIndep && prevIndep.cels.length > 0) {
            for (const savedCel of prevIndep.cels) {
              nextCels = insertCelAtFrame(nextCels, { ...savedCel }, savedCel.startFrame);
            }
            cursorFrame = findNextFreeFrame(nextCels);
            continue;
          }
          const relocated = relocatedCelByLayerId.get(layer.id);
          const dur = Math.max(1, relocated?.duration ?? 1);
          nextCels.push({
            id: `cel_${layer.id}`,
            layerId: layer.id,
            startFrame: cursorFrame,
            duration: dur,
            isClone: false,
          });
          cursorFrame += dur;
        }
      } else {
        for (let idx = 0; idx < celLayers.length; idx++) {
          const layer = celLayers[idx];
          if (seenOriginalLayerIds.has(layer.id)) continue;

          const prevIndep = existingByNodeId.get(layer.id);
          if (prevIndep && prevIndep.cels.length > 0) {
            for (const savedCel of prevIndep.cels) {
              nextCels = insertCelAtFrame(nextCels, { ...savedCel }, savedCel.startFrame);
            }
            seenOriginalLayerIds.add(layer.id);
            continue;
          }

          let insertAt: number;
          if (idx === 0) {
            insertAt = Math.min(...nextCels.map((c) => c.startFrame));
          } else if (idx === celLayers.length - 1) {
            // Appending at the end of the track should land after all existing cels
            // so Smart Staircase overlaps are preserved.
            insertAt = findNextFreeFrame(nextCels);
          } else {
            const prevLayerId = celLayers[idx - 1].id;
            const prevCel = nextCels.find(
              (c) => !c.isClone && c.layerId === prevLayerId
            );
            insertAt = prevCel
              ? prevCel.startFrame + Math.max(1, prevCel.duration)
              : findNextFreeFrame(nextCels);
          }

          const relocated = relocatedCelByLayerId.get(layer.id);
          const dur = Math.max(1, relocated?.duration ?? 1);
          nextCels = insertCelAtFrame(
            nextCels,
            {
              id: `cel_${layer.id}`,
              layerId: layer.id,
              startFrame: insertAt,
              duration: dur,
              isClone: false,
            },
            insertAt
          );
          seenOriginalLayerIds.add(layer.id);
        }
      }

      const track: TimelineTrack = {
        id: prev?.id ?? `trk_${folder.id}`,
        nodeId: folder.id,
        collapsed: prev?.collapsed ?? false,
        ...(prev?.onionSkin ? { onionSkin: true } : {}),
        cels: nextCels,
        keyframes: prev ? prev.keyframes.map((k) => ({ ...k })) : [],
        opacityKeyframes: prev ? prev.opacityKeyframes.map((k) => ({ ...k })) : [],
        levelsKeyframes: prev?.levelsKeyframes
          ? prev.levelsKeyframes.map((k) => ({ ...k, levels: { ...k.levels } }))
          : [],
        hsbKeyframes: prev?.hsbKeyframes
          ? prev.hsbKeyframes.map((k) => ({ ...k, hsb: { ...k.hsb } }))
          : [],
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
      const migratedCels = migratedCelsByLayerId.get(layer.id);
      const hasPrevCels = Boolean(prev && prev.cels.length > 0);
      const cels: TimelineCel[] = migratedCels
        ? migratedCels
        : hasPrevCels
          ? prev!.cels.map((c) => ({ ...c }))
          : [
              {
                id: `cel_${layer.id}`,
                layerId: layer.id,
                startFrame: 0,
                duration: 1,
                isClone: false,
              },
            ];
      const track: TimelineTrack = {
        id: prev?.id ?? `trk_${layer.id}`,
        nodeId: layer.id,
        collapsed: false,
        ...(prev?.onionSkin ? { onionSkin: true } : {}),
        cels,
        keyframes: prev ? prev.keyframes.map((k) => ({ ...k })) : [],
        opacityKeyframes: prev ? prev.opacityKeyframes.map((k) => ({ ...k })) : [],
        levelsKeyframes: prev?.levelsKeyframes
          ? prev.levelsKeyframes.map((k) => ({ ...k, levels: { ...k.levels } }))
          : [],
        hsbKeyframes: prev?.hsbKeyframes
          ? prev.hsbKeyframes.map((k) => ({ ...k, hsb: { ...k.hsb } }))
          : [],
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

  return {
    data: nextData,
    rows,
    changed: changed || promotedLayerIds.length > 0,
    promotedLayerIds,
  };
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
    for (const k of track.levelsKeyframes ?? []) {
      if (k.frame + minAllowedDelta < 0) {
        minAllowedDelta = -k.frame;
      }
    }
    for (const k of track.hsbKeyframes ?? []) {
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
    for (const k of track.levelsKeyframes ?? []) {
      k.frame += minAllowedDelta;
    }
    for (const k of track.hsbKeyframes ?? []) {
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
 * Shifts a selected subset of cels on one track by `delta` frames,
 * pushing neighboring cels out of the way without overlapping.
 */
export function pushSelectedCelsGroup(
  origCels: TimelineCel[],
  selectedIds: Set<string>,
  delta: number
): TimelineCel[] {
  let cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  if (delta === 0) return cels;

  const selectedOrdered = cels.filter((c) => selectedIds.has(c.id));
  if (selectedOrdered.length === 0) return cels;

  if (delta > 0) {
    for (let i = selectedOrdered.length - 1; i >= 0; i--) {
      const target = selectedOrdered[i];
      const current = cels.find((c) => c.id === target.id);
      if (current) {
        cels = pushCelWithTail(cels, current.id, current.startFrame + delta);
      }
    }
  } else {
    for (let i = 0; i < selectedOrdered.length; i++) {
      const target = selectedOrdered[i];
      const current = cels.find((c) => c.id === target.id);
      if (current) {
        cels = pushCelWithTail(cels, current.id, current.startFrame + delta);
      }
    }
  }
  return cels;
}

/**
 * Shared directional reorder helper: pushes collided neighbors continuously
 * until the moved cel(s) clear their full stationary span, then snaps
 * cleared neighbors back into place without overlapping.
 */
function reorderCelsDirectionally(
  origCels: TimelineCel[],
  isMoving: (c: TimelineCel) => boolean,
  delta: number
): TimelineCel[] {
  const sorted = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  if (delta === 0) return sorted;

  const movingOrig: TimelineCel[] = [];
  const stationary: TimelineCel[] = [];
  for (const c of sorted) {
    if (isMoving(c)) {
      movingOrig.push(c);
    } else {
      stationary.push(c);
    }
  }
  if (movingOrig.length === 0) return sorted;

  const leadOrigStart = movingOrig[0].startFrame;
  const clampedDelta = Math.max(-leadOrigStart, Math.round(delta));
  if (clampedDelta === 0) return sorted;

  const leadTargetStart = leadOrigStart + clampedDelta;
  const moving = movingOrig.map((c) => ({
    ...c,
    startFrame: Math.max(0, c.startFrame + clampedDelta),
  }));

  const before: TimelineCel[] = [];
  const after: TimelineCel[] = [];

  for (const s of stationary) {
    const sEnd = s.startFrame + Math.max(1, s.duration);
    if (clampedDelta > 0) {
      if (s.startFrame < leadOrigStart || leadTargetStart >= sEnd) {
        before.push(s);
      } else {
        after.push(s);
      }
    } else {
      if (s.startFrame < leadOrigStart && leadTargetStart > s.startFrame) {
        before.push(s);
      } else {
        after.push(s);
      }
    }
  }

  if (clampedDelta < 0) {
    const keptBefore: TimelineCel[] = [];
    const spilledToAfter: TimelineCel[] = [];
    let cursorStart = moving[0].startFrame;
    for (let i = before.length - 1; i >= 0; i--) {
      const s = before[i];
      const sDur = Math.max(1, s.duration);
      let minPrefixDur = 0;
      for (let j = 0; j < i; j++) {
        minPrefixDur += Math.max(1, before[j].duration);
      }
      const placedStart = Math.min(s.startFrame, cursorStart - sDur);
      if (placedStart >= minPrefixDur) {
        s.startFrame = placedStart;
        keptBefore.unshift(s);
        cursorStart = placedStart;
      } else {
        spilledToAfter.unshift(s);
      }
    }
    before.length = 0;
    before.push(...keptBefore);
    after.unshift(...spilledToAfter);
  }

  const merged = [...before, ...moving, ...after];

  // Full non-overlap sweep from index 0 guarantees no cel ever sits on top of another
  let minEnd = 0;
  for (let i = 0; i < merged.length; i++) {
    if (merged[i].startFrame < minEnd) {
      merged[i].startFrame = minEnd;
    }
    minEnd = merged[i].startFrame + Math.max(1, merged[i].duration);
  }
  return merged;
}

/**
 * Point-inserts a cel at `insertFrame`, continuing to push collided neighbors
 * until the moved cel clears their full span before they return to position.
 */
export function reorderCel(
  origCels: TimelineCel[],
  celId: string,
  insertFrame: number
): TimelineCel[] {
  const target = origCels.find((c) => c.id === celId);
  if (!target) return origCels.map((c) => ({ ...c })).sort((a, b) => a.startFrame - b.startFrame);
  const delta = Math.max(0, Math.round(insertFrame)) - target.startFrame;
  return reorderCelsDirectionally(origCels, (c) => c.id === celId, delta);
}

/**
 * Point-inserts a selected group of cels shifted by `delta` frames,
 * continuing to push collided neighbors until the group clears them.
 */
export function reorderSelectedCelsGroup(
  origCels: TimelineCel[],
  selectedIds: Set<string>,
  delta: number
): TimelineCel[] {
  return reorderCelsDirectionally(origCels, (c) => selectedIds.has(c.id), delta);
}

/**
 * Resizes a cel's right edge (`duration`), rippling neighbors to the right only on collision.
 * When `maxSourceDuration` is specified (for animated Smart Object clips), the right edge
 * cannot expand past the remaining length of the active source or Play Range.
 */
export function resizeCelRight(
  origCels: TimelineCel[],
  celId: string,
  newDuration: number,
  maxSourceDuration?: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const target = cels[idx];
  let nextDur = Math.max(1, Math.round(newDuration));
  if (maxSourceDuration !== undefined && maxSourceDuration > 0) {
    const inOffset = Math.max(0, Math.floor(target.sourceStartFrame ?? 0));
    const maxAllowed = Math.max(1, Math.floor(maxSourceDuration - inOffset));
    nextDur = Math.min(nextDur, maxAllowed);
  }
  target.duration = nextDur;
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
 * When `trackSourceStart` is true (for animated Smart Object clips), trimming inward
 * shifts `sourceStartFrame` forward and expanding outward restores trimmed frames back
 * down to `0` without stretching past the source start.
 */
export function resizeCelLeft(
  origCels: TimelineCel[],
  celId: string,
  newStart: number,
  trackSourceStart = false
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const idx = cels.findIndex((c) => c.id === celId);
  if (idx === -1) return cels;

  const target = cels[idx];
  const origStart = target.startFrame;
  const origEnd = origStart + Math.max(1, target.duration);
  const prevEnd =
    idx > 0
      ? cels[idx - 1].startFrame + Math.max(1, cels[idx - 1].duration)
      : 0;
  let minStart = prevEnd;
  if (trackSourceStart) {
    const curIn = Math.max(0, Math.floor(target.sourceStartFrame ?? 0));
    minStart = Math.max(prevEnd, origStart - curIn);
  }
  const clampedStart = Math.max(minStart, Math.min(origEnd - 1, Math.round(newStart)));
  const delta = clampedStart - origStart;

  target.startFrame = clampedStart;
  target.duration = Math.max(1, origEnd - clampedStart);
  if (trackSourceStart) {
    target.sourceStartFrame = Math.max(
      0,
      Math.floor(target.sourceStartFrame ?? 0) + delta
    );
  }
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
 * Slides the shared boundary between two adjacent cels (`leftCelId` ending where `rightCelId` starts)
 * by `delta` frames without shifting any other cels on the track.
 */
export function rollAdjacentCels(
  origCels: TimelineCel[],
  leftCelId: string,
  rightCelId: string,
  delta: number
): TimelineCel[] {
  const cels = origCels
    .map((c) => ({ ...c }))
    .sort((a, b) => a.startFrame - b.startFrame);
  const left = cels.find((c) => c.id === leftCelId);
  const right = cels.find((c) => c.id === rightCelId);
  if (!left || !right) return cels;

  const origLeftDur = Math.max(1, left.duration);
  const origRightDur = Math.max(1, right.duration);
  const clampedDelta = Math.max(
    -(origLeftDur - 1),
    Math.min(origRightDur - 1, Math.round(delta))
  );
  if (clampedDelta === 0) return cels;

  left.duration = origLeftDur + clampedDelta;
  right.startFrame = right.startFrame + clampedDelta;
  right.duration = origRightDur - clampedDelta;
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
 * Inserts a new cel at `targetFrame` and pushes colliding cels forward
 * while letting non-adjacent gaps absorb the insertion.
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

  let cursor = insertFrame + dur;
  for (const cel of cels) {
    if (cel.startFrame >= insertFrame || cel.startFrame + Math.max(1, cel.duration) > insertFrame) {
      if (cel.startFrame < cursor) {
        cel.startFrame = cursor;
      }
      cursor = Math.max(cursor, cel.startFrame + Math.max(1, cel.duration));
    }
  }

  cels.push(inserted);
  cels.sort((a, b) => a.startFrame - b.startFrame);

  // Resolve any remaining overlaps on the single-line track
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

/**
 * Reorders original cels in an animated folder's track to match the folder's
 * top-to-bottom layer order. Cells before the first changed index stay untouched
 * (position and duration preserved); subsequent cells are packed sequentially
 * right after the preceding cell, keeping their own durations.
 */
export function reorderTrackCelsToMatchFolder(
  data: TimelineData,
  folder: FolderNode
): TimelineData | null {
  const track = data.tracks.find((t) => t.nodeId === folder.id);
  if (!track || track.cels.length === 0) return null;

  const celLayers: LayerNode[] = [];
  for (let i = folder.children.length - 1; i >= 0; i--) {
    const ch = folder.children[i];
    if (ch.kind === "layer" && (ch.timelineRole ?? "cel") === "cel") {
      celLayers.push(ch);
    }
  }
  if (celLayers.length === 0) return null;

  const currentOrig = track.cels
    .filter((c) => !c.isClone)
    .sort((a, b) => a.startFrame - b.startFrame);
  const origByLayerId = new Map<string, TimelineCel>();
  for (const cel of currentOrig) {
    if (!origByLayerId.has(cel.layerId)) {
      origByLayerId.set(cel.layerId, cel);
    }
  }

  const desiredOrig: TimelineCel[] = [];
  for (const layer of celLayers) {
    const cel = origByLayerId.get(layer.id);
    if (cel) desiredOrig.push({ ...cel });
  }
  if (desiredOrig.length !== currentOrig.length) return null;

  let firstChangedIdx = -1;
  for (let i = 0; i < desiredOrig.length; i++) {
    if (desiredOrig[i].layerId !== currentOrig[i].layerId) {
      firstChangedIdx = i;
      break;
    }
  }
  if (firstChangedIdx === -1) return null;

  const next = cloneTimelineData(data);
  const nextTrack = next.tracks.find((t) => t.id === track.id);
  if (!nextTrack) return null;

  let cursor =
    firstChangedIdx === 0
      ? currentOrig[0].startFrame
      : desiredOrig[firstChangedIdx - 1].startFrame +
        Math.max(1, desiredOrig[firstChangedIdx - 1].duration);

  for (let i = firstChangedIdx; i < desiredOrig.length; i++) {
    desiredOrig[i].startFrame = cursor;
    cursor += Math.max(1, desiredOrig[i].duration);
  }

  const clones = nextTrack.cels
    .filter((c) => c.isClone)
    .map((c) => ({ ...c }));

  const merged = [...desiredOrig, ...clones].sort((a, b) => {
    if (a.startFrame !== b.startFrame) return a.startFrame - b.startFrame;
    return a.isClone === b.isClone ? 0 : a.isClone ? 1 : -1;
  });

  // Ensure no overlap with any clones
  for (let i = 1; i < merged.length; i++) {
    const prevEnd = merged[i - 1].startFrame + Math.max(1, merged[i - 1].duration);
    if (merged[i].startFrame < prevEnd) {
      merged[i].startFrame = prevEnd;
    }
  }

  nextTrack.cels = merged;
  next.totalFrames = computeTimelineMaxFrame(next);
  return next;
}
