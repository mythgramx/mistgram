import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

const marked = new Marked({
  gfm: true,
  // GitHub READMEs treat single newlines as soft spaces, not <br>.
  breaks: false,
  pedantic: false,
});

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

/** Real TLDs we are willing to autolink when the protocol is omitted. */
const BARE_URL_TLDS = new Set(
  (
    "com org net edu gov mil int io dev app ai co me gg tv xyz info biz us uk ca de fr es it " +
    "nl se no fi dk ch at be ie pt cz ru ua tr in cn jp kr au nz br mx ar cl za il ae sa sg hk " +
    "tw id my th vn ph tech cloud site online store blog page link live news world today design " +
    "studio agency digital media network systems software tools works space zone run email social " +
    "community foundation academy school institute art shop wiki game games group company solutions " +
    "services support help guide directory market finance bank insurance law legal health care clinic " +
    "doctor dental fitness training courses education university college science engineering computer " +
    "technology code codes developer developers host hosting server servers data database analytics " +
    "api sdk music movie video photo photos pics image images audio radio fm stream download upload " +
    "file files docs doc press review reviews forum chat travel hotel flights tickets events party " +
    "wedding family home house property realestate land farm garden pets food restaurant cafe bar pub " +
    "beer wine coffee pizza recipes cooking kitchen fashion style beauty hair makeup jewelry shoes " +
    "clothing shopping sale deals discount coupon gift gifts toys kids life love date funeral church " +
    "temple faith religion bible quran prayer meditation yoga spa wellness medical hospital pharmacy " +
    "drug vision eye hearing therapy counseling psychology mental gym sport sports football soccer " +
    "basketball baseball hockey tennis golf cricket rugby racing motorsport auto car cars bike " +
    "motorcycle boat yacht plane aviation tours cruise camping outdoor fishing hunting agriculture " +
    "energy solar wind oil gas mining construction architecture manufacturing industrial logistics " +
    "shipping transport taxi ride delivery courier mail post storage moving cleaning repair " +
    "maintenance security protection invest trading stocks forex crypto bitcoin ethereum blockchain " +
    "nft web3 dao defi metaverse vr ar gaming esports streaming podcast podcasts film films cinema " +
    "theater photography animation graphics publishing books library certification exam test quiz " +
    "tutor teacher student research lab labs experiment ml bot bots chatbot assistant agent agents " +
    "copilot gpt llm model models prompt prompts token tokens embedding embeddings vector vectors " +
    "search index indexes query queries cache queue logs monitoring observability tracing metrics " +
    "alerts incident oncall devops cicd pipeline pipelines deploy deployment release releases " +
    "version versions changelog roadmap issue issues bug bugs feature features request requests pr " +
    "pull merge commit commits branch branches repo repos repository repositories git source open " +
    "opensource license licenses contributing contributors maintainers sponsor sponsors donate " +
    "donation fund funding grant grants scholarship scholarships papers publications conference " +
    "conferences meetup meetups hackathon hackathons competition competitions award awards prize " +
    "prizes contest contests challenge challenges leaderboard ranking rankings score scores stats " +
    "statistics trending popular latest archive archives history timeline feed feeds rss atom " +
    "sitemap robots humans manifest favicon icon icons logo logos brand branding kit assets fonts"
  ).split(" "),
);

/** Extensions that look like a TLD but are almost always filenames. */
const FILENAME_EXTENSIONS = new Set(
  (
    "md mdx rs cc cpp hpp c h pl sh bash zsh fish so dylib dll py pyc pyo pm rb php go ts tsx js jsx " +
    "mjs cjs json jsonc json5 html htm xhtml css scss sass less styl xml xsl yaml yml toml ini cfg " +
    "conf env lock txt text log csv tsv pdf doc docx xls xlsx ppt pptx png jpg jpeg gif webp svg " +
    "ico bmp tif tiff avif heic mp3 mp4 mov avi mkv wav flac ogg webm zip gz tgz tar bz2 xz zst " +
    "rar 7z exe bin iso dmg deb rpm apk ipa jar war class sql db sqlite sqlite3 dat data bak tmp " +
    "swp swo old new one map min"
  ).split(" "),
);

