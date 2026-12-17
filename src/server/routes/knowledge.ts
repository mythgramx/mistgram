import { Router } from "express";
import {
  createKnowledge,
  deleteKnowledge,
  getKnowledge,
  getKnowledgeStoreView,
  readKnowledgeFile,
  updateKnowledge,
  type KnowledgeItem,
} from "../../knowledge/index.ts";

export const knowledgeRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Knowledge request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

function readItems(raw: unknown): KnowledgeItem[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error("items must be an array.");
  const items: KnowledgeItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const value = entry as Record<string, unknown>;
    switch (value.kind) {
      case "upload":
        if (typeof value.path === "string" && value.path.trim()) items.push({ kind: "upload", path: value.path.trim() });
        break;
      case "docs":
        if (typeof value.url === "string" && value.url.trim()) items.push({ kind: "docs", url: value.url.trim() });
        break;
      case "curl":
        if (typeof value.command === "string" && value.command.trim()) {
          items.push({ kind: "curl", command: value.command.trim() });
        }
        break;
      case "text":
        if (typeof value.content === "string") {
          items.push({
            kind: "text",
            name: typeof value.name === "string" ? value.name : undefined,
            content: value.content,
          });
        }
        break;
      default:
        throw new Error(`Unknown knowledge source: ${String(value.kind)}`);
    }
  }
  return items;
}

knowledgeRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await getKnowledgeStoreView());
  } catch (err) {
    next(err);
  }
});

knowledgeRouter.post("/", async (req, res) => {
  try {
    const body = req.body ?? {};
    const entry = await createKnowledge({
      name: body.name,
      useWhen: body.useWhen ?? body.use_when,
      items: readItems(body.items) ?? [],
    });
    res.status(201).json({ ...(await getKnowledgeStoreView()), entry });
  } catch (err) {
    sendError(res, err);
  }
});

knowledgeRouter.get("/:id", async (req, res) => {
  try {
    res.json({ entry: await getKnowledge(req.params.id) });
  } catch (err) {
    sendError(res, err);
  }
});

/** Preview one stored file. `file` must be one of the entry's absolute file paths. */
knowledgeRouter.get("/:id/file", async (req, res) => {
  try {
    const file = typeof req.query.file === "string" ? req.query.file : "";
    res.json(await readKnowledgeFile(req.params.id, file));
  } catch (err) {
    sendError(res, err);
  }
});

knowledgeRouter.patch("/:id", async (req, res) => {
  try {
    const body = req.body ?? {};
    const entry = await updateKnowledge(req.params.id, {
      name: body.name,
      useWhen: body.useWhen ?? body.use_when,
      items: readItems(body.items),
    });
    res.json({ ...(await getKnowledgeStoreView()), entry });
  } catch (err) {
    sendError(res, err);
  }
});

knowledgeRouter.delete("/:id", async (req, res) => {
  try {
    await deleteKnowledge(req.params.id);
    res.json({ ...(await getKnowledgeStoreView()), deleted: true });
  } catch (err) {
    sendError(res, err);
  }
});
