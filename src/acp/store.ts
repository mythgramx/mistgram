import { datadir } from "../datadir/index.ts";
import { repo } from "../db/repo.ts";
import { listCustomAgents } from "../customagents/store.ts";
import { getModels, resolveProvider } from "../providers/service.ts";
import { acpConfigPath, readAcpConfig, writeAcpConfig, type AcpConfig } from "./config.ts";

/** The one command an editor needs. */
export const ACP_COMMAND = "npx --yes mistgram";
export const ACP_DEFAULT_AGENT = "default";

export function editorConfig(): { agent_servers: Record<string, { command: string; args: string[] }> } {
  return { agent_servers: { mistgram: { command: "npx", args: ["--yes", "mistgram"] } } };
}

export function editorConfigJson(): string {
  return [
    "{",
    '  "agent_servers": {',
    '    "mistgram": {',
    '      "command": "npx",',
    '      "args": ["--yes", "mistgram"]',
    "    }",
    "  }",
    "}",
    "",
  ].join("\n");
}

/** Rewrite `~/.mistgram/acp.json` so `npx --yes mistgram` finds this app's data from any folder. */
export async function syncAcpConfig(): Promise<AcpConfig> {
  const agent = await repo.getSetting("acp_agent");
  return writeAcpConfig({
    root: datadir.root,
    dataDir: datadir.path,
    workspace: (await repo.getSetting("default_workspace")) ?? datadir.defaultWorkspace,
    agent: agent && agent !== ACP_DEFAULT_AGENT ? agent : null,
    providerId: await repo.getSetting("default_provider"),
    modelId: await repo.getSetting("default_model"),
  });
}

export interface AcpAgentChoice {
  name: string;
  description: string;
  custom: boolean;
}

export interface AcpOverview {
  command: string;
  editorConfigJson: string;
  configFile: string;
  config: AcpConfig | null;
  root: string;
  dataDir: string;
  workspace: string;
  agents: AcpAgentChoice[];
  selectedAgent: string;
  provider: { id: string; name: string; hasKey: boolean } | null;
  model: { id: string; name: string; contextWindow: number | null } | null;
  ready: boolean;
  issue: string | null;
}

export async function acpOverview(): Promise<AcpOverview> {
  const stored = await repo.getSetting("acp_agent");
  const selectedAgent = stored && stored !== "" ? stored : ACP_DEFAULT_AGENT;
  const custom = await listCustomAgents().catch(() => []);
  const providerId = await repo.getSetting("default_provider");
  const modelId = await repo.getSetting("default_model");

  let provider: AcpOverview["provider"] = null;
  let model: AcpOverview["model"] = null;
  let issue: string | null = null;
  if (!providerId || !modelId) {
    issue = "No model selected. Pick a provider and model under Models.";
  } else {
    try {
      const config = await resolveProvider(providerId);
      provider = { id: config.id, name: config.name, hasKey: Boolean(config.apiKey) };
      const models = await getModels(providerId).catch(() => []);
      const found = models.find((entry) => entry.id === modelId);
      if (found) {
        model = { id: found.id, name: found.name ?? found.id, contextWindow: found.contextWindow ?? null };
        const missing = [
          found.contextWindow == null ? "context limit" : null,
          found.maxOutput == null ? "output limit" : null,
          found.vision == null ? "vision support" : null,
        ].filter(Boolean);
        if (missing.length) issue = `Model “${modelId}” is missing ${missing.join(", ")}. Fill it in under Models.`;
      } else {
        issue = `Model “${modelId}” is not available for “${config.name}”. Re-select it under Models.`;
      }
    } catch (err) {
      issue = (err as Error).message;
    }
  }

  const known = new Set(custom.map((agent) => agent.name));
  const agentValue = known.has(selectedAgent) || selectedAgent === ACP_DEFAULT_AGENT ? selectedAgent : ACP_DEFAULT_AGENT;

  return {
    command: ACP_COMMAND,
    editorConfigJson: editorConfigJson(),
    configFile: acpConfigPath(),
    config: readAcpConfig(),
    root: datadir.root,
    dataDir: datadir.path,
    workspace: (await repo.getSetting("default_workspace")) ?? datadir.defaultWorkspace,
    agents: [
      { name: ACP_DEFAULT_AGENT, description: "The standard Mistgram agent with every tool.", custom: false },
      ...custom.map((agent) => ({ name: agent.name, description: agent.description, custom: true })),
    ],
    selectedAgent: agentValue,
    provider,
    model,
    ready: !issue,
    issue,
  };
}

export async function setAcpAgent(agent: string): Promise<AcpOverview> {
  const value = agent.trim() || ACP_DEFAULT_AGENT;
  if (value !== ACP_DEFAULT_AGENT) {
    const custom = await listCustomAgents();
    if (!custom.some((entry) => entry.name === value)) throw new Error(`Unknown agent: ${value}`);
  }
  await repo.setSetting("acp_agent", value);
  await syncAcpConfig();
  return acpOverview();
}
