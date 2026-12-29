import type {
  BlendMode,
  Command,
  DocumentNode,
  DocumentStore,
  ExportCropZone,
  FolderNode,
  LayerFxItem,
  LayerNode,
  MaskMode,
  TimelineData,
  TimelineLayerRole,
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
  };
}

function cloneTimelineSnapshot(src: TimelineData): TimelineData {
  return {
    ...src,
    playRanges: src.playRanges?.map((r) => ({ ...r })),
    tracks: src.tracks.map(cloneTrack),
  };
}

interface NodeTimelineMeta {
  timelineRole: TimelineLayerRole | undefined;
  name: string;
}

function captureTimelineRoles(doc: DocumentStore): Map<string, NodeTimelineMeta> {
  const map = new Map<string, NodeTimelineMeta>();
  const walk = (nodes: DocumentNode[]) => {
    for (const n of nodes) {
      map.set(n.id, { timelineRole: n.timelineRole, name: n.name });
      if (n.kind === "folder") walk(n.children);
    }
  };
  walk(doc.getState().nodes);
  return map;
}

function restoreTimelineRoles(
  doc: DocumentStore,
  roles: Map<string, NodeTimelineMeta>
): void {
  const walk = (nodes: DocumentNode[]) => {
    for (const n of nodes) {
      const prev = roles.get(n.id);
      if (prev) {
        n.timelineRole = prev.timelineRole;
        n.name = prev.name;
      }
      if (n.kind === "folder") walk(n.children);
    }
  };
  walk(doc.getState().nodes);
}

export function createAddNodeCommand(
  doc: DocumentStore,
  node: DocumentNode,
  parentId: string | null,
  index: number,
  prevActiveId: string | null,
  timelineTracks?: TimelineTrack[],
  customLabel?: string
): Command {
  const label = customLabel ?? (node.kind === "folder" ? "Add Folder" : "Add Layer");
  let hadTimelineBefore = false;
  let beforeTracks: TimelineTrack[] | null = null;
  let beforeTotalFrames = 0;

  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      if (timelineTracks && timelineTracks.length > 0) {
        const curTl = doc.getState().timeline;
        hadTimelineBefore = Boolean(curTl);
        if (curTl) {
          beforeTracks = curTl.tracks.map(cloneTrack);
          beforeTotalFrames = curTl.totalFrames;
        } else {
          beforeTracks = null;
        }
        const incomingNodeIds = new Set(timelineTracks.map((t) => t.nodeId));
        const baseTracks = curTl
          ? curTl.tracks.filter((t) => !incomingNodeIds.has(t.nodeId)).map(cloneTrack)
          : [];
        const addedTracks = timelineTracks.map(cloneTrack);
        const allTracks = [...baseTracks, ...addedTracks];
        let maxF = curTl?.totalFrames ?? 1;
        for (const tr of addedTracks) {
          for (const c of tr.cels) {
            maxF = Math.max(maxF, c.startFrame + c.duration);
          }
          for (const k of tr.keyframes) {
            maxF = Math.max(maxF, k.frame + 1);
          }
          for (const k of tr.opacityKeyframes) {
            maxF = Math.max(maxF, k.frame + 1);
          }
        }
        const nextTl: TimelineData = curTl
          ? {
              ...curTl,
              totalFrames: maxF,
              tracks: allTracks,
            }
          : {
              version: 1,
              fps: 12,
              currentFrame: 0,
              totalFrames: maxF,
              panelOpen: false,
              tracks: allTracks,
            };
        doc.setTimelineData(nextTl, false);
      }
      doc.insertNode(node, parentId, index);
      doc.setActiveNode(node.id);
    },
    undo(): void {
      doc.removeNode(node.id);
      doc.setActiveNode(prevActiveId);
      if (timelineTracks && timelineTracks.length > 0) {
        const curTl = doc.getState().timeline;
        if (hadTimelineBefore && curTl && beforeTracks) {
          doc.setTimelineData(
            {
              ...curTl,
              totalFrames: beforeTotalFrames,
              tracks: beforeTracks.map(cloneTrack),
            },
            true
          );
        }
      }
    },
  };
}

