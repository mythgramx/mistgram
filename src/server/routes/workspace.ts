import { Router } from "express";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { datadir } from "../../datadir/index.ts";
import { repo } from "../../db/repo.ts";
import { isIgnoredDir, looksBinary } from "../../util/fs.ts";
import { isInside } from "../../util/store.ts";

export const workspaceRouter = Router();
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

async function workspaceRoot(requested?: unknown): Promise<string> {
  if (typeof requested === "string" && isAbsolute(requested)) {
    const info = await stat(requested).catch(() => null);
    if (info?.isDirectory()) return resolve(requested);
  }
  return (await repo.getSetting("default_workspace")) ?? datadir.defaultWorkspace;
}

function resolveInside(root: string, requested: string): string {
  const target = resolve(requested);
  if (!isInside(root, target)) throw new Error("path is outside the workspace");
  return target;
}

workspaceRouter.get("/list", async (req, res, next) => {
  try {
    const root = await workspaceRoot(req.query.root);
    const requested = typeof req.query.path === "string" && req.query.path.trim() ? req.query.path : root;
    if (!isAbsolute(requested)) return res.status(400).json({ error: "path must be absolute" });
    const target = resolveInside(root, requested);
    const info = await stat(target).catch(() => null);
    if (!info?.isDirectory()) return res.status(404).json({ error: `Directory not found: ${target}` });

    const entries = await readdir(target, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || isIgnoredDir(entry.name)) continue;
      const path = join(target, entry.name);
      const entryInfo = await stat(path).catch(() => null);
      if (!entryInfo) continue;
      items.push({
        name: entry.name,
        path,
        type: entryInfo.isDirectory() ? "directory" : "file",
        size: entryInfo.size,
      });
    }
    items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));

    res.json({
      path: target,
      root,
      parent: target === root ? null : dirname(target),
      entries: items.slice(0, 1000),
    });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.get("/file", async (req, res, next) => {
  try {
    const root = await workspaceRoot(req.query.root);
    const requested = typeof req.query.path === "string" ? req.query.path : "";
    if (!isAbsolute(requested)) return res.status(400).json({ error: "path must be absolute" });
    const target = resolveInside(root, requested);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) return res.status(404).json({ error: `File not found: ${target}` });
    const buffer = await readFile(target);
    if (looksBinary(buffer)) {
      res.json({ path: target, name: basename(target), binary: true, size: info.size, content: "" });
      return;
    }
    const truncated = buffer.length > MAX_PREVIEW_BYTES;
    res.json({
      path: target,
      name: basename(target),
      binary: false,
      size: info.size,
      truncated,
      content: buffer.subarray(0, MAX_PREVIEW_BYTES).toString("utf8"),
    });
  } catch (err) {
    next(err);
  }
});

workspaceRouter.get("/download", async (req, res, next) => {
  try {
    const root = await workspaceRoot(req.query.root);
    const requested = typeof req.query.path === "string" ? req.query.path : "";
    if (!isAbsolute(requested)) return res.status(400).json({ error: "path must be absolute" });
    const target = resolveInside(root, requested);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) return res.status(404).json({ error: `File not found: ${target}` });
    res.download(target, basename(target), { dotfiles: "allow" });
  } catch (err) {
    next(err);
  }
});
