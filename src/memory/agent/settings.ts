import { repo } from "../../db/repo.ts";

export interface MemoryAgentSettings {
  /** Master switch for the background memory agent. */
  enabled: boolean;
  /** Minutes of chat inactivity (measured from the last user input) before a run starts. */
  intervalMinutes: number;
}

export const DEFAULT_MEMORY_AGENT_SETTINGS: MemoryAgentSettings = {
  enabled: true,
  intervalMinutes: 15,
};

const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 1440;

export function normalizeMemoryAgentInterval(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_MEMORY_AGENT_SETTINGS.intervalMinutes;
  return Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, Math.round(parsed)));
}

function parseBoolean(raw: string | null, fallback: boolean): boolean {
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

export async function loadMemoryAgentSettings(): Promise<MemoryAgentSettings> {
  const [enabledRaw, intervalRaw] = await Promise.all([
    repo.getSetting("memory_agent_enabled"),
    repo.getSetting("memory_agent_interval_minutes"),
  ]);
  return {
    enabled: parseBoolean(enabledRaw, DEFAULT_MEMORY_AGENT_SETTINGS.enabled),
    intervalMinutes: normalizeMemoryAgentInterval(
      intervalRaw === null || intervalRaw === "" ? DEFAULT_MEMORY_AGENT_SETTINGS.intervalMinutes : intervalRaw,
    ),
  };
}
