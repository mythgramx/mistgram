import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let listSkillsTool: typeof import("./tool.ts").listSkillsTool;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-list-skills-"));
  process.env.MISTGRAM_ROOT = root;
  ({ listSkillsTool } = await import("./tool.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("list_skills returns an empty-state message, then discovers skills from disk", async () => {
  const empty: any = await listSkillsTool.execute({}, ctx(root));
  assert.match(empty.output, /No skills are available/);

  const skillDir = join(root, ".mistgram", "skills", "manual-skill");
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    join(skillDir, "SKILL.md"),
    '---\nname: "manual-skill"\ndescription: "A manually created skill."\n---\n\n# Manual\n',
    "utf8",
  );

  const result: any = await listSkillsTool.execute({}, ctx(root));
  assert.match(result.output, /manual-skill/);
  assert.match(result.output, /A manually created skill\./);
  assert.match(result.output, /manual-skill[\\/]SKILL\.md/);

  const registry = JSON.parse(await readFile(join(root, ".mistgram", "skills", "skills.json"), "utf8"));
  assert.equal(registry.skills[0].name, "manual-skill");
});

test("list_skills recreates a deleted skills.json from the skills directory", async () => {
  const registryFile = join(root, ".mistgram", "skills", "skills.json");
  await rm(registryFile, { force: true });

  const result: any = await listSkillsTool.execute({}, ctx(root));
  assert.match(result.output, /manual-skill/);

  const registry = JSON.parse(await readFile(registryFile, "utf8"));
  assert.equal(registry.skills.length, 1);
  assert.equal(registry.skills[0].name, "manual-skill");
});

test("list_skills recreates a deleted skills directory", async () => {
  const skillsDir = join(root, ".mistgram", "skills");
  await rm(skillsDir, { recursive: true, force: true });

  const result: any = await listSkillsTool.execute({}, ctx(root));
  assert.match(result.output, /No skills are available/);

  const registry = JSON.parse(await readFile(join(skillsDir, "skills.json"), "utf8"));
  assert.deepEqual(registry.skills, []);
});