const BARE_URL_PATTERN = /^((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{2,5})?(?:\/[^\s<>\[\]{}]*)?)/i;

/** Autolink bare domains such as `github.com/foo` while leaving filenames alone. */
const bareUrlExtension = {
  name: "bareUrl",
  level: "inline" as const,
  start(src: string) {
    const match = /(?:^|[\s(])([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i.exec(src);
    return match ? match.index + match[0].length - match[1].length : undefined;
  },
  tokenizer(src: string) {
    const match = BARE_URL_PATTERN.exec(src);
    if (!match) return undefined;
    let raw = match[1];
    const trailing = /[.,;:!?)\]}]+$/.exec(raw);
    if (trailing) raw = raw.slice(0, -trailing[0].length);
    const host = raw.split(/[/:]/)[0].toLowerCase();
    const labels = host.split(".");
    if (labels.length < 2) return undefined;
    const tld = labels[labels.length - 1];
    if (!BARE_URL_TLDS.has(tld) || FILENAME_EXTENSIONS.has(tld)) return undefined;
    return {
      type: "link",
      raw,
      href: `https://${raw}`,
      title: null,
      tokens: [{ type: "text", raw, text: raw }],
    };
  },
};

marked.use({
  extensions: [bareUrlExtension],
  renderer: {
    code({ text, lang }) {
      const language = (lang ?? "").split(/\s+/)[0];
      let body: string;
      let resolved = language;
      if (language && hljs.getLanguage(language)) {
        try {
          body = hljs.highlight(text, { language, ignoreIllegals: true }).value;
        } catch {
          body = escapeHtml(text);
        }
      } else {
        const auto = language ? null : hljs.highlightAuto(text);
        resolved = auto?.language ?? "";
        body = auto ? auto.value : escapeHtml(text);
      }
      const label = escapeHtml(resolved || "text");
      return `<div class="code-block"><div class="code-head"><span class="code-lang">${label}</span><button type="button" class="code-copy" data-copy-code aria-label="Copy code">Copy</button></div><pre><code class="hljs${resolved ? ` language-${resolved}` : ""}">${body}</code></pre></div>`;
    },
    heading({ tokens, depth }) {
      const text = this.parser.parseInline(tokens);
      const raw = tokens.map((t) => ("raw" in t ? t.raw : "")).join("");
      const id = slugify(raw || text.replace(/<[^>]+>/g, ""));
      return `<h${depth} id="${id}"><a class="heading-anchor" href="#${id}" aria-hidden="true">#</a>${text}</h${depth}>`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safe = String(href ?? "");
      const external = /^https?:/i.test(safe);
      const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${escapeHtml(safe)}"${title ? ` title="${escapeHtml(title)}"` : ""}${attrs}>${text}</a>`;
    },
    image({ href, title, text }) {
      return `<img src="${escapeHtml(String(href ?? ""))}" alt="${escapeHtml(text ?? "")}"${title ? ` title="${escapeHtml(title)}"` : ""} loading="lazy" decoding="async" />`;
    },
    checkbox({ checked }) {
      return `<input type="checkbox" disabled${checked ? " checked" : ""} />`;
    },
    listitem({ tokens, task }) {
      const body = this.parser.parse(tokens);
      return task ? `<li class="task-list-item">${body}</li>\n` : `<li>${body}</li>\n`;
    },
  },
});

const cache = new Map<string, string>();
const CACHE_LIMIT = 600;

/** Word timings for the block currently being streamed, so older words can settle. */
export interface StreamTiming {
  block: string;
  times: number[];
}

const STREAM_WINDOW = 28;
const STREAM_HOT_WORDS = 2;

function streamTextNodes(doc: Document): Text[] {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement;
      if (!parent || parent.closest("pre, code, script, style, .code-head")) return NodeFilter.FILTER_REJECT;
      return (node.nodeValue ?? "").trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    nodes.push(current as Text);
    current = walker.nextNode();
  }
  return nodes;
}

/**
 * Wrap the newest words of the streaming block in animated spans and append a caret.
 * Each word keeps the time it first appeared so it can fade back to plain text instead of
 * restarting its animation on every token.
 */
