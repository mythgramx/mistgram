import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export async function ensureDir(path: string) {
  await mkdir(path, { recursive: true });
}

export function safeJoin(root: string, relative: string): string {
  const clean = relative.replace(/\\/g, "/").split("/").filter((p) => p && p !== "." && p !== "..");
  return [root, ...clean].join("/");
}
