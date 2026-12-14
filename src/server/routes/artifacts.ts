import { Router } from "express";
import {
  deleteArtifact,
  getArtifact,
  getArtifactsStatus,
  readArtifactContent,
  saveArtifactFromPath,
  updateArtifact,
  type ArtifactType,
} from "../../artifacts/index.ts";
import { requireAbsolute } from "../../util/fs.ts";

export const artifactsRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Artifacts request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

artifactsRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await getArtifactsStatus());
  } catch (err) {
    next(err);
  }
});

artifactsRouter.post("/", async (req, res) => {
  try {
    const { filePath, title, description, type } = req.body ?? {};
    const artifact = await saveArtifactFromPath({
      filePath: requireAbsolute(String(filePath ?? ""), "filePath"),
      title: String(title ?? ""),
      description: String(description ?? ""),
      type: String(type ?? "") as ArtifactType,
    });
    res.status(201).json({ artifact, ...(await getArtifactsStatus()) });
  } catch (err) {
    sendError(res, err);
  }
});

artifactsRouter.get("/:id", async (req, res) => {
  try {
    if (req.query.raw === "1") {
      const { artifact, content } = await readArtifactContent(req.params.id);
      res.json({ artifact, content });
      return;
    }
    res.json({ artifact: await getArtifact(req.params.id) });
  } catch (err) {
    sendError(res, err);
  }
});

artifactsRouter.get("/:id/raw", async (req, res) => {
  try {
    const artifact = await getArtifact(req.params.id);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(artifact.filename)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(artifact.file, { dotfiles: "allow" });
  } catch (err) {
    sendError(res, err);
  }
});

artifactsRouter.get("/:id/download", async (req, res) => {
  try {
    const artifact = await getArtifact(req.params.id);
    res.download(artifact.file, artifact.filename, { dotfiles: "allow" });
  } catch (err) {
    sendError(res, err);
  }
});

artifactsRouter.patch("/:id", async (req, res) => {
  try {
    const { title, description } = req.body ?? {};
    const artifact = await updateArtifact(req.params.id, { title, description });
    res.json({ artifact });
  } catch (err) {
    sendError(res, err);
  }
});

artifactsRouter.delete("/:id", async (req, res) => {
  try {
    res.json(await deleteArtifact(req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});