export function createRemoveNodeCommand(
  doc: DocumentStore,
  nodeId: string
): Command {
  let snapshot: {
    node: DocumentNode;
    parentId: string | null;
    index: number;
  } | null = null;
  const prevActiveId = doc.getState().activeNodeId;
  const beforeTl = cloneTimelineSnapshot(doc.getState().timeline);
  const beforeRoles = captureTimelineRoles(doc);

  return {
    id: crypto.randomUUID(),
    label: "Delete Layer",
    execute(): void {
      const removed = doc.removeNode(nodeId);
      if (removed && !snapshot) {
        snapshot = removed;
      }
    },
    undo(): void {
      if (!snapshot) return;
      doc.insertNode(snapshot.node, snapshot.parentId, snapshot.index);
      restoreTimelineRoles(doc, beforeRoles);
      doc.setTimelineData(cloneTimelineSnapshot(beforeTl), true);
      doc.setActiveNode(prevActiveId);
    },
  };
}

export function createMoveNodeCommand(
  doc: DocumentStore,
  nodeId: string,
  fromParentId: string | null,
  fromIndex: number,
  toParentId: string | null,
  toIndex: number
): Command {
  const beforeTl = cloneTimelineSnapshot(doc.getState().timeline);
  const beforeRoles = captureTimelineRoles(doc);

  return {
    id: crypto.randomUUID(),
    label: "Reorder Layer",
    execute(): void {
      doc.moveNode(nodeId, toParentId, toIndex);
    },
    undo(): void {
      const reverseIndex =
        fromParentId === toParentId && fromIndex >= toIndex
          ? fromIndex + 1
          : fromIndex;
      doc.moveNode(nodeId, fromParentId, reverseIndex);
      restoreTimelineRoles(doc, beforeRoles);
      doc.setTimelineData(cloneTimelineSnapshot(beforeTl), true);
    },
  };
}

export interface NodePropPatch {
  name?: string;
  visible?: boolean;
  locked?: boolean;
  alphaLocked?: boolean;
  opacity?: number;
  blendMode?: BlendMode;
  maskMode?: MaskMode;
  fx?: LayerFxItem[];
  color?: string | null;
  cropZone?: ExportCropZone;
  isAnimated?: boolean;
  timelineRole?: TimelineLayerRole;
}

export function createSetNodeColorCommand(
  doc: DocumentStore,
  updates: Array<{ id: string; before: string | null; after: string | null }>
): Command {
  return {
    id: crypto.randomUUID(),
    label: "Set Layer Color",
    execute(): void {
      for (const u of updates) {
        doc.updateNodeProps(u.id, { color: u.after });
      }
    },
    undo(): void {
      for (const u of updates) {
        doc.updateNodeProps(u.id, { color: u.before });
      }
    },
  };
}

export function createUpdateNodePropCommand(
  doc: DocumentStore,
  nodeId: string,
  label: string,
  before: NodePropPatch,
  after: NodePropPatch
): Command {
  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      doc.updateNodeProps(nodeId, after);
    },
    undo(): void {
      doc.updateNodeProps(nodeId, before);
    },
  };
}

export interface GroupEntrySource {
  id: string;
  parentId: string | null;
  index: number;
}

