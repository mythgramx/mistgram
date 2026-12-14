export interface CustomAgentRecord {
  name: string;
  description: string;
  /** Tool names this custom agent may use. Custom agents are full main agents, so nothing is blocked. */
  tools: string[];
  /** Absolute path to the custom agent's system-prompt.md. */
  systemPromptPath: string;
  createdAt: number;
  updatedAt: number;
}

export interface CustomAgentView extends CustomAgentRecord {
  directory: string;
  systemPromptFile: string;
}
