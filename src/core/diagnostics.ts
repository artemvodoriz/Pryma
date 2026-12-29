import { invoke } from "@tauri-apps/api/core";
import { showConfirmDialog } from "./confirmDialog";
import type { PrymaHub } from "./Hub";
import type { DocumentNode } from "./types";

export type DiagLevel = "info" | "warn" | "error" | "fatal";

const HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_ARG_LEN = 1200;

let initialized = false;
let inConsoleHook = false;
let lastAction = "startup";
let currentTool = "none";
let heartbeatTimerId: number | null = null;
let crashPromptTimerId: number | null = null;
let hubUnsubscribers: Array<() => void> = [];

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatUnknown(value: unknown): string {
  if (value instanceof Error) {
    return value.stack ? `${value.name}: ${value.message}\n${value.stack}` : `${value.name}: ${value.message}`;
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    const serialized = JSON.stringify(value);
    return serialized !== undefined ? serialized : String(value);
  } catch {
    return String(value);
  }
}

function formatConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      const text = formatUnknown(arg);
      return text.length > MAX_ARG_LEN ? `${text.slice(0, MAX_ARG_LEN)}...[truncated]` : text;
    })
    .join(" ");
}

function basename(path: string | null): string {
  if (!path) return "unsaved";
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || "file";
}

function summarizeNodes(nodes: DocumentNode[]): { layers: number; smart: number; rasterBytes: number } {
  let layers = 0;
  let smart = 0;
  let rasterBytes = 0;
  for (const node of nodes) {
    if (node.kind === "folder") {
      const sub = summarizeNodes(node.children);
      layers += sub.layers;
      smart += sub.smart;
      rasterBytes += sub.rasterBytes;
    } else {
      layers += 1;
      if (node.smart) {
        smart += 1;
      }
      if (node.pixels) {
        rasterBytes += node.pixels.byteLength;
      }
      if (node.overscan?.pixels) {
        rasterBytes += node.overscan.pixels.byteLength;
      }
    }
  }
  return { layers, smart, rasterBytes };
}

/**
 * Estimates total raw pixel buffer size (in bytes) of a node tree.
 */
export function estimateDocumentPixelBytes(nodes: DocumentNode[]): number {
  return summarizeNodes(nodes).rasterBytes;
}

/**
 * Sends a structured diagnostic log line to the Rust backend log file.
 * Fails silently so diagnostics never disrupt editor execution.
 */
export function diagLog(level: DiagLevel, source: string, message: string): void {
  if (!isTauriRuntime()) return;
  void invoke("log_client_event", { level, source, message }).catch(() => {
    // Never recurse or throw from diagnostics logging.
  });
}

/**
 * Installs global JS error, unhandled promise rejection, and console warning/error hooks.
 */
export function initDiagnostics(appVersion: string): void {
  if (initialized) return;
  initialized = true;

  const nav = typeof navigator !== "undefined" ? navigator : null;
  const scr = typeof screen !== "undefined" ? screen : null;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio : 1;
  const perfMem = (
    typeof performance !== "undefined"
      ? (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory
      : undefined
  );
  const heapMb = perfMem?.usedJSHeapSize
    ? (perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(1)
    : "n/a";

  diagLog(
    "info",
    "frontend",
    `boot version=${appVersion} dpr=${dpr} screen=${scr ? `${scr.width}x${scr.height}` : "n/a"} cores=${nav?.hardwareConcurrency ?? "n/a"} heap_mb=${heapMb} ua="${nav?.userAgent ?? "unknown"}"`
  );

  window.addEventListener("error", (event) => {
    const loc = event.filename ? ` at ${event.filename}:${event.lineno}:${event.colno}` : "";
    const detail = event.error ? formatUnknown(event.error) : event.message;
    diagLog("error", "window.error", `${detail}${loc} lastAction=${lastAction}`);
  });

  window.addEventListener("unhandledrejection", (event) => {
    diagLog(
      "error",
      "unhandledrejection",
      `${formatUnknown(event.reason)} lastAction=${lastAction}`
    );
  });

  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    originalError(...args);
    if (inConsoleHook) return;
    inConsoleHook = true;
    try {
      diagLog("error", "console.error", formatConsoleArgs(args));
    } finally {
      inConsoleHook = false;
    }
  };

  const originalWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    originalWarn(...args);
    if (inConsoleHook) return;
    inConsoleHook = true;
    try {
      diagLog("warn", "console.warn", formatConsoleArgs(args));
    } finally {
      inConsoleHook = false;
    }
  };
}

/**
 * Attaches low-noise lifecycle breadcrumbs and a 15s heartbeat reporter to the Hub.
 */
