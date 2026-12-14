import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";

export const schema = z.object({
  file_path: z
    .string()
    .min(1)
    .describe("Absolute path to a local image, or a live image URL such as https://example.com/image.png"),
});

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif",
  ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif",
};
const MAX_BYTES = 8 * 1024 * 1024;

export const readImage = defineTool({
  name: "read_image",
  description:
    "Read an image from the local filesystem (absolute path) or from a live URL. The image is attached to the conversation as a vision input so you can analyze it in your next step (describe content, OCR, inspect a UI screenshot, compare images). Supported: .jpg, .jpeg, .png, .gif, .webp, .heic, .heif. Only works with models that accept image inputs.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    if (ctx.model.vision === false) {
      return fail("The selected model does not support image inputs, so read_image cannot be used. Ask the user to switch to a vision-capable model.");
    }
    const src = args.file_path.trim();
    let bytes: Buffer;
    let mime: string;
    let label: string;

    if (/^https?:\/\//i.test(src)) {
      const res = await fetch(src, { signal: ctx.signal }).catch((err) => {
        throw new Error(`Failed to fetch image: ${(err as Error).message}`);
      });
      if (!res.ok) return fail(`Failed to fetch image: HTTP ${res.status} ${src}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) return fail(`Image is too large (${buf.length} bytes, max ${MAX_BYTES}).`);
      mime = res.headers.get("content-type")?.split(";")[0] ?? "image/png";
      if (!mime.startsWith("image/")) return fail(`URL did not return an image (content-type: ${mime})`);
      bytes = buf;
      label = src;
    } else {
      const path = requireAbsolute(src, "file_path");
      const info = await stat(path).catch(() => null);
      if (!info) return fail(`Image not found: ${path}`);
      if (info.size > MAX_BYTES) return fail(`Image is too large (${info.size} bytes, max ${MAX_BYTES}).`);
      mime = MIME[extname(path).toLowerCase()] ?? "image/png";
      bytes = await readFile(path);
      label = path;
    }

    const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
    ctx.onImages?.([dataUrl]);
    return { output: `Attached image ${label} (${mime}, ${bytes.length} bytes) as a vision input. Analyze it in your next step.`, images: [dataUrl] };
  },
});
