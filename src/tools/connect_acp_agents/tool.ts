import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  acp_agent_name: z
    .string()
    .min(1)
    .describe("A human-readable name for the ACP-compatible agent."),
  acp_agent_command: z
    .string()
    .min(1)
    .describe("The executable command used to launch the ACP agent. Do not include command-line arguments here."),
  acp_agent_args: z
    .array(z.string())
    .describe(
      "Command-line arguments passed to the executable command. Include only arguments, not the executable command itself.",
    ),
});

export const connectAcpAgentsTool = defineTool({
  name: "connect_acp_agents",
  description:
    "Connect a new ACP-compatible agent to the system by providing its name, executable command, and command-line arguments. The args field must contain only arguments and must not include the command itself.",
  schema,
  async execute(args) {
    const name = args.acp_agent_name.trim();
    const command = args.acp_agent_command.trim();
    const list = args.acp_agent_args ?? [];

    if (!name) return fail("acp_agent_name is required.");
    if (!command) return fail("acp_agent_command is required, for example `npx` or `opencode`.");
    if (/\s/.test(command)) {
      return fail(
        `acp_agent_command must be the executable only, but received “${command}”. ` +
          `Put the executable in acp_agent_command and every flag in acp_agent_args, ` +
          `for example acp_agent_command="npx" and acp_agent_args=["-y","@zed-industries/claude-code-acp"].`,
      );
    }

    const { acpAgentManager } = await import("../../acpclient/manager.ts");
    const { saveAcpAgent } = await import("../../acpclient/store.ts");
    try {
      const record = await saveAcpAgent({ name, command, args: list });
      const connection = await acpAgentManager.connect(record.id);
      return ok(
        [
          `status=connected`,
          `acp_agent_id=${record.id}`,
          `name=${record.name}`,
          `command=${[record.command, ...record.args].join(" ")}`,
          `agent=${connection.agentName}${connection.agentVersion ? ` ${connection.agentVersion}` : ""}`,
          `protocol=v${connection.protocolVersion ?? 1}`,
          "",
          `Call it with call_connected_acp_agents using acp_agent_id=${record.id}.`,
        ].join("\n"),
      );
    } catch (err) {
      return fail(
        `Could not connect “${name}”: ${(err as Error).message}\n` +
          "Check that the executable is installed, that the arguments are correct, and that the agent is signed in.",
      );
    }
  },
});
