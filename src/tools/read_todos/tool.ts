import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { readTodoList } from "../../todos/index.ts";

export const schema = z.object({});

export const readTodosTool = defineTool({
  name: "read_todos",
  description: "Read the current todo list, including each todo's ID, content, status, and priority.",
  schema,
  readOnly: true,
  async execute(_args, ctx) {
    if (!ctx.sessionId) return fail("The todo list is only available inside a chat session.");
    try {
      const list = await readTodoList(ctx.sessionId);
      if (!list.todos.length) {
        return ok(
          "The todo list is empty. Create one with todo_write, passing the complete list of todos.",
        );
      }
      const done = list.todos.filter((todo) => todo.status === "completed").length;
      const rows = list.todos.map(
        (todo, index) =>
          `${index + 1}. [${todo.status}] ${todo.content} (priority: ${todo.priority}, id: ${todo.id})`,
      );
      return ok(`Todo list (${done}/${list.todos.length} completed):\n\n${rows.join("\n")}`);
    } catch (err) {
      return fail(`Could not read the todo list: ${(err as Error).message}`);
    }
  },
});
