import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let createSkillTool: typeof import("./tool.ts").createSkillTool;
let createSkillFromContent: typeof import("../../skills/index.ts").createSkillFromContent;
let updateSkill: typeof import("../../skills/index.ts").updateSkill;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-skills-"));
  process.env.MISTGRAM_ROOT = root;
  ({ createSkillTool } = await import("./tool.ts"));
  ({ createSkillFromContent, updateSkill } = await import("../../skills/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("create_skill copies the directory and registers the skill", async () => {
  const source = join(root, "source-demo");
  await mkdir(join(source, "references"), { recursive: true });
  await writeFile(
    join(source, "SKILL.md"),
    "---\nname: demo\n---\n\n# Demo\n\nUse this for demo work.\n",
    "utf8",
  );
  await writeFile(join(source, "references", "guide.md"), "reference body", "utf8");

  const result: any = await createSkillTool.execute(
    { name: "demo-skill", description: "A demo skill for tests.", source_path: source },
    ctx(root),
  );

  assert.match(result.output, /Saved skill/);
  assert.equal(result.isError, undefined);
  const copied = await readFile(join(root, ".mistgram", "skills", "demo-skill", "SKILL.md"), "utf8");
  assert.match(copied, /# Demo/);
  assert.equal(
    await readFile(join(root, ".mistgram", "skills", "demo-skill", "references", "guide.md"), "utf8"),
    "reference body",
  );

  const registry = JSON.parse(await readFile(join(root, ".mistgram", "skills", "skills.json"), "utf8"));
  assert.equal(registry.skills.length, 1);
  assert.deepEqual(registry.skills[0], {
    name: "demo-skill",
    description: "A demo skill for tests.",
    path: join(root, ".mistgram", "skills", "demo-skill", "SKILL.md"),
  });
});

test("manual skills keep SKILL.md exactly as entered and metadata in the registry", async () => {
  const content = "# Plain skill\n\nDo the thing.\n";
  const skill = await createSkillFromContent({
    name: "plain-skill",
    description: "Plain description.",
    content,
  });

  assert.equal(await readFile(skill.path, "utf8"), content);
  await updateSkill("plain-skill", { description: "Updated description." });
  assert.equal(await readFile(skill.path, "utf8"), content);

  const registry = JSON.parse(await readFile(join(root, ".mistgram", "skills", "skills.json"), "utf8"));
  const row = registry.skills.find((value: { name: string }) => value.name === "plain-skill");
  assert.equal(row.description, "Updated description.");
});

test("create_skill rejects a source directory without SKILL.md", async () => {
  const source = join(root, "source-broken");
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "README.md"), "no skill file", "utf8");

  const result: any = await createSkillTool.execute(
    { name: "broken-skill", description: "Broken.", source_path: source },
    ctx(root),
  );

  assert.equal(result.isError, true);
  assert.match(result.output, /SKILL\.md/);
});

test("create_skill rejects invalid names and duplicates", async () => {
  const invalid: any = await createSkillTool.execute(
    { name: "Not Valid", description: "Bad name.", source_path: join(root, "source-demo") },
    ctx(root),
  );
  assert.equal(invalid.isError, true);
  assert.match(invalid.output, /lowercase/);

  const duplicate: any = await createSkillTool.execute(
    { name: "demo-skill", description: "Duplicate.", source_path: join(root, "source-demo") },
    ctx(root),
  );
  assert.equal(duplicate.isError, true);
  assert.match(duplicate.output, /already exists/);
});