export function createGroupNodesCommand(
  doc: DocumentStore,
  entries: GroupEntrySource[],
  folder: FolderNode,
  targetParentId: string | null,
  targetIndex: number,
  prevActiveId: string | null
): Command {
  const beforeTl = cloneTimelineSnapshot(doc.getState().timeline);
  const beforeRoles = captureTimelineRoles(doc);

  return {
    id: crypto.randomUUID(),
    label: "Group Layers",
    execute(): void {
      folder.expanded = true;
      doc.insertNode(folder, targetParentId, targetIndex);
      for (let i = 0; i < entries.length; i++) {
        doc.moveNode(entries[i].id, folder.id, i);
      }
      doc.setSelectedNodeIds([folder.id]);
      doc.setActiveNode(folder.id);
    },
    undo(): void {
      const sorted = [...entries].sort((a, b) => a.index - b.index);
      for (const entry of sorted) {
        doc.moveNode(entry.id, entry.parentId, entry.index);
      }
      doc.removeNode(folder.id);
      restoreTimelineRoles(doc, beforeRoles);
      doc.setTimelineData(cloneTimelineSnapshot(beforeTl), true);
      doc.setSelectedNodeIds(entries.map((e) => e.id));
      doc.setActiveNode(prevActiveId);
    },
  };
}

export function createUngroupFolderCommand(
  doc: DocumentStore,
  folder: FolderNode,
  folderParentId: string | null,
  folderIndex: number,
  prevActiveId: string | null
): Command {
  const childIds = folder.children.map((c) => c.id);
  const emptyFolderSnapshot: FolderNode = {
    ...folder,
    children: [],
  };
  const beforeTl = cloneTimelineSnapshot(doc.getState().timeline);
  const beforeRoles = captureTimelineRoles(doc);

  return {
    id: crypto.randomUUID(),
    label: "Ungroup",
    execute(): void {
      for (let i = 0; i < childIds.length; i++) {
        doc.moveNode(childIds[i], folderParentId, folderIndex + i);
      }
      doc.removeNode(folder.id);
      if (childIds.length > 0) {
        doc.setActiveNode(childIds[childIds.length - 1]);
      }
    },
    undo(): void {
      doc.insertNode(
        { ...emptyFolderSnapshot, children: [] },
        folderParentId,
        folderIndex
      );
      for (let i = 0; i < childIds.length; i++) {
        doc.moveNode(childIds[i], folder.id, i);
      }
      restoreTimelineRoles(doc, beforeRoles);
      doc.setTimelineData(cloneTimelineSnapshot(beforeTl), true);
      doc.setActiveNode(prevActiveId);
    },
  };
}

/**
 * Creates an undoable command that merges multiple selected nodes into a single layer.
 */
export function createMergeNodesCommand(
  doc: DocumentStore,
  entries: GroupEntrySource[],
  mergedLayer: LayerNode,
  targetParentId: string | null,
  targetIndex: number,
  prevActiveId: string | null,
  label = "Merge Layers"
): Command {
  const beforeTl = cloneTimelineSnapshot(doc.getState().timeline);
  const beforeRoles = captureTimelineRoles(doc);
  let removedSnapshots: Array<{
    node: DocumentNode;
    parentId: string | null;
    index: number;
  }> = [];

  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      doc.insertNode(mergedLayer, targetParentId, targetIndex);
      const snapshots: Array<{
        node: DocumentNode;
        parentId: string | null;
        index: number;
      }> = [];
      for (const entry of entries) {
        const removed = doc.removeNode(entry.id);
        if (removed) {
          snapshots.push(removed);
        }
      }
      if (removedSnapshots.length === 0) {
        removedSnapshots = snapshots;
      }
      doc.setSelectedNodeIds([mergedLayer.id]);
      doc.setActiveNode(mergedLayer.id);
    },
    undo(): void {
      doc.removeNode(mergedLayer.id);
      for (let i = removedSnapshots.length - 1; i >= 0; i--) {
        const snap = removedSnapshots[i];
        doc.insertNode(snap.node, snap.parentId, snap.index);
      }
      restoreTimelineRoles(doc, beforeRoles);
      doc.setTimelineData(cloneTimelineSnapshot(beforeTl), true);
      doc.setSelectedNodeIds(removedSnapshots.map((s) => s.node.id));
      doc.setActiveNode(prevActiveId);
    },
  };
}
