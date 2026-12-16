import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_TOOLS, getTool, toolSpecs, zodToJsonSchema } from "./index.ts";
import { SUB_AGENT_BLOCKED_TOOLS, allowedToolNames, assignableToolNames } from "../subagents/tools.ts";

const NEW_TOOLS = ["web_search", "image_search", "github_repository_search", "fatch_web_urls"];

test("the research tools are registered with native schemas", () => {
  const specs = new Map(toolSpecs({ vision: true }).map((spec) => [spec.function.name, spec]));
  for (const name of NEW_TOOLS) {
    const spec = specs.get(name);
    assert.ok(spec, `${name} is missing from toolSpecs()`);
    assert.ok(spec.function.description.length > 20, `${name} needs a description`);
    assert.equal(spec.function.parameters.type, "object");
    assert.ok(Array.isArray((spec.function.parameters as { required?: string[] }).required));
  }
});

test("the research tools declare the documented arguments", () => {
  const web = zodToJsonSchema(getTool("web_search")!.schema) as any;
  assert.deepEqual(web.required, ["query"]);

  const images = zodToJsonSchema(getTool("image_search")!.schema) as any;
  assert.deepEqual(images.required, ["query"]);

  const github = zodToJsonSchema(getTool("github_repository_search")!.schema) as any;
  assert.deepEqual(github.required, ["query"]);

  const scrape = zodToJsonSchema(getTool("fatch_web_urls")!.schema) as any;
  assert.deepEqual(scrape.required, ["url"]);
  assert.deepEqual(Object.keys(scrape.properties).sort(), [
    "crawl",
    "extractImages",
    "extractLinks",
    "format",
    "maxDepth",
    "maxPages",
    "url",
  ]);
  assert.deepEqual(scrape.properties.format.enum, ["markdown", "text", "json", "autodetect"]);
  assert.equal(scrape.properties.maxPages.maximum, 10);
  assert.equal(scrape.properties.maxDepth.maximum, 3);
});

test("sub-agents can be granted every research tool", () => {
  const assignable = new Set(assignableToolNames());
  for (const name of NEW_TOOLS) {
    assert.ok(ALL_TOOLS.some((tool) => tool.name === name), `${name} is not in ALL_TOOLS`);
    assert.equal(SUB_AGENT_BLOCKED_TOOLS.has(name), false, `${name} must not be blocked for sub-agents`);
    assert.ok(assignable.has(name), `${name} is missing from the sub-agent allow-list`);
  }

  const granted = allowedToolNames([...NEW_TOOLS, "create_sub_agent", "read_image"], true);
  for (const name of NEW_TOOLS) assert.ok(granted.includes(name), `${name} was filtered out`);
  assert.equal(granted.includes("create_sub_agent"), false);
});

test("the research tools are read-only", () => {
  for (const name of NEW_TOOLS) {
    assert.equal(getTool(name)!.readOnly, true, `${name} should run concurrently`);
  }
});
