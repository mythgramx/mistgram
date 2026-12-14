import { Router } from "express";
import {
  deleteSlideProject,
  getSlideFile,
  getSlideProject,
  getSlidesStatus,
  renameSlideProject,
} from "../../slides/index.ts";

export const slidesRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Slides request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

slidesRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await getSlidesStatus());
  } catch (err) {
    next(err);
  }
});

slidesRouter.get("/:id", async (req, res) => {
  try {
    res.json({ project: await getSlideProject(req.params.id) });
  } catch (err) {
    sendError(res, err);
  }
});

slidesRouter.get("/:id/:slideId/raw", async (req, res) => {
  try {
    const slide = await getSlideFile(req.params.id, req.params.slideId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(slide.file, { dotfiles: "allow" });
  } catch (err) {
    sendError(res, err);
  }
});

slidesRouter.patch("/:id", async (req, res) => {
  try {
    const project = await renameSlideProject(req.params.id, String(req.body?.name ?? ""));
    res.json({ project });
  } catch (err) {
    sendError(res, err);
  }
});

slidesRouter.delete("/:id", async (req, res) => {
  try {
    res.json(await deleteSlideProject(req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});
