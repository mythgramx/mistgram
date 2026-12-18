import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { formatWhen, loadScheduleManager, recentRunLines, statusWord } from "../schedule_shared.ts";

export const schema = z.object({
  schedule_id: z.string().min(1).describe("The ID of the schedule to inspect."),
});

export const scheduleGetTool = defineTool({
  name: "schedule_get",
  description: "Get the complete details of a specific scheduled task.",
  schema,
  readOnly: true,
  async execute(args) {
    const id = args.schedule_id.trim();
    try {
      const manager = await loadScheduleManager();
      const result = await manager.get(id);
      if (!result) {
        return fail(`No schedule found with id “${id}”. Use schedule_list to see the available ids.`);
      }

      const { schedule, runs } = result;
      const timezone = schedule.trigger.timezone;
      const lines = [
        `schedule_id=${schedule.id}`,
        `name=${schedule.name}`,
        `status=${statusWord(schedule.enabled)}`,
        `method=${schedule.method}`,
        `when=${schedule.summary}`,
        `timezone=${timezone}`,
        `next_run=${formatWhen(schedule.nextRunAt, timezone)}`,
        `last_run=${schedule.lastRunAt ? formatWhen(schedule.lastRunAt, timezone) : "never"}`,
        `last_status=${schedule.lastStatus ?? "never run"}`,
        `runs=${schedule.runCount}`,
        `agent=${schedule.agent ?? "default"}`,
        `workspace=${schedule.workspace}`,
        `max_runtime_minutes=${schedule.maxRuntimeMinutes}`,
      ];
      if (schedule.lastError) lines.push(`last_error=${schedule.lastError}`);
      if (schedule.activeRun) {
        lines.push(`active_run=${schedule.activeRun.id} (session ${schedule.activeRun.sessionId ?? "—"})`);
      }

      lines.push("", "prompt:", schedule.prompt, "");
      const recent = recentRunLines(runs, timezone);
      lines.push(recent.length ? "recent runs:" : "recent runs: none yet", ...recent);
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`Could not read the schedule: ${(err as Error).message}`);
    }
  },
});
