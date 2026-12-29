import { invoke } from "@tauri-apps/api/core";
import {
  detectRasterMediaFormat,
  isTauriRuntime,
  type SmartObjectFormat,
} from "../../core";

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
