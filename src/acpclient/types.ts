export type AcpAgentStatus = "connected" | "disconnected" | "error";

export interface AcpAgentRecord {
  id: string;
  name: string;
  /** Executable only. Arguments live in `args`. */
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  presetId: string | null;
  status: AcpAgentStatus;
  statusMessage: string | null;
  agentVersion: string | null;
  protocolVersion: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AcpAgentView extends AcpAgentRecord {
  /** A live ACP process is attached to this server right now. */
  connected: boolean;
  /** Runs that have not finished yet. */
  runningRuns: number;
}

/** One entry of the built-in catalog shown on Settings → ACP Agents. */
export interface AcpPreset {
  id: string;
  name: string;
  description: string;
  command: string;
  args: string[];
  website: string;
  logoUrl: string;
  /** What the user has to install or sign in to before the command works. */
  requirement: string;
}

export interface AcpCallInput {
  acpAgentId: string;
  prompt: string;
}

export interface AcpCallResult {
  runId: string;
  agentId: string;
  agent: string;
  status: "done" | "error" | "started";
  output: string;
  outputPath?: string | null;
}

export interface AcpRunSummary {
  id: string;
  agentId: string;
  agent: string;
  sessionId: string | null;
  task: string;
  status: string;
  background: boolean;
  outputPath: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AcpConnectInput {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string | null;
  website?: string | null;
  logoUrl?: string | null;
  description?: string | null;
  presetId?: string | null;
}
