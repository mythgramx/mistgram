import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { loadScheduleManager, scheduleLine } from "../schedule_shared.ts";

export const schema = z.object({
  status: z
    .enum(["active", "paused", "all"])
    .optional()
    .describe(
      "Filter schedules by status. Use active for enabled schedules, paused for paused schedules, or all for both.",
    ),
});

export const scheduleListTool = defineTool({
  name: "schedule_list",
  description: "List scheduled tasks filtered by their current status.",
  schema,
  readOnly: true,
  async execute(args) {
    try {
      const manager = await loadScheduleManager();
      const all = await manager.list();
      const active = all.filter((schedule) => schedule.enabled);
      const paused = all.filter((schedule) => !schedule.enabled);
      const filter = args.status ?? "all";
      const shown = filter === "active" ? active : filter === "paused" ? paused : all;

      if (!shown.length) {
        const label = filter === "active" ? "active " : filter === "paused" ? "paused " : "";
        return ok(`No ${label}schedules yet. Create one with schedule_create, or open the Automations page.`);
      }

      const header =
        filter === "active"
          ? `Active schedules (${shown.length}):`
          : filter === "paused"
            ? `Paused schedules (${shown.length}):`
            : `Schedules (${active.length} active, ${paused.length} paused):`;

      return ok(
        [
          header,
          "",
          ...shown.map(scheduleLine),
          "",
          "Use schedule_get with a schedule_id for the full details and run history.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not list schedules: ${(err as Error).message}`);
    }
  },
});
