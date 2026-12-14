import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let manageSlidesTool: typeof import("./tool.ts").manageSlidesTool;
let organizeSlides: typeof import("../../slides/index.ts").organizeSlides;
let getSlideProject: typeof import("../../slides/index.ts").getSlideProject;
let getSlidesStatus: typeof import("../../slides/index.ts").getSlidesStatus;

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
  root = await mkdtemp(join(tmpdir(), "mist-manage-slides-"));
  process.env.MISTGRAM_ROOT = root;
  ({ manageSlidesTool } = await import("./tool.ts"));
  ({ organizeSlides, getSlideProject, getSlidesStatus } = await import("../../slides/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("manage_slides validates the parameters each action requires", async () => {
  const project = await organizeSlides({
    projectName: "Validation deck",
    slides: [{ htmlFilePath: await slideFile("one.html", "One"), slideNumber: 1 }],
  });

  const missingNumber: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "delete_slide" },
    ctx(root),
  );
  assert.equal(missingNumber.isError, true);
  assert.match(missingNumber.output, /slide_number is required/);

  const missingPath: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "replace_slide", slide_number: 1 },
    ctx(root),
  );
  assert.equal(missingPath.isError, true);
  assert.match(missingPath.output, /html_file_path is required/);

  const missingPosition: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "change_slide_position", slide_number: 1 },
    ctx(root),
  );
  assert.equal(missingPosition.isError, true);
  assert.match(missingPosition.output, /new_position is required/);

  const missingName: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "rename_slide_project" },
    ctx(root),
  );
  assert.equal(missingName.isError, true);
  assert.match(missingName.output, /new_project_name is required/);
});

test("manage_slides reorders, replaces, renames and deletes slides", async () => {
  const project = await organizeSlides({
    projectName: "Editable deck",
    slides: [
      { htmlFilePath: await slideFile("a.html", "Alpha"), slideNumber: 1 },
      { htmlFilePath: await slideFile("b.html", "Beta"), slideNumber: 2 },
      { htmlFilePath: await slideFile("c.html", "Gamma"), slideNumber: 3 },
    ],
  });

  const moved: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "change_slide_position", slide_number: 3, new_position: 1 },
    ctx(root),
  );
  assert.equal(moved.isError, undefined, moved.output);
  let current = await getSlideProject(project.id);
  assert.match(await readFile(current.slides[0].file, "utf8"), /Gamma/);

  const replacement = await slideFile("replacement.html", "Delta");
  const replaced: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "replace_slide", slide_number: 2, html_file_path: replacement },
    ctx(root),
  );
  assert.equal(replaced.isError, undefined, replaced.output);
  current = await getSlideProject(project.id);
  assert.match(await readFile(current.slides[1].file, "utf8"), /Delta/);

  const renamed: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "rename_slide_project", new_project_name: "Renamed deck" },
    ctx(root),
  );
  assert.equal(renamed.isError, undefined, renamed.output);
  assert.match(renamed.output, /name=Renamed deck/);
  assert.equal((await getSlideProject(project.id)).name, "Renamed deck");

  const removed: any = await manageSlidesTool.execute(
    { project_id: project.id, action: "delete_slide", slide_number: 1 },
    ctx(root),
  );
  assert.equal(removed.isError, undefined, removed.output);
  current = await getSlideProject(project.id);
  assert.deepEqual(current.slides.map((slide) => slide.number), [1, 2]);
  assert.equal(current.slides.length, 2);
});

test("manage_slides deletes a slide project", async () => {
  const status = await getSlidesStatus();
  assert.ok(status.projects.length > 0);
  for (const project of status.projects) {
    const result: any = await manageSlidesTool.execute(
      { project_id: project.id, action: "delete_slide_project" },
      ctx(root),
    );
    assert.equal(result.isError, undefined, result.output);
  }
  assert.equal((await getSlidesStatus()).count, 0);
});
