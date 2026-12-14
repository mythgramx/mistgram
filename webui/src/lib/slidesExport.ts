import html2canvas from "html2canvas";
import JSZip from "jszip";
import pptxgen from "pptxgenjs";
import type { SlideDownloadFormat, SlideProject } from "./types.ts";

export interface ExportProgress {
  current: number;
  total: number;
  label: string;
}

const SLIDE_WIDTH = 1280;
const SLIDE_HEIGHT = 720;

function waitForLoad(frame: HTMLIFrameElement, timeoutMs = 20_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("Timed out while loading a slide.")), timeoutMs);
    frame.addEventListener(
      "load",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    frame.addEventListener(
      "error",
      () => {
        window.clearTimeout(timer);
        reject(new Error("Could not load a slide."));
      },
      { once: true },
    );
  });
}

async function captureSlide(url: string, format: "png" | "jpg"): Promise<string> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${SLIDE_WIDTH}px;height:${SLIDE_HEIGHT}px;border:0;background:#fff;`;
  frame.width = String(SLIDE_WIDTH);
  frame.height = String(SLIDE_HEIGHT);
  frame.src = url;
  const loaded = waitForLoad(frame);
  document.body.appendChild(frame);
  try {
    await loaded;
    const doc = frame.contentDocument;
    if (!doc?.body) throw new Error("Slide document is not accessible.");
    doc.documentElement.style.width = `${SLIDE_WIDTH}px`;
    doc.documentElement.style.height = `${SLIDE_HEIGHT}px`;
    doc.body.style.margin = doc.body.style.margin || "0";
    await doc.fonts?.ready?.catch?.(() => {});
    await new Promise((resolve) => window.setTimeout(resolve, 220));
    const canvas = await html2canvas(doc.body, {
      width: SLIDE_WIDTH,
      height: SLIDE_HEIGHT,
      windowWidth: SLIDE_WIDTH,
      windowHeight: SLIDE_HEIGHT,
      backgroundColor: "#ffffff",
      scale: 1,
      logging: false,
      useCORS: true,
    });
    return canvas.toDataURL(format === "jpg" ? "image/jpeg" : "image/png", 0.92);
  } finally {
    frame.remove();
  }
}

function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim() || "slides";
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function exportSlidesZip(
  project: SlideProject,
  format: SlideDownloadFormat,
  onProgress?: (progress: ExportProgress) => void,
): Promise<void> {
  if (!project.slides.length) throw new Error("This slide project has no slides.");
  const images: string[] = [];
  for (const [index, slide] of project.slides.entries()) {
    onProgress?.({
      current: index + 1,
      total: project.slides.length,
      label: `Rendering slide ${index + 1} of ${project.slides.length}`,
    });
    images.push(
      await captureSlide(
        `/api/slides/${encodeURIComponent(project.id)}/${encodeURIComponent(slide.id)}/raw`,
        format === "jpg" ? "jpg" : "png",
      ),
    );
  }

  const zip = new JSZip();
  const base = safeName(project.name);
  onProgress?.({ current: project.slides.length, total: project.slides.length, label: "Packing download" });

  if (format === "pptx") {
    const pptx = new pptxgen();
    pptx.layout = "LAYOUT_16x9";
    for (const image of images) {
      const slide = pptx.addSlide();
      slide.addImage({ data: image, x: 0, y: 0, w: 10, h: 5.625 });
    }
    const blob = (await pptx.write({ outputType: "blob" })) as Blob;
    zip.file(`${base}.pptx`, blob);
  } else {
    const extension = format === "jpg" ? "jpg" : "png";
    images.forEach((image, index) => {
      const data = image.split(",")[1] ?? "";
      zip.file(`${base}-slide-${String(index + 1).padStart(2, "0")}.${extension}`, data, { base64: true });
    });
  }

  const archive = await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
  triggerDownload(archive, `${base}-${format}.zip`);
}
