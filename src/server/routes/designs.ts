import { Router } from "express";
import { readFile } from "node:fs/promises";
import {
  deleteDesign,
  getDesign,
  getDesignsStatus,
  updateDesign,
} from "../../designs/index.ts";

export const designsRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Designs request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

designsRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await getDesignsStatus());
  } catch (err) {
    next(err);
  }
});

designsRouter.get("/:id", async (req, res) => {
  try {
    res.json({ design: await getDesign(req.params.id) });
  } catch (err) {
    sendError(res, err);
  }
});

designsRouter.get("/:id/raw", async (req, res) => {
  try {
    const design = await getDesign(req.params.id);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(design.filename)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.query.embed !== "1") {
      res.sendFile(design.file, { dotfiles: "allow" });
      return;
    }
    // Preview frames should not show a browser scrollbar; the design is captured at a fixed viewport.
    // Interactive canvas frames need scrolling, so only hide the scrollbar there.
    const scrollable = req.query.scroll === "1";
    const style = scrollable
      ? "<style>html,body{scrollbar-width:none!important}" +
        "::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}</style>"
      : "<style>html,body{overflow:hidden!important;scrollbar-width:none!important}" +
        "::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}</style>";
    const html = await readFile(design.file, "utf8");
    const embedded = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${style}</head>`) : `${style}${html}`;
    res.type("html").send(embedded);
  } catch (err) {
    sendError(res, err);
  }
});

designsRouter.get("/:id/download", async (req, res) => {
  try {
    const design = await getDesign(req.params.id);
    res.download(design.file, design.filename, { dotfiles: "allow" });
  } catch (err) {
    sendError(res, err);
  }
});

designsRouter.patch("/:id", async (req, res) => {
  try {
    const { name, description } = req.body ?? {};
    res.json({ design: await updateDesign(req.params.id, { name, description }) });
  } catch (err) {
    sendError(res, err);
  }
});

designsRouter.delete("/:id", async (req, res) => {
  try {
    res.json(await deleteDesign(req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});
