/** Shared daemon contracts: supervisor options and the on-disk status record. */

export type DaemonState =
  | "starting"
  | "running"
  | "restarting"
  | "unhealthy"
  | "degraded"
  | "stopping"
  | "stopped";

export interface HealthSnapshot {
  ok: boolean;
  checkedAt: number;
  latencyMs: number;
  failures: number;
  lastError: string | null;
}

export interface DaemonStatus {
  /** Supervisor pid. */
  pid: number;
  root: string;
  port: number;
  url: string;
  state: DaemonState;
  startedAt: number;
  updatedAt: number;
  childPid: number | null;
  childStartedAt: number | null;
  restarts: number;
  lastExit: { code: number | null; signal: string | null; at: number } | null;
  nextRestartAt: number | null;
  health: HealthSnapshot;
  inhibitSleep: boolean;
  logs: { server: string; supervisor: string; boot: string };
  node: string;
  platform: NodeJS.Platform;
}

export interface SupervisorOptions {
  root: string;
  port: number;
  /** Executable for the server process; defaults to the current Node binary. */
  command?: string;
  /** Arguments for the server process; defaults to `<tsx> <root>/src/server/index.ts`. */
  args?: string[];
  env?: Record<string, string>;
  healthPath?: string;
  healthIntervalMs?: number;
  healthTimeoutMs?: number;
  maxHealthFailures?: number;
  restartBaseMs?: number;
  restartMaxMs?: number;
  /** Restarts inside this window count towards the crash-loop breaker. */
  restartWindowMs?: number;
  maxRestartsPerWindow?: number;
  stopGraceMs?: number;
  tickMs?: number;
  logMaxBytes?: number;
  logKeep?: number;
  inhibitSleep?: boolean;
  reclaimPort?: boolean;
  /** A clock jump larger than this means the machine slept; health is re-checked immediately. */
  resumeThresholdMs?: number;
  onLog?: (line: string) => void;
}
