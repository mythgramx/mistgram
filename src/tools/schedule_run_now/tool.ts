import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { loadScheduleManager } from "../schedule_shared.ts";

export const schema = z.object({
  schedule_id: z.string().min(1).describe("The ID of the schedule to execute now."),
});

export const scheduleRunNowTool = defineTool({
  name: "schedule_run_now",
  description:
    "Immediately start executing a scheduled task without waiting for its next scheduled time. Returns right away while the run continues in the background — do not wait for it to finish.",
  schema,
  async execute(args) {
    const id = args.schedule_id.trim();
    try {
      const manager = await loadScheduleManager();
      const run = await manager.runNow(id);
      return ok(
        [
          "status=started",
          `schedule_id=${run.scheduleId}`,
          `run_id=${run.id}`,
          `session_id=${run.sessionId ?? "pending"}`,
          `trigger=${run.trigger}`,
          "",
          "The run started in the background as a normal chat in the sidebar. Do not wait for it to finish and do not poll its status; open the chat to follow it.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not start the schedule: ${(err as Error).message}`);
    }
  },
});
