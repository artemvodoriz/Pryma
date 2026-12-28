import { invoke } from "@tauri-apps/api/core";
import {
  decodeWebpPacket,
  detectRasterMediaFormat,
  extractFileNameBase,
  getPathDirName,
  isTauriRuntime,
  loadExternalRasterMedia,
  readBinaryFile,
  type SmartObjectFormat,
} from "../../core";

export {
  decodeWebpPacket,
  extractFileNameBase,
  isTauriRuntime,
  loadExternalRasterMedia,
  readBinaryFile,
};

export function getDirName(path: string): string {
  return getPathDirName(path);
}

export function detectSmartObjectFormat(filePath: string): SmartObjectFormat | null {
  if (filePath.toLowerCase().endsWith(".pryma")) return "pryma";
  return detectRasterMediaFormat(filePath);
}

export async function statFile(
  path: string
): Promise<{ modifiedMs: number; size: number } | null> {
  if (!isTauriRuntime()) return null;
  const res = await invoke<{ modified_ms: number; size: number } | null>(
    "stat_file",
    { path }
  );
  if (!res) return null;
  return { modifiedMs: res.modified_ms, size: res.size };
}