export function attachHubDiagnostics(hub: PrymaHub): () => void {
  detachHubDiagnostics();

  const buildHeartbeat = (): string => {
    const vis = typeof document !== "undefined" ? document.visibilityState : "unknown";
    const tabs = hub.doc.getTabs();
    const perfMem = (
      typeof performance !== "undefined"
        ? (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory
        : undefined
    );
    const heapMb = perfMem?.usedJSHeapSize
      ? (perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(1)
      : "n/a";

    if (!hub.doc.hasActiveDocument()) {
      return `vis=${vis} tabs=${tabs.length} doc=none tool=${currentTool} lastAction=${lastAction} heap_mb=${heapMb}`;
    }

    const state = hub.doc.getState();
    const stats = summarizeNodes(state.nodes);
    const frames = state.timeline?.totalFrames ?? 1;
    const saved = hub.doc.getActiveFilePath() !== null;
    const histLen = hub.history.snapshot().stack.length;
    const mb = (stats.rasterBytes / (1024 * 1024)).toFixed(2);
    return `vis=${vis} tabs=${tabs.length} doc=${state.width}x${state.height} saved=${saved} layers=${stats.layers} smart=${stats.smart} frames=${frames} raster_mb=${mb} hist=${histLen} tool=${currentTool} lastAction=${lastAction} heap_mb=${heapMb}`;
  };

  const sendHeartbeat = () => {
    if (!isTauriRuntime()) return;
    void invoke("record_heartbeat", { summary: buildHeartbeat() }).catch(() => {
      // Ignore transient IPC errors.
    });
  };

  let dirtyEventsSinceBeat = 0;
  hubUnsubscribers = [
    hub.events.on("document:created", ({ width, height }) => {
      lastAction = `doc:create:${width}x${height}`;
      diagLog("info", "doc", `created ${width}x${height}`);
    }),
    hub.events.on("document:dirty", () => {
      dirtyEventsSinceBeat += 1;
      lastAction = `doc:dirty(n=${dirtyEventsSinceBeat})`;
    }),
    hub.events.on("file:saved", ({ filePath }) => {
      lastAction = "file:saved";
      diagLog("info", "file", `saved name=${basename(filePath)}`);
    }),
    hub.events.on("tabs:changed", ({ tabs, activeTabId }) => {
      const active = activeTabId ? tabs.find((t) => t.id === activeTabId) : null;
      lastAction = active ? `tab:switch:${active.dirty ? "dirty" : "clean"}` : "tab:gallery";
      diagLog(
        "info",
        "tabs",
        `count=${tabs.length} active=${active ? `${basename(active.filePath)}(dirty=${active.dirty})` : "gallery"}`
      );
    }),
    hub.events.on("tool:changed", ({ toolId }) => {
      currentTool = toolId;
      lastAction = `tool:${toolId}`;
    }),
    hub.events.on("updates:changed", ({ checking, lastError, available }) => {
      if (checking) return;
      if (lastError) {
        diagLog("warn", "updater", `check failed: ${lastError}`);
      } else {
        diagLog("info", "updater", `check done available=${available.length}`);
      }
    }),
  ];

  // Log enabled modules once after startup.
  const enabledModules = hub.registry
    .getModulesInfo()
    .filter((m) => m.enabled)
    .map((m) => m.id);
  diagLog("info", "modules", `enabled(${enabledModules.length})=${enabledModules.join(",")}`);

  sendHeartbeat();
  heartbeatTimerId = window.setInterval(() => {
    dirtyEventsSinceBeat = 0;
    sendHeartbeat();
  }, HEARTBEAT_INTERVAL_MS);

  // Prompt the user once after startup if the previous session crashed.
  if (isTauriRuntime()) {
    crashPromptTimerId = window.setTimeout(() => {
      crashPromptTimerId = null;
      void promptPendingCrashReport();
    }, 600);
  }

  return detachHubDiagnostics;
}

async function promptPendingCrashReport(): Promise<void> {
  try {
    const reportPath = await invoke<string | null>("get_pending_crash_report");
    if (!reportPath) return;
    const reportName = basename(reportPath);
    const choice = await showConfirmDialog({
      title: "Previous Session Crashed",
      message: `Pryma closed unexpectedly last time. A crash report (${reportName}) is ready to send.`,
      buttons: [
        { id: "dismiss", label: "Dismiss" },
        { id: "show", label: "Show Report", variant: "primary" },
      ],
      cancelId: "dismiss",
      focusId: "show",
    });
    if (choice === "show") {
      await invoke("reveal_in_file_manager", { path: reportPath });
    }
    await invoke("dismiss_pending_crash_report");
  } catch {
    // Ignore errors so diagnostics never block the editor.
  }
}

export function detachHubDiagnostics(): void {
  if (crashPromptTimerId !== null) {
    window.clearTimeout(crashPromptTimerId);
    crashPromptTimerId = null;
  }
  if (heartbeatTimerId !== null) {
    window.clearInterval(heartbeatTimerId);
    heartbeatTimerId = null;
  }
  for (const unsub of hubUnsubscribers) {
    unsub();
  }
  hubUnsubscribers = [];
}
