import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { normalizeTodos, saveTodoList, TODO_PRIORITIES, TODO_STATUSES } from "../../todos/index.ts";

export const schema = z.object({
  todos: z
    .array(
      z.object({
        id: z.string().min(1).describe("Unique string identifier for the todo."),
        content: z.string().min(1).describe("Clear description of the task. Keep it concise and actionable."),
        status: z.enum(TODO_STATUSES).describe("Current state of the todo."),
        priority: z.enum(TODO_PRIORITIES).describe("Importance of the todo."),
      }),
    )
    .max(200)
    .describe("The complete, updated todo list. Items not included are removed."),
});

export const todoWriteTool = defineTool({
  name: "todo_write",
  description:
    "Create and manage a structured task list. The todos array is the complete updated list: include every todo to keep, update, or add; any omitted todo is removed.",
  schema,
  async execute(args, ctx) {
    if (!ctx.sessionId) return fail("The todo list is only available inside a chat session.");
    let todos;
    try {
      todos = normalizeTodos(args.todos);
    } catch (err) {
      return fail(`Invalid todo list: ${(err as Error).message}`);
    }

    try {
      await saveTodoList(ctx.sessionId, todos);
    } catch (err) {
      return fail(`Could not save the todo list: ${(err as Error).message}`);
    }

    if (!todos.length) return ok("Todo list cleared: 0 items remain.");

    const done = todos.filter((todo) => todo.status === "completed").length;
    const rows = todos.map(
      (todo, index) => `${index + 1}. [${todo.status}] ${todo.content} (priority: ${todo.priority}, id: ${todo.id})`,
    );
    return ok(
      `Updated the todo list: ${done}/${todos.length} completed.\n\n${rows.join("\n")}\n\nThe list is the complete current state.`,
    );
  },
});
