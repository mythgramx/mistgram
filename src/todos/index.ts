import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { datadir } from "../datadir/index.ts";
import { Mutex } from "../util/async.ts";

export const TODO_STATUSES = ["pending", "in_progress", "completed"] as const;
export const TODO_PRIORITIES = ["low", "medium", "high"] as const;

export type TodoStatus = (typeof TODO_STATUSES)[number];
export type TodoPriority = (typeof TODO_PRIORITIES)[number];

export interface Todo {
  id: string;
  content: string;
  status: TodoStatus;
  priority: TodoPriority;
}

export interface TodoList {
  sessionId: string;
  updatedAt: number;
  todos: Todo[];
}

const SESSION_PATTERN = /^[a-z0-9]{1,64}$/;
const MAX_TODOS = 200;
const MAX_ID = 120;
const MAX_CONTENT = 500;
const lock = new Mutex();

function fileFor(sessionId: string): string {
  if (!SESSION_PATTERN.test(sessionId)) throw new Error("Invalid session id for the todo list.");
  return join(datadir.todos, `${sessionId}.json`);
}

/** Validate and normalize the complete list the model sends. Throws actionable messages. */
export function normalizeTodos(input: unknown): Todo[] {
  if (!Array.isArray(input)) throw new Error("todos must be an array of todo objects.");
  if (input.length > MAX_TODOS) throw new Error(`A todo list can hold at most ${MAX_TODOS} items.`);
  const todos: Todo[] = [];
  const ids = new Set<string>();

  for (const [index, entry] of input.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`todos[${index}] must be an object with id, content, status and priority.`);
    }
    const value = entry as Record<string, unknown>;
    const id = String(value.id ?? "").trim();
    const content = String(value.content ?? "").trim();
    const status = String(value.status ?? "").trim();
    const priority = String(value.priority ?? "").trim();

    if (!id) throw new Error(`todos[${index}].id is required.`);
    if (id.length > MAX_ID) throw new Error(`todos[${index}].id must be ${MAX_ID} characters or fewer.`);
    if (ids.has(id)) throw new Error(`Duplicate todo id “${id}”. Every todo needs a unique id.`);
    if (!content) throw new Error(`todos[${index}].content is required.`);
    if (content.length > MAX_CONTENT) {
      throw new Error(`todos[${index}].content must be ${MAX_CONTENT} characters or fewer.`);
    }
    if (!TODO_STATUSES.includes(status as TodoStatus)) {
      throw new Error(`todos[${index}].status must be one of: ${TODO_STATUSES.join(", ")}.`);
    }
    if (!TODO_PRIORITIES.includes(priority as TodoPriority)) {
      throw new Error(`todos[${index}].priority must be one of: ${TODO_PRIORITIES.join(", ")}.`);
    }

    ids.add(id);
    todos.push({
      id,
      content,
      status: status as TodoStatus,
      priority: priority as TodoPriority,
    });
  }

  return todos;
}

export async function readTodoList(sessionId: string): Promise<TodoList> {
  const file = fileFor(sessionId);
  return lock.run(async () => {
    let raw: string | null = null;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      return { sessionId, updatedAt: 0, todos: [] };
    }
    try {
      const parsed = JSON.parse(raw) as { updatedAt?: unknown; todos?: unknown };
      return {
        sessionId,
        updatedAt: Number(parsed.updatedAt) || 0,
        todos: normalizeTodos(parsed.todos ?? []),
      };
    } catch {
      return { sessionId, updatedAt: 0, todos: [] };
    }
  });
}

/** Replace the whole list. `todos` must already be normalized. */
export async function saveTodoList(sessionId: string, todos: Todo[]): Promise<TodoList> {
  const file = fileFor(sessionId);
  return lock.run(async () => {
    const record: TodoList = { sessionId, updatedAt: Date.now(), todos };
    await mkdir(datadir.todos, { recursive: true });
    await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    return record;
  });
}

export async function deleteSessionTodos(sessionId: string): Promise<void> {
  if (!SESSION_PATTERN.test(sessionId)) return;
  await lock.run(async () => {
    await rm(fileFor(sessionId), { force: true }).catch(() => {});
  });
}
