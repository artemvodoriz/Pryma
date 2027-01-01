import {
  cloneTimelineData,
  type BlendMode,
  type Command,
  type DocumentNode,
  type DocumentStore,
  type ExportCropZone,
  type FolderNode,
  type LayerFxItem,
  type LayerNode,
  type MaskMode,
  type TimelineData,
  type TimelineLayerRole,
  type TimelineTrack,
} from "../../core";

interface NodeTimelineMeta {
  timelineRole: TimelineLayerRole | undefined;
  isAnimated: boolean | undefined;
  name: string;
}

function captureTimelineRoles(doc: DocumentStore): Map<string, NodeTimelineMeta> {
  const map = new Map<string, NodeTimelineMeta>();
  const walk = (nodes: DocumentNode[]) => {
    for (const n of nodes) {
      map.set(n.id, {
        timelineRole: n.timelineRole,
        isAnimated: n.isAnimated,
        name: n.name,
      });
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
        n.isAnimated = prev.isAnimated;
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
  const beforeTl = cloneTimelineData(doc.getState().timeline);
  const beforeRoles = captureTimelineRoles(doc);
  let afterTl: TimelineData | null = null;
  let afterRoles: Map<string, NodeTimelineMeta> | null = null;

  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      if (afterTl && afterRoles) {
        doc.insertNode(node, parentId, index);
        restoreTimelineRoles(doc, afterRoles);
        doc.setTimelineData(cloneTimelineData(afterTl), true);
        doc.setActiveNode(node.id);
        return;
      }

      if (timelineTracks && timelineTracks.length > 0) {
        const curTl = doc.getState().timeline;
        const cloned = cloneTimelineData({
          ...curTl,
          tracks: curTl.tracks,
        });
        const incomingNodeIds = new Set(timelineTracks.map((t) => t.nodeId));
        const baseTracks = cloned.tracks.filter(
          (t) => !incomingNodeIds.has(t.nodeId)
        );
        const addedTracks = cloneTimelineData({
          ...curTl,
          tracks: timelineTracks,
        }).tracks;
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
          for (const k of tr.levelsKeyframes ?? []) {
            maxF = Math.max(maxF, k.frame + 1);
          }
          for (const k of tr.hsbKeyframes ?? []) {
            maxF = Math.max(maxF, k.frame + 1);
          }
          for (const k of tr.transformKeyframes ?? []) {
            maxF = Math.max(maxF, k.frame + 1);
          }
        }
        const nextTl: TimelineData = {
          ...cloned,
          totalFrames: maxF,
          tracks: allTracks,
        };
        doc.setTimelineData(nextTl, false);
      }
      doc.insertNode(node, parentId, index);
      doc.setActiveNode(node.id);
      afterTl = cloneTimelineData(doc.getState().timeline);
      afterRoles = captureTimelineRoles(doc);
    },
    undo(): void {
      doc.removeNode(node.id);
      restoreTimelineRoles(doc, beforeRoles);
      doc.setTimelineData(cloneTimelineData(beforeTl), true);
      doc.setActiveNode(prevActiveId);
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
  const beforeTl = cloneTimelineData(doc.getState().timeline);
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
      doc.setTimelineData(cloneTimelineData(beforeTl), true);
      doc.setActiveNode(prevActiveId);
    },
  };
}

function syncFolderChildrenToTrackOrder(
  doc: DocumentStore,
  folderId: string | null,
  tl: TimelineData
): void {
  if (!folderId) return;
  const folder = doc.findNode(folderId);
  if (!folder || folder.kind !== "folder" || !folder.isAnimated) return;
  const track = tl.tracks.find((t) => t.nodeId === folder.id);
  if (!track || track.cels.length === 0) return;

  const celSlotIndices: number[] = [];
  const celById = new Map<string, LayerNode>();
  for (let i = folder.children.length - 1; i >= 0; i--) {
    const ch = folder.children[i];
    if (ch.kind === "layer" && (ch.timelineRole ?? "cel") === "cel") {
      celSlotIndices.push(i);
      celById.set(ch.id, ch);
    }
  }

  const orderedOrig = track.cels
    .filter((c) => !c.isClone && celById.has(c.layerId))
    .sort((a, b) => a.startFrame - b.startFrame);

  if (celSlotIndices.length !== orderedOrig.length || orderedOrig.length <= 1) {
    return;
  }

  for (let k = 0; k < celSlotIndices.length; k++) {
    const targetLayer = celById.get(orderedOrig[k].layerId);
    if (targetLayer) {
      folder.children[celSlotIndices[k]] = targetLayer;
    }
  }
}

export function createMoveNodeCommand(
  doc: DocumentStore,
  nodeId: string,
  fromParentId: string | null,
  fromIndex: number,
  toParentId: string | null,
  toIndex: number,
  afterTl?: TimelineData
): Command {
  const beforeTl = cloneTimelineData(doc.getState().timeline);
  const beforeRoles = captureTimelineRoles(doc);
  const beforeToNode = toParentId ? doc.findNode(toParentId) : null;
  const beforeToChildren =
    beforeToNode && beforeToNode.kind === "folder"
      ? [...beforeToNode.children]
      : null;

  return {
    id: crypto.randomUUID(),
    label: "Reorder Layer",
    execute(): void {
      if (afterTl) {
        doc.setTimelineData(cloneTimelineData(afterTl), false);
      }
      doc.moveNode(
        nodeId,
        toParentId,
        toIndex,
        afterTl ? { timelineAlreadySynced: true } : undefined
      );
      if (afterTl) {
        syncFolderChildrenToTrackOrder(doc, toParentId, afterTl);
        doc.setTimelineData(cloneTimelineData(afterTl), true);
      }
    },
    undo(): void {
      const reverseIndex =
        fromParentId === toParentId && fromIndex >= toIndex
          ? fromIndex + 1
          : fromIndex;
      doc.moveNode(nodeId, fromParentId, reverseIndex, {
        timelineAlreadySynced: true,
      });
      if (beforeToChildren && toParentId) {
        const toNode = doc.findNode(toParentId);
        if (toNode && toNode.kind === "folder") {
          toNode.children = [...beforeToChildren];
        }
      }
      restoreTimelineRoles(doc, beforeRoles);
      doc.setTimelineData(cloneTimelineData(beforeTl), true);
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
  const beforeTl = cloneTimelineData(doc.getState().timeline);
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
      doc.setTimelineData(cloneTimelineData(beforeTl), true);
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
  const beforeTl = cloneTimelineData(doc.getState().timeline);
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
      doc.setTimelineData(cloneTimelineData(beforeTl), true);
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
  const beforeTl = cloneTimelineData(doc.getState().timeline);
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
      doc.setTimelineData(cloneTimelineData(beforeTl), true);
      doc.setSelectedNodeIds(removedSnapshots.map((s) => s.node.id));
      doc.setActiveNode(prevActiveId);
    },
  };
}
