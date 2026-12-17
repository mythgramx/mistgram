import { Router } from "express";
import {
  createMemory,
  deleteMemory,
  getMemoryStoreView,
  readMemory,
  updateMemory,
} from "../../memory/index.ts";

export const memoryRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Memory request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

memoryRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await getMemoryStoreView());
  } catch (err) {
    next(err);
  }
});

memoryRouter.post("/", async (req, res) => {
  try {
    const body = req.body ?? {};
    const memory = await createMemory({
      filename: body.filename ?? body.name,
      description: body.description,
      content: body.content,
      sendWithFirstRequest: body.sendWithFirstRequest,
    });
    res.status(201).json({ memory, ...(await getMemoryStoreView()) });
  } catch (err) {
    sendError(res, err);
  }
});

memoryRouter.get("/:id", async (req, res) => {
  try {
    res.json(await readMemory(req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});

memoryRouter.patch("/:id", async (req, res) => {
  try {
    const body = req.body ?? {};
    const memory = await updateMemory(req.params.id, {
      filename: body.filename,
      description: body.description,
      content: body.content,
      sendWithFirstRequest: body.sendWithFirstRequest,
    });
    res.json({ memory, ...(await getMemoryStoreView()) });
  } catch (err) {
    sendError(res, err);
  }
});

memoryRouter.delete("/:id", async (req, res) => {
  try {
    await deleteMemory(req.params.id);
    res.json({ ...(await getMemoryStoreView()), deleted: true });
  } catch (err) {
    sendError(res, err);
  }
});
