import { readFile } from "node:fs/promises";
import { repo } from "../db/repo.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("generativeui");

export interface GenerativeUiSettings {
  enabled: boolean;
}

/** Heading the section is appended under, so a system prompt stays readable in a log. */
export const GENERATIVE_UI_HEADING = "## Generative UI (OpenUI Lang)";

let promptFile: string | null = null;

async function readBoolean(key: string, fallback: boolean): Promise<boolean> {
  const raw = await repo.getSetting(key);
  if (raw === null || raw === "") return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "boolean") return parsed;
  } catch {
    // Fall through to the raw string comparison.
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

export async function loadGenerativeUiSettings(): Promise<GenerativeUiSettings> {
  return { enabled: await readBoolean("generative_ui", true) };
}

/**
 * The generated OpenUI Lang prompt (`npm run gen:ui-prompt`). Read once per process: it is
 * ~9k tokens and never changes while the server runs.
 */
async function loadPromptFile(): Promise<string> {
  if (promptFile !== null) return promptFile;
  try {
    const url = new URL("../agents/prompt/generative-ui.md", import.meta.url);
    promptFile = (await readFile(url, "utf8")).trim();
  } catch (err) {
    log.warn(`generative UI prompt is missing (${(err as Error).message}); generative UI stays off`);
    promptFile = "";
  }
  return promptFile;
}

/**
 * The block appended to the main agent's system prompt. Null when the feature is off or the
 * generated prompt is missing, so the request is unchanged in that case.
 */
export async function generativeUiSection(): Promise<string | null> {
  const { enabled } = await loadGenerativeUiSettings();
  if (!enabled) return null;
  const prompt = await loadPromptFile();
  if (!prompt) return null;
  return `${GENERATIVE_UI_HEADING}\n\n${prompt}`;
}

/** Test seam: drops the cached prompt so a rewritten file is picked up. */
export function resetGenerativeUiPromptCache(): void {
  promptFile = null;
}
