import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { scheduleStore } from "../../schedules/store.ts";
import { describeSchedule } from "../../schedules/types.ts";
import { publish } from "../../session/bus.ts";
import { formatWhen, SCHEDULE_PROMPT_MAX, statusWord } from "../schedule_shared.ts";

export const schema = z.object({
  schedule_id: z.string().min(1).describe("The unique ID of the schedule to update."),
  prompt: z
    .string()
    .min(1)
    .describe("The new task prompt that the agent should execute when the schedule runs."),
});

export const scheduleUpdateTool = defineTool({
  name: "schedule_update",
  description:
    "Update the task prompt of an existing schedule. The schedule timing, cadence, timezone, and other settings cannot be changed, only user can update them.",
  schema,
  async execute(args) {
    const id = args.schedule_id.trim();
    const prompt = args.prompt.trim();
    if (!prompt) return fail("prompt is required.");
    if (prompt.length > SCHEDULE_PROMPT_MAX) {
      return fail(`prompt must be ${SCHEDULE_PROMPT_MAX.toLocaleString("en-US")} characters or fewer.`);
    }

    try {
      const existing = await scheduleStore.get(id);
      if (!existing) {
        return fail(`No schedule found with id “${id}”. Use schedule_list to see the available ids.`);
      }

      // Write the prompt directly: re-normalizing the trigger would shift an interval schedule's
      // phase and reject a one-time schedule whose wall clock has already passed.
      await scheduleStore.update(id, { prompt });
      publish({ type: "schedule", id });

      return ok(
        [
          "status=updated",
          `schedule_id=${existing.id}`,
          `name=${existing.name}`,
          `schedule_status=${statusWord(existing.enabled)}`,
          `when=${describeSchedule(existing)}`,
          `next_run=${formatWhen(existing.nextRunAt, existing.trigger.timezone)}`,
          "",
          "prompt:",
          prompt,
          "",
          "Only the task prompt changed; the timing, cadence, timezone and other settings are untouched.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not update the schedule: ${(err as Error).message}`);
    }
  },
});
