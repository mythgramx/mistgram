import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { Jimp } from "jimp";
import jsQR from "jsqr";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";

export const schema = z.object({
  image_path: z.string().min(1).describe("Absolute path to the image file containing the QR code."),
});

export const scanQrCode = defineTool({
  name: "scan_qr_code",
  description:
    "Scan and decode QR codes from an image file. Provide the absolute path to the image containing the QR code; the decoded QR payload is returned.",
  schema,
  readOnly: true,
  async execute(args) {
    const path = requireAbsolute(args.image_path, "image_path");
    const info = await stat(path).catch(() => null);
    if (!info) return fail(`Image not found: ${path}`);
    if (info.size > 30 * 1024 * 1024) return fail("Image is too large to scan (max 30 MB).");

    const buf = await readFile(path);
    const image = await Jimp.read(buf).catch((err: Error) => {
      throw new Error(`Could not decode image ${path}: ${err.message}`);
    });
    const { data, width, height } = image.bitmap;
    const result = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height);
    if (!result?.data) return fail(`No QR code found in ${path}`);
    return ok(`QR code decoded from ${path}:\n${result.data}`);
  },
});
