import type { AcpPreset } from "./types.ts";

/** Google's favicon service is the same source the provider and connector logos use. */
function logo(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
}

/**
 * Catalog of agents that speak the Agent Client Protocol over stdio, from
 * https://agentclientprotocol.com/overview/agents. One click stores the command and connects it.
 * The command is only a launcher: each agent owns its own authentication and billing.
 */
export const ACP_PRESETS: AcpPreset[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    description: "Anthropic's coding agent, through the official Claude Code ACP adapter.",
    command: "npx",
    args: ["-y", "@zed-industries/claude-code-acp"],
    website: "https://claude.ai",
    logoUrl: logo("claude.ai"),
    requirement: "Sign in with Claude Code or set ANTHROPIC_API_KEY for the agent process.",
  },
  {
    id: "codex",
    name: "Codex",
    description: "OpenAI Codex CLI, through the official ACP adapter.",
    command: "npx",
    args: ["-y", "@zed-industries/codex-acp"],
    website: "https://openai.com/codex",
    logoUrl: logo("openai.com"),
    requirement: "Sign in with ChatGPT or an OpenAI API key the first time Codex runs.",
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    description: "Google's Gemini CLI in ACP mode.",
    command: "npx",
    args: ["-y", "@google/gemini-cli", "--acp"],
    website: "https://gemini.google.com",
    logoUrl: logo("gemini.google.com"),
    requirement: "Sign in with Google on first run, or set GEMINI_API_KEY.",
  },
  {
    id: "opencode",
    name: "OpenCode",
    description: "The open-source terminal coding agent, started with its ACP subcommand.",
    command: "npx",
    args: ["-y", "opencode-ai", "acp"],
    website: "https://opencode.ai",
    logoUrl: logo("opencode.ai"),
    requirement: "Configure a model provider inside OpenCode first.",
  },
  {
    id: "copilot",
    name: "GitHub Copilot CLI",
    description: "GitHub Copilot's terminal agent, public preview ACP mode.",
    command: "copilot",
    args: ["--acp", "--stdio"],
    website: "https://github.com/features/copilot",
    logoUrl: logo("github.com"),
    requirement: "Install the GitHub Copilot CLI and sign in with it once.",
  },
  {
    id: "kiro",
    name: "Kiro CLI",
    description: "AWS Kiro's spec-driven coding agent.",
    command: "kiro-cli",
    args: ["acp"],
    website: "https://kiro.dev",
    logoUrl: logo("kiro.dev"),
    requirement: "Install the Kiro CLI and sign in to your Kiro account.",
  },
  {
    id: "kimi",
    name: "Kimi CLI",
    description: "Moonshot AI's Kimi coding agent.",
    command: "kimi",
    args: ["acp"],
    website: "https://kimi.com",
    logoUrl: logo("kimi.com"),
    requirement: "Install the Kimi CLI and sign in with your Moonshot account.",
  },
  {
    id: "augment",
    name: "Augment Code",
    description: "Augment's `auggie` CLI with ACP enabled.",
    command: "auggie",
    args: ["--acp"],
    website: "https://augmentcode.com",
    logoUrl: logo("augmentcode.com"),
    requirement: "Install the Augment CLI and authenticate it once.",
  },
  {
    id: "junie",
    name: "Junie",
    description: "JetBrains' coding agent, available as a standalone CLI.",
    command: "junie",
    args: ["--acp", "true"],
    website: "https://jetbrains.com/junie",
    logoUrl: logo("jetbrains.com"),
    requirement: "Install the Junie CLI and sign in with your JetBrains account.",
  },
  {
    id: "mistral-vibe",
    name: "Mistral Vibe",
    description: "Mistral's CLI coding agent, which ships an ACP entry point.",
    command: "vibe-acp",
    args: [],
    website: "https://mistral.ai",
    logoUrl: logo("mistral.ai"),
    requirement: "Install Mistral Vibe and set MISTRAL_API_KEY.",
  },
  {
    id: "poolside",
    name: "Poolside",
    description: "Poolside's `pool` CLI in ACP mode.",
    command: "pool",
    args: ["acp"],
    website: "https://poolside.ai",
    logoUrl: logo("poolside.ai"),
    requirement: "Install the Poolside CLI and sign in.",
  },
  {
    id: "openhands",
    name: "OpenHands",
    description: "OpenHands running as an ACP agent.",
    command: "openhands",
    args: ["acp"],
    website: "https://all-hands.dev",
    logoUrl: logo("all-hands.dev"),
    requirement: "Install the OpenHands CLI and configure a model.",
  },
  {
    id: "pi",
    name: "Pi",
    description: "The Pi coding agent through its ACP adapter.",
    command: "npx",
    args: ["-y", "pi-acp"],
    website: "https://pi.dev",
    logoUrl: logo("pi.dev"),
    requirement: "Install the `pi` agent and sign in to a provider.",
  },
  {
    id: "grok",
    name: "Grok Build",
    description: "xAI's terminal agent, speaking ACP over stdio.",
    command: "grok",
    args: ["agent", "stdio"],
    website: "https://x.ai",
    logoUrl: logo("x.ai"),
    requirement: "Install the Grok CLI and sign in with your xAI account.",
  },
  {
    id: "qoder",
    name: "Qoder",
    description: "Alibaba's Qoder CLI in ACP mode.",
    command: "qoder",
    args: ["--acp"],
    website: "https://qoder.com",
    logoUrl: logo("qoder.com"),
    requirement: "Install the Qoder CLI and sign in.",
  },
];

export function findPreset(id: string): AcpPreset | null {
  return ACP_PRESETS.find((preset) => preset.id === id) ?? null;
}
