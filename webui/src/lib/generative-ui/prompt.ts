import { createParser } from "@openuidev/react-lang";
import { library } from "./library.ts";
import { promptOptions } from "./prompt-options.ts";

/** The OpenUI Lang system prompt for the current library and prompt options. */
export function buildGenerativeUiPrompt(): string {
  return library.prompt(promptOptions).trim() + "\n";
}

export interface ExampleProblem {
  index: number;
  problems: string[];
}

/**
 * Parses every worked example the prompt teaches. A model imitates the examples, so one that
 * does not parse would teach a broken shape; `npm run gen:ui-prompt` refuses to write the file.
 */
export function checkPromptExamples(): ExampleProblem[] {
  const parser = createParser(library.toJSONSchema());
  const problems: ExampleProblem[] = [];
  for (const [index, example] of (promptOptions.examples ?? []).entries()) {
    const result = parser.parse(example);
    const issues = result.meta.errors.map((error) => error.message);
    if (!result.root && !issues.length) issues.push("no root component was produced");
    if (result.meta.unresolved.length) issues.push(`unresolved: ${result.meta.unresolved.join(", ")}`);
    if (result.meta.orphaned.length) issues.push(`not reachable from root: ${result.meta.orphaned.join(", ")}`);
    if (issues.length) problems.push({ index: index + 1, problems: issues });
  }
  return problems;
}
