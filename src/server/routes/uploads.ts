import { Router } from "express";
import busboy from "busboy";
import { createWriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { datadir } from "../../datadir/index.ts";
import { newId } from "../../util/ids.ts";
import { repo } from "../../db/repo.ts";

export const uploadsRouter = Router();

/**
 * Multipart upload into `.mistgram/uploads/<session>/`. File and folder drops are supported:
 * browsers send a relative path in the filename field, which is preserved safely.
 */
uploadsRouter.post("/", async (req, res, next) => {
  try {
    const sessionId = typeof req.query.session === "string" ? req.query.session : "unsorted";
    const targetDir = join(datadir.uploads, sessionId.replace(/[^a-z0-9_-]/gi, ""));
    await mkdir(targetDir, { recursive: true });

    const attachments: {
      id: string;
      name: string;
      path: string;
      size: number;
      mime?: string;
      isDirectory?: boolean;
    }[] = [];

    const bb = busboy({ headers: req.headers, preservePath: true, limits: { files: 200, fileSize: 512 * 1024 * 1024 } });
    const writes: Promise<void>[] = [];

    bb.on("file", (_field, stream, info) => {
      const relative = String(info.filename || "file").replace(/\\/g, "/");
      const parts = relative.split("/").filter((p) => p && p !== "." && p !== "..");
      const safeRel = parts.join("/") || `upload_${Date.now()}`;
      const dest = join(targetDir, safeRel);
      const write = (async () => {
        await mkdir(dirname(dest), { recursive: true });
        await pipeline(stream, createWriteStream(dest));
        const size = (await stat(dest)).size;
        attachments.push({
          id: newId("up"),
          name: basename(dest),
          path: dest,
          size,
          mime: info.mimeType,
        });
      })();
      writes.push(write);
    });

    bb.on("close", async () => {
      try {
        await Promise.all(writes);
        for (const a of attachments) {
          await repo.exec(
            "INSERT OR REPLACE INTO uploads(id, session_id, path, name, size, mime, created_at) VALUES (?,?,?,?,?,?,?)",
            [a.id, sessionId, a.path, a.name, a.size, a.mime ?? null, Date.now()],
          );
        }
        res.json({ attachments, directory: resolve(targetDir) });
      } catch (err) {
        next(err);
      }
    });
    bb.on("error", next);
    req.pipe(bb);
  } catch (err) {
    next(err);
  }
});
