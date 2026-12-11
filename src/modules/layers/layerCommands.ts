import type {
  Command,
  DocumentNode,
  DocumentStore,
} from "../../core";

export function createAddNodeCommand(
  doc: DocumentStore,
  node: DocumentNode,
  parentId: string | null,
  index: number,
  prevActiveId: string | null
): Command {
  const label = node.kind === "folder" ? "Add Folder" : "Add Layer";
  return {
    id: crypto.randomUUID(),
    label,
    execute(): void {
      doc.insertNode(node, parentId, index);
      doc.setActiveNode(node.id);
    },
    undo(): void {
      doc.removeNode(node.id);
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
    },
  };
}

export interface NodePropPatch {
  name?: string;
  visible?: boolean;
  opacity?: number;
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
