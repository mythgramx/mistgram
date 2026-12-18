import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import {
  endBound,
  formatWhen,
  loadScheduleManager,
  normalizeClock,
  normalizeDate,
  startBound,
  TRIGGER_KIND,
  WEEKDAY_INDEX,
} from "../schedule_shared.ts";

export const CADENCES = ["one_time", "every_x", "daily", "weekly", "monthly", "custom_cron"] as const;
export const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export const INTERVAL_UNITS = ["minutes", "hours", "days"] as const;

export const schema = z.object({
  schedule_name: z.string().min(1).describe("A short human-readable name for the schedule."),
  task_prompt: z.string().min(1).describe("The task instructions that the agent will execute on each run."),
  cadence: z.enum(CADENCES).describe("How often the task should run."),
  date: z.string().optional().describe("Execution date for one_time schedules. Use YYYY-MM-DD."),
  time: z.string().optional().describe("Execution time in HH:MM format."),
  interval: z.number().int().optional().describe("The interval amount for every_x schedules."),
  interval_unit: z.enum(INTERVAL_UNITS).optional().describe("The time unit for the every_x interval."),
  weekdays: z
    .array(z.enum(WEEKDAYS))
    .optional()
    .describe("Weekdays on which a weekly schedule should run."),
  day_of_month: z.number().int().min(1).max(31).optional().describe("Day of the month for monthly schedules."),
  cron_expression: z.string().optional().describe("A valid 5-field cron expression for custom_cron schedules."),
  timezone: z.string().min(1).describe("IANA timezone used to interpret the schedule, such as Asia/Calcutta."),
  start_date: z
    .string()
    .optional()
    .describe("Optional date from which a recurring schedule becomes active. Use YYYY-MM-DD."),
  end_date: z
    .string()
    .optional()
    .describe("Optional date after which a recurring schedule stops. Use YYYY-MM-DD."),
});

type Args = z.infer<typeof schema>;

function buildTrigger(args: Args): { trigger?: Record<string, unknown>; error?: string } {
  const timezone = args.timezone.trim();
  if (!timezone) {
    return { error: "timezone is required. Use an IANA name such as Asia/Calcutta or UTC." };
  }

  const time = args.time === undefined ? null : normalizeClock(args.time);
  if (args.time !== undefined && !time) {
    return { error: `“${args.time}” is not a valid time. Use HH:MM in 24-hour form, for example 09:30.` };
  }
  const startAt = args.start_date === undefined ? null : normalizeDate(args.start_date);
  if (args.start_date !== undefined && !startAt) {
    return { error: `start_date “${args.start_date}” is not a valid date. Use YYYY-MM-DD.` };
  }
  const endAt = args.end_date === undefined ? null : normalizeDate(args.end_date);
  if (args.end_date !== undefined && !endAt) {
    return { error: `end_date “${args.end_date}” is not a valid date. Use YYYY-MM-DD.` };
  }

  const trigger: Record<string, unknown> = {
    kind: TRIGGER_KIND[args.cadence],
    timezone,
    startAt: startBound(startAt),
    endAt: endBound(endAt),
  };

  switch (args.cadence) {
    case "one_time": {
      if (!args.date) {
        return { error: "one_time schedules need `date` (YYYY-MM-DD) and `time` (HH:MM)." };
      }
      const date = normalizeDate(args.date);
      if (!date) return { error: `date “${args.date}” is not a valid date. Use YYYY-MM-DD.` };
      if (!time) return { error: "one_time schedules need `time` (HH:MM)." };
      trigger.at = `${date}T${time}`;
      break;
    }
    case "every_x": {
      if (args.interval === undefined || args.interval_unit === undefined) {
        return { error: "every_x schedules need `interval` and `interval_unit` (minutes, hours or days)." };
      }
      trigger.every = args.interval;
      trigger.unit = args.interval_unit;
      break;
    }
    case "daily": {
      if (!time) return { error: "daily schedules need `time` (HH:MM)." };
      trigger.time = time;
      break;
    }
    case "weekly": {
      if (!args.weekdays?.length) {
        return { error: "weekly schedules need at least one entry in `weekdays`." };
      }
      if (!time) return { error: "weekly schedules need `time` (HH:MM)." };
      trigger.time = time;
      trigger.weekdays = args.weekdays.map((day) => WEEKDAY_INDEX[day]);
      break;
    }
    case "monthly": {
      if (args.day_of_month === undefined) {
        return { error: "monthly schedules need `day_of_month` (1–31)." };
      }
      if (!time) return { error: "monthly schedules need `time` (HH:MM)." };
      trigger.time = time;
      trigger.dayOfMonth = args.day_of_month;
      break;
    }
    case "custom_cron": {
      const expression = args.cron_expression?.trim();
      if (!expression) return { error: "custom_cron schedules need `cron_expression` (5 fields)." };
      trigger.expression = expression;
      break;
    }
  }
  return { trigger };
}

export const scheduleCreateTool = defineTool({
  name: "schedule_create",
  description:
    "Create a background schedule that runs an agent task at the specified time or recurrence. Choose a cadence and provide only the fields required for that cadence.",
  schema,
  async execute(args, ctx) {
    const { trigger, error } = buildTrigger(args);
    if (!trigger) return fail(error ?? "The schedule is missing required fields.");

    try {
      const manager = await loadScheduleManager();
      const schedule = await manager.create(
        {
          name: args.schedule_name,
          description: "",
          prompt: args.task_prompt,
          method: "normal",
          enabled: true,
          agent: null,
          workspace: ctx.workspace,
          trigger,
          maxRuntimeMinutes: 60,
        },
        ctx.workspace,
      );

      return ok(
        [
          "status=created",
          `schedule_id=${schedule.id}`,
          `name=${schedule.name}`,
          `when=${schedule.summary}`,
          `next_run=${formatWhen(schedule.nextRunAt, schedule.trigger.timezone)}`,
          `timezone=${schedule.trigger.timezone}`,
          `workspace=${schedule.workspace}`,
          "",
          `The schedule is active. Each run starts a normal chat titled “${schedule.name}” in the sidebar and executes the task prompt with the default agent in this workspace while Mistgram is running. It runs in the background, so do not wait for it.`,
          "Use schedule_run_now to start a run immediately, schedule_control to pause it, and schedule_get for details.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not create the schedule: ${(err as Error).message}`);
    }
  },
});
