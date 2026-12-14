import { Router } from "express";
import { ALL_TOOLS } from "../../tools/index.ts";
import {
  createCustomAgent,
  customAgentsDir,
  customAgentsRegistryFile,
  deleteCustomAgent,
  getCustomAgent,
  listCustomAgents,
  readCustomAgentPrompt,
  updateCustomAgent,
} from "../../customagents/store.ts";

export const customAgentsRouter = Router();

customAgentsRouter.get("/", async (_req, res, next) => {
  try {
    const customAgents = await listCustomAgents();
    res.json({
      customAgents,
      dir: customAgentsDir(),
      registryFile: customAgentsRegistryFile(),
      count: customAgents.length,
    });
  } catch (err) {
    next(err);
  }
});

customAgentsRouter.get("/tools", (_req, res) => {
  res.json({ tools: ALL_TOOLS.map((tool) => ({ name: tool.name, description: tool.description })) });
});

customAgentsRouter.post("/", async (req, res) => {
  try {
    const { name, description, systemPrompt, tools } = req.body ?? {};
    const customAgent = await createCustomAgent({ name, description, systemPrompt, tools });
    res.status(201).json({ customAgent, customAgents: await listCustomAgents() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

customAgentsRouter.get("/:name", async (req, res) => {
  try {
    const customAgent = await getCustomAgent(req.params.name);
    res.json({ customAgent, systemPrompt: await readCustomAgentPrompt(customAgent.name) });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

customAgentsRouter.patch("/:name", async (req, res) => {
  try {
    const { description, systemPrompt, tools, newName } = req.body ?? {};
    const customAgent = await updateCustomAgent(req.params.name, { description, systemPrompt, tools, newName });
    res.json({ customAgent, customAgents: await listCustomAgents() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

customAgentsRouter.delete("/:name", async (req, res) => {
  try {
    await deleteCustomAgent(req.params.name);
    res.json({ deleted: true, customAgents: await listCustomAgents() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
