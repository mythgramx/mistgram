import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-todos-"));
process.env.MISTGRAM_ROOT = root;

const { todoWriteTool } = await import("./tool.ts");
const { readTodosTool } = await import("../read_todos/tool.ts");
const { readTodoList } = await import("../../todos/index.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "todosession",
  signal: new AbortController().signal,
  model: {},
});

const todo = (
  id: string,
  content: string,
  status: "pending" | "in_progress" | "completed" = "pending",
  priority: "low" | "medium" | "high" = "medium",
) => ({ id, content, status, priority });

test("todo_write stores the complete list and read_todos returns it", async () => {
  const write: any = await todoWriteTool.execute(
    {
      todos: [
        todo("setup", "Read the codebase", "completed", "high"),
        todo("tools", "Implement the new tools", "in_progress", "high"),
        todo("verify", "Run typecheck and tests", "pending", "low"),
      ],
    },
    ctx(),
  );
  assert.equal(write.isError, undefined, write.output);
  assert.match(write.output, /1\/3 completed/);

  const read: any = await readTodosTool.execute({}, ctx());
  assert.equal(read.isError, undefined, read.output);
  assert.match(read.output, /Read the codebase \(priority: high, id: setup\)/);
  assert.match(read.output, /1\/3 completed/);

  const registry = JSON.parse(await readFile(join(root, ".mistgram", "todos", "todosession.json"), "utf8"));
  assert.equal(registry.todos.length, 3);
  assert.equal(registry.sessionId, "todosession");
});

test("todo_write replaces the list and drops omitted todos", async () => {
  await todoWriteTool.execute(
    { todos: [todo("a", "First", "completed"), todo("b", "Second"), todo("c", "Third")] },
    ctx(),
  );
  const res: any = await todoWriteTool.execute({ todos: [todo("b", "Second", "in_progress", "high")] }, ctx());
  assert.equal(res.isError, undefined, res.output);

  const list = await readTodoList("todosession");
  assert.deepEqual(list.todos, [{ id: "b", content: "Second", status: "in_progress", priority: "high" }]);
});

test("todo_write with an empty array clears the list", async () => {
  const res: any = await todoWriteTool.execute({ todos: [] }, ctx());
  assert.equal(res.isError, undefined, res.output);
  assert.match(res.output, /cleared/);
  assert.deepEqual((await readTodoList("todosession")).todos, []);

  const read: any = await readTodosTool.execute({}, ctx());
  assert.match(read.output, /empty/);
});

test("todo_write rejects duplicate ids, bad statuses and bad priorities", async () => {
  const duplicate: any = await todoWriteTool.execute(
    { todos: [todo("a", "One"), todo("a", "Two")] },
    ctx(),
  );
  assert.equal(duplicate.isError, true);
  assert.match(duplicate.output, /Duplicate todo id/);

  const status: any = await todoWriteTool.execute(
    { todos: [{ id: "a", content: "One", status: "done", priority: "low" }] as any },
    ctx(),
  );
  assert.equal(status.isError, true);
  assert.match(status.output, /status must be one of/);

  const priority: any = await todoWriteTool.execute(
    { todos: [{ id: "a", content: "One", status: "pending", priority: "urgent" }] as any },
    ctx(),
  );
  assert.equal(priority.isError, true);
  assert.match(priority.output, /priority must be one of/);
});

test("todos are scoped per session", async () => {
  await todoWriteTool.execute({ todos: [todo("s1", "Only for one session")] }, ctx());
  const other = await readTodoList("othersess");
  assert.deepEqual(other.todos, []);

  await rm(root, { recursive: true, force: true });
});
