import type { Command, DocumentNode, LayerNode, PrymaHub } from "../../core";

/**
 * Recursively collects all LayerNodes contained within a node
 * (returns [node] for a layer, or all descendant layers for a folder).
 */
export function collectNestedLayers(node: DocumentNode): LayerNode[] {
  if (node.kind === "layer") return [node];
  const result: LayerNode[] = [];
  for (const child of node.children) {
    result.push(...collectNestedLayers(child));
  }
  return result;
}

interface BakedLayerSnapshot {
  layer: LayerNode;
  beforePixels: Uint32Array;
  afterPixels: Uint32Array;
  beforeOverscan?: Uint32Array;
  afterOverscan?: Uint32Array;
}

/**
 * Builds an undoable Command that destructively bakes an adjustment effect
 * into all target layer pixel buffers (and overscan buffers if present)
 * and clears the non-destructive adjustment property on the target node.
 */
export function createBakeAdjustmentCommand<
  K extends "levels" | "hsb",
  T extends NonNullable<DocumentNode[K]>,
>(options: {
  hub: PrymaHub;
  node: DocumentNode;
  propKey: K;
  label: string;
  beforeProp: T | undefined;
  applyEffect: (buf: Uint32Array) => void;
}): Command {
  const { hub, node, propKey, label, beforeProp, applyEffect } = options;
  const layers = collectNestedLayers(node);

  const snapshots: BakedLayerSnapshot[] = layers.map((layer) => {
    const beforePixels = new Uint32Array(layer.pixels);
    const afterPixels = new Uint32Array(layer.pixels);
    applyEffect(afterPixels);

    let beforeOverscan: Uint32Array | undefined;
    let afterOverscan: Uint32Array | undefined;
    if (layer.overscan) {
      beforeOverscan = new Uint32Array(layer.overscan.pixels);
      afterOverscan = new Uint32Array(layer.overscan.pixels);
      applyEffect(afterOverscan);
    }

    return {
      layer,
      beforePixels,
      afterPixels,
      beforeOverscan,
      afterOverscan,
    };
  });

  const emitUpdates = () => {
    for (const snap of snapshots) {
      if (snap.layer.id !== node.id) {
        hub.events.emit("layer:updated", { nodeId: snap.layer.id });
      }
    }
    hub.events.emit("document:dirty", {});
  };

  return {
    id: `bake-${propKey}-${Date.now().toString(36)}`,
    label,
    execute: () => {
      for (const snap of snapshots) {
        snap.layer.pixels.set(snap.afterPixels);
        if (snap.layer.overscan && snap.afterOverscan) {
          snap.layer.overscan.pixels.set(snap.afterOverscan);
        }
      }
      hub.doc.updateNodeProps(node.id, { [propKey]: undefined });
      emitUpdates();
    },
    undo: () => {
      for (const snap of snapshots) {
        snap.layer.pixels.set(snap.beforePixels);
        if (snap.layer.overscan && snap.beforeOverscan) {
          snap.layer.overscan.pixels.set(snap.beforeOverscan);
        }
      }
      hub.doc.updateNodeProps(node.id, {
        [propKey]: beforeProp ? { ...beforeProp } : undefined,
      });
      emitUpdates();
    },
  };
}
