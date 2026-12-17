export interface GenerativeTextSegment {
  kind: "text";
  text: string;
}

export interface GenerativeUiSegment {
  kind: "ui";
  code: string;
  /** False while the closing fence has not arrived yet: the program is still streaming. */
  closed: boolean;
}

export type GenerativeSegment = GenerativeTextSegment | GenerativeUiSegment;

/** A fence line: three backticks or tildes, an optional language tag, then optional code. */
const FENCE_LINE = /^(\s*)(```|~~~)[ \t]*([\w-]*)[ \t]*(.*)$/;
/** An opening fence that starts after prose on the same line. */
const INLINE_OPEN = /(```|~~~)[ \t]*(openui-lang|openui)\b/i;
/** A tag that is still arriving, e.g. "```openui-l" as the newest line of a stream. */
const PARTIAL_TAG = /^\s*(```|~~~)[ \t]*openui[\w-]*[ \t]*$/i;
const ROOT_STATEMENT = /^\s*root\s*=/m;

const UI_TAGS = new Set(["openui-lang", "openui"]);

/**
 * Splits an assistant message into prose and OpenUI Lang programs, the way the chat renders it.
 *
 * A fenced block tagged `openui-lang` (or `openui`) is a program. An untagged block counts as
 * one only when it holds a `root =` statement, which recovers a program whose language tag the
 * model forgot without turning ordinary code blocks into UI. Everything else stays prose.
 *
 * While a message streams the closing fence has not arrived: the last program comes back with
 * `closed: false` and the renderer keeps parsing it as it grows.
 */
export function splitGenerativeSegments(text: string): GenerativeSegment[] {
  const source = text.replace(/\r\n?/g, "\n");
  if (!source.trim()) return [];

  const segments: GenerativeSegment[] = [];
  let prose: string[] = [];

  const flushProse = () => {
    const joined = prose.join("\n");
    prose = [];
    if (joined.trim()) segments.push({ kind: "text", text: joined });
  };

  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    const last = index === lines.length - 1;

    if (last && PARTIAL_TAG.test(line)) {
      // The tag is still arriving: hold the half-written fence back instead of showing it.
      flushProse();
      segments.push({ kind: "ui", code: "", closed: false });
      continue;
    }

    const inline = INLINE_OPEN.exec(line);
    if (inline && inline.index > 0) {
      // "Here is your page: ```openui-lang root = …" — prose, then a program on the same line.
      prose.push(line.slice(0, inline.index).trimEnd());
      const rest = line.slice(inline.index + inline[0].length).trim();
      const { code, closed, next } = readFence(lines, index, rest, inline[1] ?? "```");
      flushProse();
      segments.push({ kind: "ui", code, closed });
      index = next;
      continue;
    }

    const fence = FENCE_LINE.exec(line);
    if (!fence) {
      if (last && /^\s*`{1,2}\s*$/.test(line)) continue;
      prose.push(line);
      continue;
    }

    const marker = fence[2] ?? "```";
    const tag = (fence[3] ?? "").toLowerCase();
    const { code, closed, next } = readFence(lines, index, fence[4] ?? "", marker);
    index = next;

    if (UI_TAGS.has(tag) || (!tag && ROOT_STATEMENT.test(code))) {
      flushProse();
      segments.push({ kind: "ui", code, closed });
      continue;
    }
    // Not a program: keep the fence so it renders as a code block.
    prose.push(`${marker}${tag}`, ...code.split("\n"), ...(closed ? [marker] : []));
  }

  flushProse();
  return mergeProse(segments);
}

function readFence(
  lines: string[],
  openIndex: number,
  firstLine: string,
  marker: string,
): { code: string; closed: boolean; next: number } {
  const body: string[] = [];
  if (firstLine.trim()) body.push(firstLine.trim());

  for (let index = openIndex + 1; index < lines.length; index += 1) {
    const candidate = lines[index] ?? "";
    if (candidate.trimStart().startsWith(marker)) {
      const rest = candidate.trimStart().slice(marker.length).trim();
      if (rest) body.push(rest);
      return { code: body.join("\n").trim(), closed: true, next: index };
    }
    body.push(candidate);
  }
  return { code: body.join("\n").trim(), closed: false, next: lines.length };
}

function mergeProse(segments: GenerativeSegment[]): GenerativeSegment[] {
  const out: GenerativeSegment[] = [];
  for (const segment of segments) {
    const previous = out[out.length - 1];
    if (segment.kind === "text" && previous?.kind === "text") {
      previous.text = `${previous.text}\n${segment.text}`;
      continue;
    }
    out.push(segment);
  }
  return out;
}

/** True when the message holds at least one program with code in it. */
export function hasGenerativeUi(text: string): boolean {
  return splitGenerativeSegments(text).some((segment) => segment.kind === "ui" && segment.code.length > 0);
}
