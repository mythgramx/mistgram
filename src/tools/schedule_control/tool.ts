import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { formatWhen, loadScheduleManager } from "../schedule_shared.ts";

export const schema = z.object({
  schedule_id: z.string().min(1).describe("The unique ID of the schedule to control."),
  action: z
    .enum(["on", "off"])
    .describe("The action to perform: 'on' resumes the schedule, while 'off' pauses it."),
});

export const scheduleControlTool = defineTool({
  name: "schedule_control",
  description:
    "Control a schedule by turning it on or off. Use action 'on' to resume a paused schedule or 'off' to pause an active schedule without deleting it.",
  schema,
  async execute(args) {
    const id = args.schedule_id.trim();
    const enabled = args.action === "on";

    try {
      const manager = await loadScheduleManager();
      const schedule = await manager.setEnabled(id, enabled);
      return ok(
        [
          `status=${enabled ? "resumed" : "paused"}`,
          `schedule_id=${schedule.id}`,
          `name=${schedule.name}`,
          `enabled=${schedule.enabled}`,
          `when=${schedule.summary}`,
          `next_run=${formatWhen(schedule.nextRunAt, schedule.trigger.timezone)}`,
          "",
          enabled
            ? "The schedule is active again and will fire at its next occurrence."
            : "The schedule is paused: it keeps its settings and history but no longer fires. Use schedule_control with action \"on\" to resume it.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not ${enabled ? "resume" : "pause"} the schedule: ${(err as Error).message}`);
    }
  },
});
