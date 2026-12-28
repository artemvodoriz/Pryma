import type {
  Command,
  DocumentStore,
  FolderNode,
  TimelineData,
  TimelineTrack,
} from "../../core";

function cloneTrack(t: TimelineTrack): TimelineTrack {
  return {
    id: t.id,
    nodeId: t.nodeId,
    collapsed: t.collapsed,
    ...(t.onionSkin ? { onionSkin: true } : {}),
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
    ...(t.levelsKeyframes
      ? {
          levelsKeyframes: t.levelsKeyframes.map((k) => ({
            ...k,
            levels: { ...k.levels },
            inEase: { ...k.inEase },
            outEase: { ...k.outEase },
          })),
        }
      : {}),
    ...(t.hsbKeyframes
      ? {
          hsbKeyframes: t.hsbKeyframes.map((k) => ({
            ...k,
            hsb: { ...k.hsb },
            inEase: { ...k.inEase },
            outEase: { ...k.outEase },
          })),
        }
      : {}),
    ...(t.transformKeyframes
      ? {
          transformKeyframes: t.transformKeyframes.map((k) => ({
            ...k,
            inEase: { ...k.inEase },
            outEase: { ...k.outEase },
          })),
        }
      : {}),
  };
}

function cloneTimeline(src: TimelineData): TimelineData {
  return {
    version: src.version,
    fps: src.fps,
    currentFrame: src.currentFrame,
    totalFrames: src.totalFrames,
    panelOpen: Boolean(src.panelOpen),
    tracks: src.tracks.map(cloneTrack),
    playRanges: src.playRanges ? src.playRanges.map((r) => ({ ...r })) : [],
    activeRangeId: src.activeRangeId ?? null,
  };
}

export interface ImportAnimationCommandOptions {
  doc: DocumentStore;
  folder: FolderNode;
  track: TimelineTrack;
  parentId: string | null;
  insertIndex: number;
  /** Optional FPS override when importing into an existing document without overwriting unexpectedly. */
  fps?: number;
  label: string;
  firstLayerId: string | null;
}

/**
 * Inserts an imported animated folder and its timeline track as a single
 * atomic Undo/Redo command, restoring the previous timeline and selection on undo.
 */
export function createImportAnimationCommand(
  opts: ImportAnimationCommandOptions
): Command {
  const { doc, folder, track, parentId, insertIndex, label, firstLayerId } = opts;
  const beforeTl = cloneTimeline(doc.getState().timeline);
  const beforeActiveId = doc.getState().activeNodeId;
  const beforeSelectedIds = [...doc.getSelectedNodeIds()];

  const computeAfterTimeline = (): TimelineData => {
    const next = cloneTimeline(beforeTl);
    next.tracks = next.tracks.filter((t) => t.nodeId !== folder.id);
    next.tracks.push(cloneTrack(track));
    let maxEnd = 0;
    for (const c of track.cels) {
      const end = c.startFrame + Math.max(1, c.duration);
      if (end > maxEnd) maxEnd = end;
    }
    next.totalFrames = Math.max(next.totalFrames, maxEnd + 5);
    next.panelOpen = true;
    if (opts.fps !== undefined && Number.isFinite(opts.fps) && opts.fps > 0) {
      next.fps = Math.max(1, Math.min(60, Math.round(opts.fps)));
    }
    return next;
  };

  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      doc.insertNode(folder, parentId, insertIndex);
      doc.setTimelineData(computeAfterTimeline(), true);
      if (firstLayerId) {
        doc.setSelectedNodeIds([firstLayerId]);
        doc.setActiveNode(firstLayerId);
      } else {
        doc.setSelectedNodeIds([folder.id]);
        doc.setActiveNode(folder.id);
      }
      doc.markActiveDirty();
    },
    undo(): void {
      doc.removeNode(folder.id);
      doc.setTimelineData(cloneTimeline(beforeTl), true);
      doc.setSelectedNodeIds(beforeSelectedIds);
      doc.setActiveNode(beforeActiveId);
      doc.markActiveDirty();
    },
  };
}
