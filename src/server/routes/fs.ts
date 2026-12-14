import { Router } from "express";
import { readdir, stat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { datadir } from "../../datadir/index.ts";
import { repo } from "../../db/repo.ts";
import { isIgnoredDir } from "../../util/fs.ts";

export const fsRouter = Router();

async function defaultWorkspace(): Promise<string> {
  return (await repo.getSetting("default_workspace")) ?? datadir.defaultWorkspace;
}

/** Folder picker: directories only, with absolute paths. */
fsRouter.get("/list", async (req, res, next) => {
  try {
    const requested = typeof req.query.path === "string" && req.query.path.trim() ? req.query.path.trim() : await defaultWorkspace();
    if (!isAbsolute(requested)) return res.status(400).json({ error: "path must be absolute" });
    const path = resolve(requested);
    const info = await stat(path).catch(() => null);
    if (!info?.isDirectory()) return res.status(404).json({ error: `Directory not found: ${path}` });

    const entries = await readdir(path, { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !isIgnoredDir(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 500)
      .map((e) => ({ name: e.name, path: join(path, e.name) }));

    res.json({
      path,
      parent: dirname(path) === path ? null : dirname(path),
      dirs,
      home: homedir(),
      root: datadir.root,
      defaultWorkspace: await defaultWorkspace(),
    });
  } catch (err) {
    next(err);
  }
});

fsRouter.post("/mkdir", async (req, res, next) => {
  try {
    const { path, name } = req.body ?? {};
    if (typeof path !== "string" || !isAbsolute(path)) return res.status(400).json({ error: "path must be absolute" });
    if (typeof name !== "string" || !name.trim() || /[\\/]/.test(name)) return res.status(400).json({ error: "invalid folder name" });
    const target = join(resolve(path), name.trim());
    await mkdir(target, { recursive: true });
    res.json({ ok: true, path: target });
  } catch (err) {
    next(err);
  }
});

fsRouter.post("/default", async (req, res, next) => {
  try {
    const { path } = req.body ?? {};
    if (typeof path !== "string" || !isAbsolute(path)) return res.status(400).json({ error: "path must be absolute" });
    const info = await stat(path).catch(() => null);
    if (!info?.isDirectory()) return res.status(404).json({ error: `Directory not found: ${path}` });
    await repo.setSetting("default_workspace", path);
    res.json({ ok: true, defaultWorkspace: path });
  } catch (err) {
    next(err);
  }
});
