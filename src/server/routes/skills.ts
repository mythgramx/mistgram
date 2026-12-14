import { Router } from "express";
import {
  createSkillFromContent,
  createSkillFromSource,
  deleteSkill,
  getSkill,
  getSkillsRegistry,
  getSkillsStatus,
  importSkills,
  listSkills,
  repairSkillsStore,
  updateSkill,
} from "../../skills/index.ts";

export const skillsRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Skills request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

skillsRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await getSkillsStatus());
  } catch (err) {
    next(err);
  }
});

skillsRouter.get("/registry", async (_req, res, next) => {
  try {
    res.json(await getSkillsRegistry());
  } catch (err) {
    next(err);
  }
});

skillsRouter.post("/import", async (req, res) => {
  try {
    const body = req.body ?? {};
    const registry = body && typeof body === "object" && "registry" in body ? body.registry : body;
    res.json(await importSkills(registry));
  } catch (err) {
    sendError(res, err);
  }
});

skillsRouter.post("/repair", async (_req, res, next) => {
  try {
    res.json(await repairSkillsStore());
  } catch (err) {
    next(err);
  }
});

skillsRouter.get("/:name", async (req, res) => {
  try {
    res.json(await getSkill(req.params.name));
  } catch (err) {
    sendError(res, err);
  }
});

skillsRouter.post("/", async (req, res) => {
  try {
    const { name, description, content, sourcePath } = req.body ?? {};
    const skill =
      sourcePath !== undefined
        ? await createSkillFromSource({ name, description, sourcePath })
        : await createSkillFromContent({ name, description, content });
    res.status(201).json({ skill, skills: await listSkills() });
  } catch (err) {
    sendError(res, err);
  }
});

skillsRouter.patch("/:name", async (req, res) => {
  try {
    const { description, content, newName } = req.body ?? {};
    const skill = await updateSkill(req.params.name, { description, content, newName });
    res.json({ skill, skills: await listSkills() });
  } catch (err) {
    sendError(res, err);
  }
});

skillsRouter.delete("/:name", async (req, res) => {
  try {
    res.json(await deleteSkill(req.params.name));
  } catch (err) {
    sendError(res, err);
  }
});
