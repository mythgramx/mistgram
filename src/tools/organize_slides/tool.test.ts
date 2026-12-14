import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let organizeSlidesTool: typeof import("./tool.ts").organizeSlidesTool;
let manageSlidesTool: typeof import("../manage_slides/tool.ts").manageSlidesTool;
let presentSlidesTool: typeof import("../present_slides/tool.ts").presentSlidesTool;
let getSlidesStatus: typeof import("../../slides/index.ts").getSlidesStatus;
let getSlideProject: typeof import("../../slides/index.ts").getSlideProject;

async function slideFile(name: string, heading: string): Promise<string> {
  const path = join(root, name);
  await writeFile(
    path,
    `<!doctype html><html><head><style>body{margin:0;width:1280px;height:720px;background:#111;color:#fff}</style></head><body><h1>${heading}</h1></body></html>`,
    "utf8",
  );
  return path;
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-slides-"));
  process.env.MISTGRAM_ROOT = root;
  ({ organizeSlidesTool } = await import("./tool.ts"));
  ({ manageSlidesTool } = await import("../manage_slides/tool.ts"));
  ({ presentSlidesTool } = await import("../present_slides/tool.ts"));
  ({ getSlidesStatus, getSlideProject } = await import("../../slides/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("organize_slides copies HTML files in slide-number order and registers the project", async () => {
  const third = await slideFile("third.html", "Third");
  const first = await slideFile("first.html", "First");
  const second = await slideFile("second.html", "Second");

  const result: any = await organizeSlidesTool.execute(
    {
      project_name: "Launch deck",
      slides: [
        { html_file_path: third, slide_number: 3 },
        { html_file_path: first, slide_number: 1 },
        { html_file_path: second, slide_number: 2 },
      ],
    },
    ctx(root),
  );

  assert.equal(result.isError, undefined, result.output);
  const projectId = /project_id=([a-z0-9]+)/.exec(result.output)?.[1];
  assert.ok(projectId);

  const project = await getSlideProject(projectId!);
  assert.equal(project.name, "Launch deck");
  assert.deepEqual(project.slides.map((slide) => slide.number), [1, 2, 3]);
  assert.match(await readFile(project.slides[0].file, "utf8"), /First/);
  assert.match(await readFile(project.slides[2].file, "utf8"), /Third/);

  const registry = JSON.parse(await readFile(join(root, ".mistgram", "slides", "slides.json"), "utf8"));
  assert.equal(registry.projects.length, 1);
  assert.equal(registry.projects[0].slides.length, 3);
  assert.ok(registry.projects[0].slides.every((slide: { id: string }) => slide.id));
});

test("manage_slides reorders, replaces, renames and deletes slides", async () => {
  const status = await getSlidesStatus();
  const projectId = status.projects[0].id;

  const moved: any = await manageSlidesTool.execute(
    { project_id: projectId, action: "change_slide_position", slide_number: 3, new_position: 1 },
    ctx(root),
  );
  assert.equal(moved.isError, undefined, moved.output);
  let project = await getSlideProject(projectId);
  assert.match(await readFile(project.slides[0].file, "utf8"), /Third/);
  assert.deepEqual(project.slides.map((slide) => slide.number), [1, 2, 3]);

  const replacement = await slideFile("replacement.html", "Replaced");
  const replaced: any = await manageSlidesTool.execute(
    { project_id: projectId, action: "replace_slide", slide_number: 2, html_file_path: replacement },
    ctx(root),
  );
  assert.equal(replaced.isError, undefined, replaced.output);
  project = await getSlideProject(projectId);
  assert.match(await readFile(project.slides[1].file, "utf8"), /Replaced/);

  const renamed: any = await manageSlidesTool.execute(
    { project_id: projectId, action: "rename_slide_project", new_project_name: "Renamed deck" },
    ctx(root),
  );
  assert.equal(renamed.isError, undefined, renamed.output);
  assert.equal((await getSlideProject(projectId)).name, "Renamed deck");

  const deleted: any = await manageSlidesTool.execute(
    { project_id: projectId, action: "delete_slide", slide_number: 1 },
    ctx(root),
  );
  assert.equal(deleted.isError, undefined, deleted.output);
  project = await getSlideProject(projectId);
  assert.equal(project.slides.length, 2);
  assert.deepEqual(project.slides.map((slide) => slide.number), [1, 2]);
});

test("present_slides resolves project ids and reports missing projects", async () => {
  const status = await getSlidesStatus();
  const id = status.projects[0].id;
  const shown: any = await presentSlidesTool.execute({ project_ids: [id, id] }, ctx(root));
  assert.equal(shown.isError, undefined, shown.output);
  assert.match(shown.output, new RegExp(`project_ids=${id}`));
  assert.match(shown.output, /1 slide project/);

  const missing: any = await presentSlidesTool.execute({ project_ids: ["missing"] }, ctx(root));
  assert.equal(missing.isError, true);
  assert.match(missing.output, /was not found/);
});

test("manage_slides deletes the whole project", async () => {
  const status = await getSlidesStatus();
  const projectId = status.projects[0].id;
  const deleted: any = await manageSlidesTool.execute(
    { project_id: projectId, action: "delete_slide_project" },
    ctx(root),
  );
  assert.equal(deleted.isError, undefined, deleted.output);
  assert.equal((await getSlidesStatus()).count, 0);
});
