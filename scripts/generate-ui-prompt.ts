/**
 * Regenerates the OpenUI Lang system prompt the backend injects when Generative UI is on.
 * The component library in webui/src/lib/generative-ui is the single source of truth: this
 * script imports it, checks that every worked example parses, and writes the prompt file.
 *
 *   npm run gen:ui-prompt
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGenerativeUiPrompt, checkPromptExamples } from "../webui/src/lib/generative-ui/prompt.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = resolve(root, "src/agents/prompt/generative-ui.md");

const problems = checkPromptExamples();
if (problems.length) {
  for (const { index, problems: list } of problems) {
    console.error(`example ${index}:`);
    for (const problem of list) console.error(`  ${problem}`);
  }
  console.error("Fix the examples in webui/src/lib/generative-ui/prompt-options.ts before regenerating.");
  process.exit(1);
}

const prompt = buildGenerativeUiPrompt();
await mkdir(dirname(target), { recursive: true });
await writeFile(target, prompt, "utf8");
console.log(`wrote ${target} (${prompt.length} chars, ~${Math.round(prompt.length / 4)} tokens)`);