export function decorateStreamingBlock(html: string, blockText: string, timing: StreamTiming, now: number): string {
  if (!html.trim()) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const nodes = streamTextNodes(doc);
  if (!nodes.length) return html;

  let total = 0;
  for (const node of nodes) total += (node.nodeValue ?? "").match(/\S+/g)?.length ?? 0;
  if (!total) return html;

  if (!blockText.startsWith(timing.block)) timing.times = [];
  for (let index = timing.times.length; index < total; index++) timing.times[index] = now;
  timing.times.length = total;
  timing.block = blockText;

  const windowStart = Math.max(0, total - STREAM_WINDOW);
  const hotStart = Math.max(0, total - STREAM_HOT_WORDS);
  let wordIndex = 0;
  let lastWord: HTMLSpanElement | null = null;

  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    const matches = [...text.matchAll(/\S+/g)];
    if (!matches.length) continue;
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    for (const match of matches) {
      const start = match.index ?? 0;
      if (start > cursor) fragment.appendChild(doc.createTextNode(text.slice(cursor, start)));
      const word = match[0];
      const index = wordIndex++;
      if (index >= windowStart) {
        const span = doc.createElement("span");
        span.className = "stream-word";
        if (index >= hotStart) span.classList.add("stream-word--hot");
        const elapsed = Math.max(0, now - (timing.times[index] ?? now));
        span.style.setProperty("--stream-delay", `-${elapsed}ms`);
        span.textContent = word;
        fragment.appendChild(span);
        lastWord = span;
      } else {
        fragment.appendChild(doc.createTextNode(word));
      }
      cursor = start + word.length;
    }
    if (cursor < text.length) fragment.appendChild(doc.createTextNode(text.slice(cursor)));
    node.parentNode?.replaceChild(fragment, node);
  }

  if (lastWord) {
    const caret = doc.createElement("span");
    caret.className = "stream-caret";
    caret.setAttribute("aria-hidden", "true");
    const tail = doc.createElement("span");
    tail.className = "stream-tail";
    lastWord.parentNode?.insertBefore(tail, lastWord);
    tail.appendChild(lastWord);
    tail.appendChild(caret);
  }

  return doc.body.innerHTML;
}

/** Render one markdown block to sanitized HTML, memoized by source. */
export function renderBlock(block: string): string {
  const hit = cache.get(block);
  if (hit !== undefined) return hit;
  let html = "";
  try {
    html = marked.parse(block, { async: false }) as string;
  } catch {
    html = `<p>${escapeHtml(block)}</p>`;
  }
  const clean = DOMPurify.sanitize(html, {
    ADD_ATTR: [
      "target",
      "rel",
      "loading",
      "decoding",
      "checked",
      "disabled",
      "id",
      "align",
      "open",
      "start",
      "data-copy-code",
    ],
    ADD_TAGS: ["input", "details", "summary"],
    FORBID_TAGS: ["style", "script", "iframe"],
    FORBID_ATTR: ["onerror", "onload", "onclick"],
  });
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(block, clean);
  return clean;
}

/**
 * Split markdown into stable blocks so only the tail is re-rendered while streaming.
 * Blank lines end a block unless a fenced code block is open or a list/quote/table continues.
 */
export function splitBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  let fenceMarker = "";

  const isContinuation = (line: string) => /^\s*([-*+]\s|\d+\.\s|>|\||\s{2,}\S)/.test(line);

  const flush = () => {
    if (current.length) {
      blocks.push(current.join("\n"));
      current = [];
    }
  };

  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1][0];
      } else if (fence[1][0] === fenceMarker) {
        inFence = false;
      }
      current.push(line);
      continue;
    }
    if (inFence) {
      current.push(line);
      continue;
    }
    if (line.trim() === "") {
      const next = lines.slice(i + 1).find((l) => l.trim() !== "") ?? "";
      const prev = current[current.length - 1] ?? "";
      if (current.length && isContinuation(prev) && isContinuation(next)) {
        current.push(line);
        continue;
      }
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return blocks;
}
