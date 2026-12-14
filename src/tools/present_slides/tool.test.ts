import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let presentSlidesTool: typeof import("./tool.ts").presentSlidesTool;
let organizeSlides: typeof import("../../slides/index.ts").organizeSlides;

async function slideFile(name: string, heading: string): Promise<string> {
  const path = join(root, name);
  await writeFile(
    path,
    `<!doctype html><html><body style="width:1280px;height:720px"><h1>${heading}</h1></body></html>`,
    "utf8",
  );
  return path;
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-present-slides-"));
  process.env.MISTGRAM_ROOT = root;
  ({ presentSlidesTool } = await import("./tool.ts"));
  ({ organizeSlides } = await import("../../slides/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("present_slides resolves and deduplicates project ids", async () => {
  const first = await organizeSlides({
    projectName: "First deck",
    slides: [{ htmlFilePath: await slideFile("first.html", "First"), slideNumber: 1 }],
  });
  const second = await organizeSlides({
    projectName: "Second deck",
    slides: [
      { htmlFilePath: await slideFile("second-a.html", "Second A"), slideNumber: 1 },
      { htmlFilePath: await slideFile("second-b.html", "Second B"), slideNumber: 2 },
    ],
  });

  const result: any = await presentSlidesTool.execute(
    { project_ids: [first.id, second.id, first.id] },
    ctx(root),
  );
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, new RegExp(`project_ids=${first.id},${second.id}`));
  assert.match(result.output, /Presenting 2 slide projects/);
  assert.match(result.output, /First deck .* 1 slides/);
  assert.match(result.output, /Second deck .* 2 slides/);
});

test("present_slides fails when a project id is unknown", async () => {
  const result: any = await presentSlidesTool.execute({ project_ids: ["missing-project"] }, ctx(root));
  assert.equal(result.isError, true);
  assert.match(result.output, /was not found/);
});
