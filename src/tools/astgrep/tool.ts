import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import fg from "fast-glob";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute, looksBinary } from "../../util/fs.ts";

export const schema = z.object({
  pattern: z.string().min(1).describe("AST pattern, e.g. 'function $NAME($ARGS) { $BODY }' or 'class $CLASS extends $PARENT'."),
  path: z.string().optional().describe("Absolute directory to search within. Defaults to the session workspace."),
  include: z.string().optional().describe("Glob to filter files, e.g. '*.ts'."),
  language: z.string().optional().describe("Language, e.g. 'javascript', 'typescript', 'python'. Auto-detected from file extensions when omitted."),
});

const LANG_BY_EXT: Record<string, string> = {
  ".ts": "typescript", ".mts": "typescript", ".cts": "typescript", ".tsx": "tsx",
  ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
  ".html": "html", ".htm": "html", ".css": "css", ".scss": "css", ".less": "css",
  ".py": "python", ".pyi": "python", ".go": "go", ".rs": "rust", ".java": "java", ".kt": "kotlin",
  ".rb": "ruby", ".php": "php", ".cs": "csharp", ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp",
  ".hpp": "cpp", ".swift": "swift", ".scala": "scala", ".lua": "lua", ".ex": "elixir", ".exs": "elixir",
};

const LANG_GLOBS: Record<string, string[]> = {
  typescript: ["**/*.ts", "**/*.mts", "**/*.cts"],
  tsx: ["**/*.tsx"],
  javascript: ["**/*.js", "**/*.mjs", "**/*.cjs", "**/*.jsx"],
  html: ["**/*.html", "**/*.htm"],
  css: ["**/*.css", "**/*.scss", "**/*.less"],
  python: ["**/*.py"],
  go: ["**/*.go"],
  rust: ["**/*.rs"],
  java: ["**/*.java"],
  kotlin: ["**/*.kt"],
  ruby: ["**/*.rb"],
  php: ["**/*.php"],
  csharp: ["**/*.cs"],
  c: ["**/*.c", "**/*.h"],
  cpp: ["**/*.cpp", "**/*.cc", "**/*.hpp"],
  swift: ["**/*.swift"],
  scala: ["**/*.scala"],
  lua: ["**/*.lua"],
  elixir: ["**/*.ex", "**/*.exs"],
};

const IGNORES = ["**/node_modules/**", "**/.git/**", "**/dist/**", "**/build/**", "**/.mistgram/**", "**/.mythgram/**"];

/** Convert an ast-grep pattern into a tolerant regex for languages without a native parser here. */
function patternToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withWildcards = escaped.replace(/\\\$[A-Z][A-Z0-9_]*/g, "[\\s\\S]*?").replace(/\\\$/g, "\\$");
  const flexible = withWildcards.replace(/\\\(/g, "\\s*\\(").replace(/\\\)/g, "\\s*\\)").replace(/\\\{/g, "\\s*\\{").replace(/\\\}/g, "\\s*\\}").replace(/\s+/g, "\\s*");
  return new RegExp(flexible, "m");
}

export const astgrep = defineTool({
  name: "astgrep",
  description:
    "Search code files using structural AST patterns with $UPPERCASE wildcards. Use this whenever you want to search for code structure (functions, classes, imports). Wildcards capture parts: 'function $NAME($ARGS) { $BODY }', 'import $MODULE from \"$PATH\"'. Native AST parsing is used for JavaScript, TypeScript, TSX, HTML and CSS; other languages use a structural regex fallback. Returns file paths, line numbers and matched code.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const root = args.path ? requireAbsolute(args.path, "path") : ctx.workspace;
    const info = await stat(root).catch(() => null);
    if (!info) return fail(`Path not found: ${root}`);

    const files = await fg(args.include ?? (args.language ? (LANG_GLOBS[args.language.toLowerCase()] ?? ["**/*"]) : ["**/*"]), {
      cwd: root,
      absolute: true,
      onlyFiles: true,
      dot: false,
      followSymbolicLinks: false,
      ignore: IGNORES,
    });
    if (!files.length) return ok(`No files matched in ${root}`);

    let astgrep: any = null;
    try {
      astgrep = await import("@ast-grep/napi");
    } catch {}

    const results: string[] = [];
    const MAX = 50;

    const nativeLang = (file: string): string | null => {
      if (!astgrep) return null;
      const ext = file.slice(file.lastIndexOf(".")).toLowerCase();
      const lang = (args.language ?? LANG_BY_EXT[ext] ?? "").toLowerCase();
      const map: Record<string, string> = { typescript: "TypeScript", tsx: "Tsx", javascript: "JavaScript", html: "Html", css: "Css" };
      const key = map[lang];
      return key && astgrep.Lang[key] !== undefined ? key : null;
    };

    for (const file of files.slice(0, 4000)) {
      if (results.length >= MAX) break;
      const native = nativeLang(file);
      try {
        if (native) {
          const src = await readFile(file, "utf8");
          if (src.length > 2_000_000) continue;
          const rootNode = astgrep.parse(astgrep.Lang[native], src);
          const nodes = rootNode.root().findAll({ rule: { pattern: args.pattern } });
          for (const node of nodes) {
            if (results.length >= MAX) break;
            const line = node.range().start.line + 1;
            const text = node.text().split("\n").slice(0, 6).join("\n");
            results.push(`${file}:${line}:\n${text}`);
          }
          continue;
        }
        const buf = await readFile(file);
        if (looksBinary(buf) || buf.length > 2_000_000) continue;
        const text = buf.toString("utf8");
        const re = patternToRegex(args.pattern);
        const match = re.exec(text);
        if (match) {
          const line = text.slice(0, match.index).split("\n").length;
          results.push(`${file}:${line}:\n${match[0].split("\n").slice(0, 6).join("\n")}`);
        }
      } catch {
        continue;
      }
    }

    if (!results.length) return ok(`No structural matches for ${args.pattern} in ${root}`);
    return ok(`${results.join("\n---\n")}${results.length >= MAX ? `\n[truncated at ${MAX} matches]` : ""}`);
  },
});
