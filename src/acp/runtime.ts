import { datadir } from "../datadir/index.ts";
import { repo } from "../db/repo.ts";
import { defaultCustomAgentTools, getCustomAgent, readCustomAgentPrompt } from "../customagents/store.ts";
import { getModels, resolveProvider } from "../providers/service.ts";
import { acpAllowedTools } from "./tools.ts";
import type { AcpRuntime } from "./app.ts";
import { readAcpConfig } from "./config.ts";

/**
 * Builds the ACP runtime from the same settings the app writes: active provider/model, keys,
 * reasoning effort and the selected custom agent.
 */
export async function loadAcpRuntime(): Promise<AcpRuntime> {
  const fileConfig = readAcpConfig();
  const settingAgent = await repo.getSetting("acp_agent");
  const agentName = fileConfig?.agent ?? (settingAgent && settingAgent !== "default" ? settingAgent : null);
  const providerId = fileConfig?.providerId ?? (await repo.getSetting("default_provider"));
  const modelId = fileConfig?.modelId ?? (await repo.getSetting("default_model"));

  if (!providerId || !modelId) {
    throw new Error(
      "No model configured. Open Mistgram → Settings → Models, choose a provider and model, then retry.",
    );
  }

  const provider = await resolveProvider(providerId);
  const models = await getModels(providerId).catch(() => []);
  const model = models.find((entry) => entry.id === modelId);
  if (!model) {
    throw new Error(`Model “${modelId}” is not available for provider “${providerId}”. Re-select it in Settings → Models.`);
  }
  const missing = [
    model.contextWindow == null ? "context limit" : null,
    model.maxOutput == null ? "output limit" : null,
    model.vision == null ? "vision support" : null,
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(`Model “${modelId}” is missing ${missing.join(", ")}. Fill it in under Settings → Models.`);
  }

  let systemPrompt: string | null = null;
  let selectedTools = defaultCustomAgentTools();
  if (agentName) {
    try {
      const custom = await getCustomAgent(agentName);
      systemPrompt = await readCustomAgentPrompt(custom.name);
      selectedTools = custom.tools;
    } catch {
      systemPrompt = null;
    }
  }

  const reasoningSetting = (await repo.getSetting("reasoning_effort")) ?? "default";
  const reasoningAllowed = provider.isCustom ? Boolean(provider.reasoningEnabled) : true;
  const providerEffort = provider.reasoningEffort?.trim();
  const reasoningEffort = reasoningAllowed
    ? providerEffort && providerEffort !== "default"
      ? providerEffort
      : reasoningSetting
    : null;
  const temperatureRaw = await repo.getSetting("temperature");
  const temperature = temperatureRaw !== null && temperatureRaw !== "" ? Number(temperatureRaw) : null;
  const workspace = (await repo.getSetting("default_workspace")) ?? fileConfig?.workspace ?? datadir.defaultWorkspace;

  return {
    provider,
    model,
    systemPrompt,
    allowedTools: acpAllowedTools(selectedTools),
    reasoningEffort,
    temperature: Number.isFinite(temperature as number) ? temperature : null,
    maxTokens: model.maxOutput ?? null,
    agentName: systemPrompt ? agentName : null,
    defaultCwd: workspace,
  };
}
