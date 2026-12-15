import type { ToolSpec } from "../providers/types.ts";
import { fetchToolkitTools, inputParametersToSchema, runComposioTool } from "./client.ts";
import { readConnectorsStore } from "./store.ts";
import { mapLimit } from "../util/async.ts";
import type { ComposioTool } from "./types.ts";

interface RegisteredTool {
  tool: ComposioTool;
  spec: ToolSpec;
}

const registry = new Map<string, RegisteredTool>();
const toolkitTools = new Map<string, string[]>();
const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function registerToolkitTools(toolkitSlug: string, tools: ComposioTool[]): void {
  unregisterToolkitTools(toolkitSlug);
  const slugs: string[] = [];
  for (const tool of tools) {
    if (!TOOL_NAME_RE.test(tool.slug)) continue;
    const spec: ToolSpec = {
      type: "function",
      function: {
        name: tool.slug,
        description: `${tool.description || tool.name} (Composio connector: ${toolkitSlug})`,
        parameters: inputParametersToSchema(tool.inputParameters),
      },
    };
    registry.set(tool.slug, { tool, spec });
    slugs.push(tool.slug);
  }
  toolkitTools.set(toolkitSlug, slugs);
}

export function unregisterToolkitTools(toolkitSlug: string): void {
  for (const slug of toolkitTools.get(toolkitSlug) ?? []) registry.delete(slug);
  toolkitTools.delete(toolkitSlug);
}

export function clearComposioTools(): void {
  registry.clear();
  toolkitTools.clear();
}

/** Native tool specs for connected connectors. `allowedToolkits` limits them for sub-agents. */
export function composioToolSpecs(allowedToolkits?: Set<string> | null): ToolSpec[] {
  const out: ToolSpec[] = [];
  for (const entry of registry.values()) {
    if (allowedToolkits && !allowedToolkits.has(entry.tool.toolkitSlug)) continue;
    out.push(entry.spec);
  }
  return out;
}

export function isComposioTool(name: string): boolean {
  return registry.has(name);
}

/** Names of registered connector tools, optionally limited to a set of toolkit slugs. */
export function composioToolNames(allowedToolkits?: Set<string> | null): string[] {
  const names: string[] = [];
  for (const entry of registry.values()) {
    if (allowedToolkits && !allowedToolkits.has(entry.tool.toolkitSlug)) continue;
    names.push(entry.tool.slug);
  }
  return names;
}

export function registeredToolkitSlugs(): string[] {
  return [...toolkitTools.keys()];
}

export async function loadConnectorTools(toolkitSlug: string): Promise<number> {
  const store = await readConnectorsStore();
  if (!store.apiKey) return 0;
  const tools = await fetchToolkitTools(store.apiKey, toolkitSlug);
  registerToolkitTools(toolkitSlug, tools);
  return tools.length;
}

/**
 * Register native tools for every connected connector, and drop tools for connectors that are no
 * longer connected. Runs at boot and after a connect/disconnect so the agent always sees the
 * current set.
 */
export async function refreshConnectedToolkits(): Promise<void> {
  const store = await readConnectorsStore();
  if (!store.apiKey) {
    clearComposioTools();
    return;
  }
  const connected = Object.entries(store.connectors)
    .filter(([, config]) => config.connectedAccountId && config.status === "ACTIVE" && config.enabled)
    .map(([slug]) => slug);

  const missing = connected.filter((slug) => !toolkitTools.has(slug));
  await mapLimit(missing, 4, async (slug) => {
    try {
      await loadConnectorTools(slug);
    } catch {
      // A failed fetch must not block the other connectors or the server boot.
    }
  });
  const registered = Array.from(toolkitTools.keys());
  for (const slug of registered) {
    if (!connected.includes(slug)) unregisterToolkitTools(slug);
  }
}

export async function executeRegisteredComposioTool(
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const entry = registry.get(name);
  if (!entry) throw new Error(`Unknown connector tool: ${name}`);
  const store = await readConnectorsStore();
  const config = store.connectors[entry.tool.toolkitSlug];
  if (!config?.connectedAccountId || config.status !== "ACTIVE" || config.enabled === false) {
    throw new Error(`The ${entry.tool.toolkitSlug} connector is not connected.`);
  }
  return runComposioTool(
    store.apiKey,
    name,
    args,
    store.userId,
    config.connectedAccountId,
  );
}
