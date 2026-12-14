import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";

export const schema = z.object({
  input: z
    .string()
    .min(1)
    .describe(
      "The full apply_patch command: a single string beginning with '*** Begin Patch' and ending with '*** End Patch'. Inside, use '*** Add File: <abs path>', '*** Update File: <abs path>' (optionally with '*** Move to: <abs path>' and one or more '@@' hunks), or '*** Delete File: <abs path>'. Hunk lines start with ' ' (context), '-' (remove) or '+' (add).",
    ),
});

interface HunkLine {
  type: " " | "-" | "+";
  text: string;
}
interface Hunk {
  header: string | null;
  lines: HunkLine[];
  atEnd: boolean;
}
type Op =
  | { kind: "add"; path: string; lines: string[] }
  | { kind: "delete"; path: string }
  | { kind: "update"; path: string; moveTo: string | null; hunks: Hunk[] };

function parsePatch(input: string): Op[] {
  const raw = input.replace(/\r\n/g, "\n").split("\n");
  while (raw.length && raw[raw.length - 1] === "") raw.pop();
  if (raw[0]?.trim() !== "*** Begin Patch") throw new Error("Patch must start with '*** Begin Patch'");
  if (raw[raw.length - 1]?.trim() !== "*** End Patch") throw new Error("Patch must end with '*** End Patch'");

  const ops: Op[] = [];
  let i = 1;
  while (i < raw.length - 1) {
    const line = raw[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    if (line.startsWith("*** Add File: ")) {
      const path = line.slice("*** Add File: ".length).trim();
      const lines: string[] = [];
      i++;
      while (i < raw.length - 1 && !raw[i].startsWith("*** ")) {
        const l = raw[i];
        if (!l.startsWith("+")) throw new Error(`Add File ${path}: every content line must start with '+', got: ${JSON.stringify(l.slice(0, 40))}`);
        lines.push(l.slice(1));
        i++;
      }
      ops.push({ kind: "add", path, lines });
      continue;
    }
    if (line.startsWith("*** Delete File: ")) {
      ops.push({ kind: "delete", path: line.slice("*** Delete File: ".length).trim() });
      i++;
      continue;
    }
    if (line.startsWith("*** Update File: ")) {
      const path = line.slice("*** Update File: ".length).trim();
      let moveTo: string | null = null;
      i++;
      if (raw[i]?.startsWith("*** Move to: ")) {
        moveTo = raw[i].slice("*** Move to: ".length).trim();
        i++;
      }
      const hunks: Hunk[] = [];
      let current: Hunk | null = null;
      while (i < raw.length - 1 && !raw[i].startsWith("*** ")) {
        const l = raw[i];
        if (l.startsWith("@@")) {
          current = { header: l.slice(2).trim() || null, lines: [], atEnd: false };
          hunks.push(current);
          i++;
          continue;
        }
        if (l === "*** End of File") {
          if (!current) throw new Error(`Update File ${path}: '*** End of File' outside a hunk`);
          current.atEnd = true;
          i++;
          continue;
        }
        if (!current) {
          if (l.trim() === "") {
            i++;
            continue;
          }
          throw new Error(`Update File ${path}: hunk lines must appear after an '@@' marker`);
        }
        const marker = l[0];
        if (marker === " " || marker === "-" || marker === "+") {
          current.lines.push({ type: marker as HunkLine["type"], text: l.slice(1) });
          i++;
          continue;
        }
        if (l === "") {
          current.lines.push({ type: " ", text: "" });
          i++;
          continue;
        }
        throw new Error(`Update File ${path}: unexpected line ${JSON.stringify(l.slice(0, 60))}`);
      }
      if (!hunks.length && !moveTo) throw new Error(`Update File ${path}: no hunks and no move target`);
      ops.push({ kind: "update", path, moveTo, hunks });
      continue;
    }
    throw new Error(`Unknown patch directive: ${JSON.stringify(line.slice(0, 60))}`);
  }
  if (!ops.length) throw new Error("Patch contains no file operations");
  return ops;
}

function findBlock(lines: string[], block: string[], from: number): { index: number; exact: boolean } {
  if (!block.length) return { index: from, exact: true };
  for (let i = from; i <= lines.length - block.length; i++) {
    let ok = true;
    for (let j = 0; j < block.length; j++) {
      if (lines[i + j] !== block[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return { index: i, exact: true };
  }
  const trimmed = block.map((b) => b.trimEnd());
  for (let i = from; i <= lines.length - block.length; i++) {
    let ok = true;
    for (let j = 0; j < block.length; j++) {
      if (lines[i + j].trimEnd() !== trimmed[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return { index: i, exact: false };
  }
  return { index: -1, exact: false };
}

function applyHunks(path: string, content: string, hunks: Hunk[]): string {
  const endsWithNewline = content.endsWith("\n");
  let lines = content.split("\n");
  if (endsWithNewline) lines.pop();
  let cursor = 0;

  for (const [hunkIndex, hunk] of hunks.entries()) {
    const oldBlock = hunk.lines.filter((l) => l.type !== "+").map((l) => l.text);
    const newBlock = hunk.lines.filter((l) => l.type !== "-").map((l) => l.text);

    let searchFrom = cursor;
    if (hunk.header) {
      const headerIdx = lines.findIndex((l, idx) => idx >= cursor && l.includes(hunk.header!));
      if (headerIdx !== -1) searchFrom = headerIdx;
    }
    if (hunk.atEnd) searchFrom = Math.max(searchFrom, lines.length - oldBlock.length);

    const found = findBlock(lines, oldBlock, searchFrom);
    if (found.index === -1) {
      const preview = oldBlock.slice(0, 4).join("\n");
      throw new Error(
        `Update File ${path}: hunk #${hunkIndex + 1} could not be applied — the context/"-" lines were not found.\nSearched for:\n${preview}${oldBlock.length > 4 ? "\n…" : ""}\nRead the file first so the context lines match exactly.`,
      );
    }
    lines = [...lines.slice(0, found.index), ...newBlock, ...lines.slice(found.index + oldBlock.length)];
    cursor = found.index + newBlock.length;
  }

  return lines.join("\n") + (endsWithNewline ? "\n" : "");
}

export const applyPatch = defineTool({
  name: "apply_patch",
  description:
    "Edit files by applying a structured, file-oriented patch instead of rewriting whole files. Pass ONE 'input' string wrapped in '*** Begin Patch' ... '*** End Patch'. Each file section is one operation: '*** Add File: <path>' (create; every following line starts with '+'), '*** Update File: <path>' (edit in place; optional '*** Move to: <path>' to rename, then '@@' hunks whose lines start with ' ' context, '-' to REMOVE a line, or '+' to ADD a line), or '*** Delete File: <path>'. '-' lines are physically deleted from the file. Paths MUST be absolute. The whole patch is validated and dry-run before writing — on any error NO file is changed and a precise error is returned.",
  schema,
  async execute(args) {
    let ops: Op[];
    try {
      ops = parsePatch(args.input);
    } catch (err) {
      return fail(`Patch rejected: ${(err as Error).message}`);
    }

    for (const op of ops) {
      requireAbsolute(op.path, "path");
      if (op.kind === "update" && op.moveTo) requireAbsolute(op.moveTo, "Move to path");
    }

    // Dry run: compute every resulting file in memory first.
    const writes = new Map<string, string>();
    const deletes = new Set<string>();
    const summary: string[] = [];

    try {
      for (const op of ops) {
      if (op.kind === "add") {
        const existing = await readFile(op.path, "utf8").catch(() => null);
        if (existing !== null && !writes.has(op.path)) throw new Error(`Add File ${op.path}: file already exists. Use Update File instead.`);
        writes.set(op.path, op.lines.join("\n") + (op.lines.length ? "\n" : ""));
        summary.push(`added ${op.path} (${op.lines.length} lines)`);
        continue;
      }
      if (op.kind === "delete") {
        const existing = await readFile(op.path, "utf8").catch(() => null);
        if (existing === null) throw new Error(`Delete File ${op.path}: file does not exist`);
        deletes.add(op.path);
        summary.push(`deleted ${op.path}`);
        continue;
      }
      const original = writes.get(op.path) ?? (await readFile(op.path, "utf8").catch(() => null));
      if (original === null) throw new Error(`Update File ${op.path}: file does not exist`);
      const patched = applyHunks(op.path, original, op.hunks);
      if (op.moveTo) {
        writes.set(op.moveTo, patched);
        deletes.add(op.path);
        summary.push(`updated + moved ${op.path} -> ${op.moveTo}`);
      } else {
        writes.set(op.path, patched);
        summary.push(`updated ${op.path}`);
      }
      }
    } catch (err) {
      return fail(`Patch rejected, no files were changed: ${(err as Error).message}`);
    }

    for (const [path, content] of writes) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, "utf8");
    }
    for (const path of deletes) await rm(path, { force: true }).catch(() => {});

    return ok(`Patch applied successfully:\n${summary.map((s) => `- ${s}`).join("\n")}`);
  },
});
