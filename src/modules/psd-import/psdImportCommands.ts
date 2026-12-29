import type {
  Command,
  DocumentNode,
  DocumentStore,
  SmartObjectSource,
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

export interface PsdImportIntoCurrentCommandOptions {
  doc: DocumentStore;
  nodes: DocumentNode[];
  timeline: TimelineData;
  smartSources?: Record<string, SmartObjectSource>;
  firstLayerId: string | null;
  label: string;
}

/**
 * Inserts converted PSD nodes, smart object sources, and timeline tracks into
 * the active document as one atomic Undo/Redo step.
 */
export function createPsdImportIntoCurrentCommand(
  opts: PsdImportIntoCurrentCommandOptions
): Command {
  const { doc, nodes, timeline, smartSources, firstLayerId, label } = opts;
  const beforeTl = cloneTimeline(doc.getState().timeline);
  const beforeActiveId = doc.getState().activeNodeId;
  const beforeSelectedIds = [...doc.getSelectedNodeIds()];
  const insertedIds = nodes.map((n) => n.id);
  const addedSourceIds = smartSources ? Object.keys(smartSources) : [];
  const baseInsertIndex = doc.getState().nodes.length;

  const computeAfterTimeline = (): TimelineData => {
    const next = cloneTimeline(beforeTl);
    for (const tr of timeline.tracks) {
      next.tracks = next.tracks.filter((t) => t.nodeId !== tr.nodeId);
      next.tracks.push(cloneTrack(tr));
    }
    next.totalFrames = Math.max(next.totalFrames, timeline.totalFrames);
    if (timeline.tracks.length > 0) {
      next.panelOpen = true;
    }
    if (timeline.playRanges && timeline.playRanges.length > 0) {
      next.playRanges = [...(next.playRanges ?? []), ...timeline.playRanges.map((r) => ({ ...r }))];
    }
    return next;
  };

  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      if (smartSources) {
        for (const src of Object.values(smartSources)) {
          doc.setSmartSource(src);
        }
      }
      for (let i = 0; i < nodes.length; i++) {
        doc.insertNode(nodes[i], null, baseInsertIndex + i);
      }
      doc.setTimelineData(computeAfterTimeline(), true);
      if (firstLayerId) {
        doc.setSelectedNodeIds([firstLayerId]);
        doc.setActiveNode(firstLayerId);
      } else if (insertedIds.length > 0) {
        doc.setSelectedNodeIds([insertedIds[0]]);
        doc.setActiveNode(insertedIds[0]);
      }
      doc.markActiveDirty();
    },
    undo(): void {
      for (const id of insertedIds) {
        doc.removeNode(id);
      }
      for (const sid of addedSourceIds) {
        doc.deleteSmartSource(sid);
      }
      doc.setTimelineData(cloneTimeline(beforeTl), true);
      doc.setSelectedNodeIds(beforeSelectedIds);
      doc.setActiveNode(beforeActiveId);
      doc.markActiveDirty();
    },
  };
}
