import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { createWorker } from "tesseract.js";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";

export const schema = z.object({
  image_source: z
    .string()
    .min(1)
    .describe("Publicly accessible HTTP/HTTPS image URL, or an absolute local file path."),
});

let workerPromise: Promise<any> | null = null;

async function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker("eng").catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export const fetchTextFromImage = defineTool({
  name: "fetch_text_from_image",
  description:
    "Extract and read text (OCR) from an image. Provide a publicly accessible HTTP/HTTPS image URL or an absolute local file path. Use this for screenshots, scanned documents, photographs, receipts, signs or handwritten notes. Returns the recognized text.",
  schema,
  readOnly: true,
  async execute(args) {
    const src = args.image_source.trim();
    let input: Buffer | string;
    if (/^https?:\/\//i.test(src)) {
      const res = await fetch(src, { signal: AbortSignal.timeout(60_000) }).catch((err) => {
        throw new Error(`Failed to fetch image: ${(err as Error).message}`);
      });
      if (!res.ok) return fail(`Failed to fetch image: HTTP ${res.status} ${src}`);
      input = Buffer.from(await res.arrayBuffer());
    } else {
      const path = requireAbsolute(src, "image_source");
      const info = await stat(path).catch(() => null);
      if (!info) return fail(`Image not found: ${path}`);
      input = await readFile(path);
    }

    const worker = await getWorker();
    const result = await worker.recognize(input);
    const text = (result?.data?.text ?? "").trim();
    if (!text) return ok(`No text was detected in ${src}.`);
    return ok(`Text extracted from ${src} (confidence ${Math.round(result?.data?.confidence ?? 0)}%):\n\n${text}`);
  },
});
