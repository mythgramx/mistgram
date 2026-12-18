import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { loadScheduleManager } from "../schedule_shared.ts";

export const schema = z.object({
  schedule_id: z.string().min(1).describe("The ID of the schedule to delete."),
});

export const scheduleDeleteTool = defineTool({
  name: "schedule_delete",
  description: "Permanently delete a scheduled task and prevent future executions.",
  schema,
  async execute(args) {
    const id = args.schedule_id.trim();
    try {
      const manager = await loadScheduleManager();
      const existing = await manager.get(id);
      if (!existing) {
        return fail(`No schedule found with id “${id}”. Use schedule_list to see the available ids.`);
      }
      const removed = await manager.remove(id);
      if (!removed) return fail(`No schedule found with id “${id}”.`);

      return ok(
        [
          "status=deleted",
          `schedule_id=${existing.schedule.id}`,
          `name=${existing.schedule.name}`,
          "",
          "The schedule no longer fires. Chats it already started are kept.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not delete the schedule: ${(err as Error).message}`);
    }
  },
});
