/** Size-capped log files and a tail/follow reader for `daemon logs`. */

import { appendFileSync, existsSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync, closeSync } from "node:fs";

export class RotatingLog {
  constructor(
    readonly file: string,
    private readonly maxBytes = 5 * 1024 * 1024,
    private readonly keep = 4,
  ) {}

  write(chunk: string): void {
    if (!chunk) return;
    try {
      appendFileSync(this.file, chunk);
      if (statSync(this.file).size > this.maxBytes) this.rotate();
    } catch {
      // A full disk or a removed directory must never take the supervisor down.
    }
  }

  rotate(): void {
    try {
      for (let index = this.keep - 1; index >= 1; index -= 1) {
        const from = `${this.file}.${index}`;
        if (!existsSync(from)) continue;
        const to = `${this.file}.${index + 1}`;
        rmSync(to, { force: true });
        renameSync(from, to);
      }
      rmSync(`${this.file}.1`, { force: true });
      renameSync(this.file, `${this.file}.1`);
      writeFileSync(this.file, "");
    } catch {
      // Rotation is best effort; the next write retries.
    }
  }
}

export function tailFile(file: string, lines = 80): string {
  if (!existsSync(file)) return "";
  try {
    const text = readFileSync(file);
    const parts = text.split(/\r?\n/);
    if (parts.length && parts[parts.length - 1] === "") parts.pop();
    return parts.slice(Math.max(0, parts.length - lines)).join("\n");
  } catch {
    return "";
  }
}

function readFileSync(file: string): string {
  const size = statSync(file).size;
  if (size === 0) return "";
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(size);
    readSync(fd, buffer, 0, size, 0);
    return buffer.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Stream appended bytes of a log file. Survives rotation and truncation by resetting the offset
 * whenever the file shrinks.
 */
export function followFile(file: string, onText: (text: string) => void, intervalMs = 400): () => void {
  let offset = existsSync(file) ? statSync(file).size : 0;
  const timer = setInterval(() => {
    try {
      if (!existsSync(file)) {
        offset = 0;
        return;
      }
      const size = statSync(file).size;
      if (size < offset) offset = 0;
      if (size === offset) return;
      const fd = openSync(file, "r");
      try {
        const buffer = Buffer.allocUnsafe(size - offset);
        readSync(fd, buffer, 0, buffer.length, offset);
        offset = size;
        onText(buffer.toString("utf8"));
      } finally {
        closeSync(fd);
      }
    } catch {
      // Keep following; a transient read error is not fatal.
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
