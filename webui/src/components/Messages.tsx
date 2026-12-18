import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { getClassWithColor } from "file-icons-js";
import type {
  Artifact,
  AttachedFile,
  ConnectorConnectState,
  McpConnectState,
  Design,
  MessageView,
  SlideProject,
  SpeechClip,
  ToolCallView,
} from "../lib/types.ts";
import { api } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import { requestOpenSubAgent } from "../lib/subAgentBus.ts";
import { requestOpenAcpRun } from "../lib/acpBus.ts";
import { AcpLogo } from "./AcpLogo.tsx";
import { Markdown } from "./Markdown.tsx";
import { GenerativeUi } from "./GenerativeUi.tsx";
import { splitGenerativeSegments } from "../lib/generative-ui/segments.ts";
import { stateStorageKey } from "../lib/generative-ui/state.ts";
import {
  AudioLines,
  Bandage,
  Bot,
  Boxes,
  Braces,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  CircleCheck,
  CircleDot,
  Clock,
  Copy,
  Ellipsis,
  File,
  FilePen,
  FilePlus,
  ExternalLink,
  FileSearch,
  Folder,
  FolderTree,
  Globe,
  Image,
  List,
  ListTodo,
  Orbit,
  Palette,
  Presentation,
  QrCode,
  RotateCw,
  ScanText,
  SquareTerminal,
  TextSearch,
  ThumbsDown,
  ThumbsUp,
  Wrench,
} from "lucide-react";
import { Logo } from "./Logo.tsx";
import { ArtifactTypeIcon } from "./ArtifactPreview.tsx";
import { AttachedFileCards } from "./AttachedFileCards.tsx";
import { UserInputCard } from "./UserInputCard.tsx";
import { ConnectorConnectCard } from "./ConnectorConnectCard.tsx";
import { McpConnectCard } from "./McpConnectCard.tsx";
import { SpeechCard } from "./SpeechCard.tsx";

function prettyArgs(args: string): string {
  try {
    const parsed = JSON.parse(args);
    const entries = Object.entries(parsed);
    if (entries.length === 0) return "";
    return entries
      .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join("\n");
  } catch {
    return args;
  }
}

type ToolArgs = Record<string, unknown>;

function parseToolArgs(raw: string): ToolArgs {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as ToolArgs) : {};
  } catch {
    return {};
  }
}

function stringArg(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

function basenameLike(value: string): string {
  const clean = value.replace(/[?#].*$/, "").replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || value;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value;
}

function truncateFilename(name: string, max = 34): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : "";
  const head = max - ext.length - 1;
  return head > 2 ? `${name.slice(0, head)}…${ext}` : `${name.slice(0, max - 1)}…`;
}

function lineCount(value: string): number {
  return value === "" ? 0 : value.split("\n").length;
}

function fileReadLines(call: ToolCallView): number | null {
  const match = /first_line=(\d+)\s+last_line=(\d+)/.exec(call.output ?? "");
  if (!match) return null;
  const first = Number(match[1]);
  const last = Number(match[2]);
  return first > 0 ? last - first + 1 : 0;
}

function replaceOccurrences(output: string | undefined): number {
  const match = /Replaced\s+(\d+)\s+occurrence/i.exec(output ?? "");
  return match ? Number(match[1]) : 1;
}

function ToolGlyph({ name, size = 16 }: { name: string; size?: number }) {
  switch (name) {
    case "file_write":
      return <FilePlus size={size} />;
    case "file_read":
      return <FileSearch size={size} />;
    case "file_list":
      return <List size={size} />;
    case "shall_tool":
      return <SquareTerminal size={size} />;
    case "read_directory":
      return <FolderTree size={size} />;
    case "str_replace":
      return <FilePen size={size} />;
    case "read_image":
      return <Image size={size} />;
    case "fetch_text_from_image":
      return <ScanText size={size} />;
    case "generate_speech":
      return <AudioLines size={size} />;
    case "scan_qr_code":
      return <QrCode size={size} />;
    case "glob":
      return <Orbit size={size} />;
    case "grep":
      return <TextSearch size={size} />;
    case "astgrep":
      return <Braces size={size} />;
    case "apply_patch":
      return <Bandage size={size} />;
    case "save_artifacts":
      return <FilePlus size={size} />;
    case "list_artifacts":
    case "show_artifact_to_user":
      return <Boxes size={size} />;
    case "organize_slides":
    case "manage_slides":
    case "present_slides":
      return <Presentation size={size} />;
    case "present_design":
      return <Palette size={size} />;
    case "create_sub_agent":
    case "call_sub_agents":
    case "list_sub_agents":
      return <Bot size={size} />;
    default:
      return <Wrench size={size} />;
  }
}

function FileTarget({ name }: { name: string }) {
  const iconClass = getClassWithColor(name);
  return (
    <span className="tool-target">
      {iconClass ? (
        <i className={`icon ${iconClass} tool-file-glyph`} aria-hidden="true" />
      ) : (
        <span className="tool-file-glyph" aria-hidden="true">
          <File size={16} />
        </span>
      )}
      <span className="tool-value tool-shine" title={name}>
        {truncateFilename(name)}
      </span>
    </span>
  );
}

function FolderTarget({ name }: { name: string }) {
  return (
    <span className="tool-target">
      <span className="tool-file-glyph tool-folder-glyph" aria-hidden="true">
        <Folder size={16} />
      </span>
      <span className="tool-value tool-shine" title={name}>
        {truncate(name, 36)}
      </span>
    </span>
  );
}

function ValueTarget({ value, mono = false, max = 36 }: { value: string; mono?: boolean; max?: number }) {
  return (
    <span className="tool-target">
      <span className={`tool-value tool-shine${mono ? " tool-mono" : ""}`} title={value}>
        {truncate(value, max)}
      </span>
    </span>
  );
}

function toolPresentation(call: ToolCallView): { target: ReactNode; metric: ReactNode } {
  const args = parseToolArgs(call.args);
  const ok = call.status === "done";
  const filePath = stringArg(args, "file_path");

  switch (call.name) {
    case "file_write": {
      const lines = lineCount(stringArg(args, "content"));
      return {
        target: filePath ? <FileTarget name={basenameLike(filePath)} /> : null,
        metric: ok ? <span className="tool-add">+{lines}</span> : null,
      };
    }
    case "file_read": {
      const lines = fileReadLines(call);
      return {
        target: filePath ? <FileTarget name={basenameLike(filePath)} /> : null,
        metric: ok && lines != null ? <span className="tool-lines">{lines} line{lines === 1 ? "" : "s"}</span> : null,
      };
    }
    case "file_list": {
      const folder = stringArg(args, "path");
      return { target: folder ? <FolderTarget name={basenameLike(folder)} /> : null, metric: null };
    }
    case "shall_tool": {
      const command = stringArg(args, "command");
      return { target: command ? <ValueTarget value={command} mono max={20} /> : null, metric: null };
    }
    case "read_directory": {
      const folder = stringArg(args, "directory_path");
      return { target: folder ? <FolderTarget name={basenameLike(folder)} /> : null, metric: null };
    }
    case "str_replace": {
      const occurrences = ok ? replaceOccurrences(call.output) : 1;
      const removed = lineCount(stringArg(args, "old_string")) * occurrences;
      const added = lineCount(stringArg(args, "new_string")) * occurrences;
      return {
        target: filePath ? <FileTarget name={basenameLike(filePath)} /> : null,
        metric: ok ? (
          <>
            <span className="tool-del">-{removed}</span>
            <span className="tool-add">+{added}</span>
          </>
        ) : null,
      };
    }
    case "read_image": {
      const file = stringArg(args, "file_path");
      return { target: file ? <FileTarget name={basenameLike(file)} /> : null, metric: null };
    }
    case "fetch_text_from_image": {
      const file = stringArg(args, "image_source");
      return { target: file ? <FileTarget name={basenameLike(file)} /> : null, metric: null };
    }
    case "scan_qr_code": {
      const file = stringArg(args, "image_path");
      return { target: file ? <FileTarget name={basenameLike(file)} /> : null, metric: null };
    }
    case "glob":
    case "grep":
    case "astgrep": {
      const pattern = stringArg(args, "pattern");
      return { target: pattern ? <ValueTarget value={pattern} mono /> : null, metric: null };
    }
    case "save_artifacts": {
      const title = stringArg(args, "title");
      return { target: title ? <ValueTarget value={title} /> : null, metric: null };
    }
    case "show_artifact_to_user": {
      const id = stringArg(args, "artifact_id");
      return { target: id ? <ValueTarget value={id} mono max={24} /> : null, metric: null };
    }
    case "embed_url": {
      const url = stringArg(args, "url");
      return { target: url ? <ValueTarget value={urlHost(url)} mono max={28} /> : null, metric: null };
    }
    case "present_design": {
      const file = stringArg(args, "html_file_path");
      return { target: file ? <FileTarget name={basenameLike(file)} /> : null, metric: null };
    }
    case "create_sub_agent": {
      const name = stringArg(args, "name");
      return { target: name ? <ValueTarget value={name} /> : null, metric: null };
    }
    case "call_sub_agents": {
      const agents = Array.isArray(args.agents) ? args.agents : [];
      const names = agents
        .map((entry) => (entry && typeof entry === "object" ? String((entry as Record<string, unknown>).agent ?? "") : ""))
        .filter(Boolean);
      return { target: names.length ? <ValueTarget value={names.join(", ")} max={32} /> : null, metric: null };
    }
    default:
      return { target: null, metric: null };
  }
}

const ToolCall = memo(function ToolCall({ call, sessionId }: { call: ToolCallView; sessionId?: string }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const running = call.status === "running";
  const { target, metric } = useMemo(() => toolPresentation(call), [call]);
  const args = useMemo(() => prettyArgs(call.args), [call.args]);

  return (
    <div className={`tool${open ? " open" : ""}${running ? " active" : ""}${call.status === "error" ? " error" : ""}`}>
      <button
        type="button"
        className="tool-line"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={bodyId}
        title={open ? "Hide details" : "Show details"}
      >
        <span className="tool-leading" aria-hidden="true">
          {open ? <ChevronDown size={16} /> : <ToolGlyph name={call.name} />}
        </span>
        <span className="tool-name tool-shine">{call.name}</span>
        {target}
        <span className="tool-metrics">
          {metric}
          {call.status === "error" && <span className="tool-failed">failed</span>}
        </span>
      </button>
      {call.subAgentRunId && (
        <div className="tool-subagent-open-row">
          <button
            type="button"
            className="tool-subagent-open"
            onClick={() => requestOpenSubAgent(call.subAgentRunId!)}
          >
            <Bot size={13} />
            <span>{call.subAgentName ?? "sub-agent"}</span>
            <span className="tool-subagent-open-hint">{running ? "live output" : "output"}</span>
            <ChevronRight size={13} />
          </button>
        </div>
      )}
      {call.acpRunId && (
        <div className="tool-subagent-open-row">
          <button
            type="button"
            className="tool-subagent-open"
            onClick={() => requestOpenAcpRun(call.acpRunId!)}
          >
            <AcpLogo name={call.acpAgentName ?? "ACP agent"} logoUrl={call.acpAgentLogo} size={14} />
            <span>{call.acpAgentName ?? "ACP agent"}</span>
            <span className="tool-subagent-open-hint">{running ? "live output" : "output"}</span>
            <ChevronRight size={13} />
          </button>
        </div>
      )}
      {call.userInput && sessionId && <UserInputCard sessionId={sessionId} input={call.userInput} />}
      {open && (
        <div className="tool-detail" id={bodyId}>
          <div className="tool-detail-meta">
            <span>{running ? "Running" : call.status === "error" ? "Failed" : "Completed"}</span>
            {call.durationMs != null && <span>{formatDuration(call.durationMs)}</span>}
          </div>
          <div className="tool-detail-section">
            <div className="tool-detail-label">Arguments</div>
            <pre>{args || "—"}</pre>
          </div>
          {call.output !== undefined && (
            <div className="tool-detail-section">
              <div className="tool-detail-label">Output</div>
              <pre className={call.status === "error" ? "tool-output-error" : undefined}>{call.output || "—"}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const ToolBlock = memo(function ToolBlock({ call, sessionId }: { call: ToolCallView; sessionId?: string }) {
  return <ToolCall call={call} sessionId={sessionId} />;
});

const SlidePresentationCard = memo(function SlidePresentationCard({
  projectId,
  onOpen,
}: {
  projectId: string;
  onOpen: (projectId: string) => void;
}) {
  const [project, setProject] = useState<SlideProject | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .slideProject(projectId)
      .then((res) => !cancelled && setProject(res.project))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  if (failed) return null;

  return (
    <div className="slide-card">
      <span className="slide-card-icon" aria-hidden="true">
        <Presentation size={18} />
      </span>
      <span className="slide-card-copy">
        <span className="slide-card-title">{project?.name ?? "Slide deck"}</span>
        <span className="slide-card-meta">
          {project
            ? `${project.slides.length} slide${project.slides.length === 1 ? "" : "s"} · open in the side panel`
            : "Preparing slides…"}
        </span>
      </span>
      <button type="button" className="slide-card-open" onClick={() => onOpen(projectId)}>
        Open <ChevronRight size={14} />
      </button>
    </div>
  );
});

function SlideCards({
  projectIds,
  onOpen,
}: {
  projectIds: string[];
  onOpen: (projectId: string) => void;
}) {
  if (!projectIds.length) return null;
  return (
    <div className="slide-cards" aria-label="Presented slides">
      {projectIds.map((projectId) => (
        <SlidePresentationCard key={projectId} projectId={projectId} onOpen={onOpen} />
      ))}
    </div>
  );
}

const DesignPresentationCard = memo(function DesignPresentationCard({
  designId,
  onOpen,
}: {
  designId: string;
  onOpen: (designId: string) => void;
}) {
  const [design, setDesign] = useState<Design | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .design(designId)
      .then((res) => !cancelled && setDesign(res.design))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [designId]);

  if (failed) return null;

  return (
    <div className="slide-card">
      <span className="slide-card-icon" aria-hidden="true">
        <Palette size={18} />
      </span>
      <span className="slide-card-copy">
        <span className="slide-card-title">{design?.name ?? "Design"}</span>
        <span className="slide-card-meta">
          {design ? "HTML design · open in the side panel" : "Preparing design…"}
        </span>
      </span>
      <button type="button" className="slide-card-open" onClick={() => onOpen(designId)}>
        Open <ChevronRight size={14} />
      </button>
    </div>
  );
});

function DesignCards({
  designIds,
  onOpen,
}: {
  designIds: string[];
  onOpen: (designId: string) => void;
}) {
  if (!designIds.length) return null;
  return (
    <div className="slide-cards" aria-label="Presented designs">
      {designIds.map((designId) => (
        <DesignPresentationCard key={designId} designId={designId} onOpen={onOpen} />
      ))}
    </div>
  );
}

const ArtifactPresentationCard = memo(function ArtifactPresentationCard({
  artifactId,
  onOpen,
}: {
  artifactId: string;
  onOpen: (artifactId: string) => void;
}) {
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .artifact(artifactId)
      .then((res) => !cancelled && setArtifact(res.artifact))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [artifactId]);

  if (failed) return null;

  return (
    <div className="slide-card">
      <span className="slide-card-icon" aria-hidden="true">
        {artifact ? <ArtifactTypeIcon type={artifact.type} size={18} /> : <Boxes size={18} />}
      </span>
      <span className="slide-card-copy">
        <span className="slide-card-title">{artifact?.title ?? "Artifact"}</span>
        <span className="slide-card-meta">
          {artifact ? `${artifact.type} · ${artifact.filename}` : "Preparing artifact…"}
        </span>
      </span>
      <button type="button" className="slide-card-open" onClick={() => onOpen(artifactId)}>
        Open <ChevronRight size={14} />
      </button>
    </div>
  );
});

function ArtifactCards({
  artifactIds,
  onOpen,
}: {
  artifactIds: string[];
  onOpen: (artifactId: string) => void;
}) {
  if (!artifactIds.length) return null;
  return (
    <div className="slide-cards" aria-label="Presented artifacts">
      {artifactIds.map((artifactId) => (
        <ArtifactPresentationCard key={artifactId} artifactId={artifactId} onOpen={onOpen} />
      ))}
    </div>
  );
}

export interface TodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority: "low" | "medium" | "high";
}

/** Todos come from the tool arguments, so the card survives reloads without extra state. */
function todoItems(call: ToolCallView): TodoItem[] {
  const args = parseToolArgs(call.args);
  const list = Array.isArray(args.todos) ? args.todos : [];
  const todos: TodoItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const value = entry as Record<string, unknown>;
    const id = typeof value.id === "string" ? value.id : "";
    const content = typeof value.content === "string" ? value.content : "";
    const status = value.status;
    const priority = value.priority;
    if (!id || !content) continue;
    if (status !== "pending" && status !== "in_progress" && status !== "completed") continue;
    if (priority !== "low" && priority !== "medium" && priority !== "high") continue;
    todos.push({ id, content, status, priority });
  }
  return todos;
}

const TodoStatusIcon = memo(function TodoStatusIcon({ status }: { status: TodoItem["status"] }) {
  if (status === "completed") return <CircleCheck size={15} className="todo-icon done" />;
  if (status === "in_progress") return <CircleDot size={15} className="todo-icon active" />;
  return <Circle size={15} className="todo-icon" />;
});

const TodosCard = memo(function TodosCard({ call }: { call: ToolCallView }) {
  const todos = useMemo(() => todoItems(call), [call.args]);
  const done = todos.filter((todo) => todo.status === "completed").length;
  const pct = todos.length ? Math.round((done / todos.length) * 100) : 0;

  if (call.status === "error") {
    return (
      <div className="todos-card error">
        <div className="todos-head">
          <span className="todos-icon" aria-hidden="true"><ListTodo size={15} /></span>
          <span className="todos-title">Todos</span>
          <span className="todos-failed">failed</span>
        </div>
        <pre className="todos-error">{call.output || "The todo list could not be updated."}</pre>
      </div>
    );
  }

  return (
    <div className={`todos-card${call.status === "running" ? " active" : ""}`}>
      <div className="todos-head">
        <span className="todos-icon" aria-hidden="true"><ListTodo size={15} /></span>
        <span className="todos-title">Todos</span>
        <span className="todos-progress">{done}/{todos.length}</span>
        <span className="todos-bar" aria-hidden="true">
          <span className="todos-bar-fill" style={{ width: `${pct}%` }} />
        </span>
        {call.status === "running" && <span className="todos-live">updating…</span>}
      </div>
      {todos.length ? (
        <ul className="todos-list">
          {todos.map((todo) => (
            <li className={`todo-row ${todo.status}`} key={todo.id}>
              <span className="todo-mark" aria-hidden="true"><TodoStatusIcon status={todo.status} /></span>
              <span className="todo-text">{todo.content}</span>
              <span className={`todo-priority ${todo.priority}`}>{todo.priority}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="todos-empty">The todo list is empty.</div>
      )}
    </div>
  );
});

interface SubAgentCall {
  runId: string;
  agent: string;
  status: string;
}

function embeddedUrls(messages: MessageView[]): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== "embed_url" || call.status === "error") continue;
      let url = stringArg(parseToolArgs(call.args), "url").trim();
      if (!url) url = /^url=(\S+)$/m.exec(call.output ?? "")?.[1]?.trim() ?? "";
      if (!url || seen.has(url)) continue;
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

function urlHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const EmbedUrlCard = memo(function EmbedUrlCard({
  url,
  onOpen,
}: {
  url: string;
  onOpen: (url: string) => void;
}) {
  return (
    <div className="slide-card embed-card">
      <span className="slide-card-icon" aria-hidden="true">
        <Globe size={18} />
      </span>
      <span className="slide-card-copy">
        <span className="slide-card-title">{urlHost(url)}</span>
        <span className="slide-card-meta embed-url" title={url}>{url}</span>
      </span>
      <span className="embed-card-actions">
        <a
          className="embed-card-external"
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          title="Open in a new browser tab"
          aria-label="Open in a new browser tab"
        >
          <ExternalLink size={14} />
        </a>
        <button type="button" className="slide-card-open" onClick={() => onOpen(url)}>
          Open <ChevronRight size={14} />
        </button>
      </span>
    </div>
  );
});

function EmbedUrlCards({ urls, onOpen }: { urls: string[]; onOpen: (url: string) => void }) {
  if (!urls.length) return null;
  return (
    <div className="slide-cards" aria-label="Embedded pages">
      {urls.map((url) => (
        <EmbedUrlCard key={url} url={url} onOpen={onOpen} />
      ))}
    </div>
  );
}

const SubAgentCard = memo(function SubAgentCard({
  run,
  onOpen,
}: {
  run: SubAgentCall;
  onOpen: (runId: string) => void;
}) {
  return (
    <div className="slide-card">
      <span className="slide-card-icon" aria-hidden="true">
        <Bot size={18} />
      </span>
      <span className="slide-card-copy">
        <span className="slide-card-title">{run.agent}</span>
        <span className="slide-card-meta">
          Sub-agent · {run.status} · {run.runId}
        </span>
      </span>
      <button type="button" className="slide-card-open" onClick={() => onOpen(run.runId)}>
        Open <ChevronRight size={14} />
      </button>
    </div>
  );
});

function SubAgentCards({ runs, onOpen }: { runs: SubAgentCall[]; onOpen: (runId: string) => void }) {
  if (!runs.length) return null;
  return (
    <div className="slide-cards" aria-label="Sub-agent runs">
      {runs.map((run) => (
        <SubAgentCard key={run.runId} run={run} onOpen={onOpen} />
      ))}
    </div>
  );
}

interface AcpCall {
  runId: string;
  agent: string;
  status: string;
  logoUrl?: string | null;
}

const AcpAgentCard = memo(function AcpAgentCard({
  run,
  onOpen,
}: {
  run: AcpCall;
  onOpen: (runId: string) => void;
}) {
  return (
    <div className="slide-card">
      <AcpLogo name={run.agent} logoUrl={run.logoUrl} size={32} />
      <span className="slide-card-copy">
        <span className="slide-card-title">{run.agent}</span>
        <span className="slide-card-meta">
          ACP agent · {run.status} · {run.runId}
        </span>
      </span>
      <button type="button" className="slide-card-open" onClick={() => onOpen(run.runId)}>
        Open <ChevronRight size={14} />
      </button>
    </div>
  );
});

function AcpAgentCards({ runs, onOpen }: { runs: AcpCall[]; onOpen: (runId: string) => void }) {
  if (!runs.length) return null;
  return (
    <div className="slide-cards" aria-label="ACP agent runs">
      {runs.map((run) => (
        <AcpAgentCard key={run.runId} run={run} onOpen={onOpen} />
      ))}
    </div>
  );
}

/** Latest connector state per slug, in the order the connectors were first requested. */
function connectorStates(messages: MessageView[]): ConnectorConnectState[] {
  const bySlug = new Map<string, ConnectorConnectState>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.connector?.slug) bySlug.set(call.connector.slug, call.connector);
    }
  }
  return [...bySlug.values()];
}

function mcpStates(messages: MessageView[]): McpConnectState[] {
  const byId = new Map<string, McpConnectState>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.mcp?.id) byId.set(call.mcp.id, call.mcp);
    }
  }
  return [...byId.values()];
}

function McpCards({ servers }: { servers: McpConnectState[] }) {
  if (!servers.length) return null;
  return (
    <div className="mcp-connect-list" aria-label="MCP servers">
      {servers.map((server) => (
        <McpConnectCard key={server.id} server={server} />
      ))}
    </div>
  );
}

function ConnectorCards({ connectors }: { connectors: ConnectorConnectState[] }) {
  if (!connectors.length) return null;
  return (
    <div className="connector-connect-list" aria-label="Application connectors">
      {connectors.map((connector) => (
        <ConnectorConnectCard key={connector.slug} connector={connector} />
      ))}
    </div>
  );
}

/** Run ids reported by completed call_sub_agents calls, in call order. */
function subAgentCalls(messages: MessageView[]): SubAgentCall[] {
  const runs = new Map<string, SubAgentCall>();
  const pattern = /agent=([a-z0-9_-]+) run_id=([a-z0-9_]+) status=([a-z]+)/g;
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== "call_sub_agents" || call.status === "error") continue;
      const output = call.output ?? "";
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(output))) {
        runs.set(match[2], { agent: match[1], runId: match[2], status: match[3] });
      }
    }
  }
  return [...runs.values()];
}

function acpCalls(messages: MessageView[]): AcpCall[] {
  const runs = new Map<string, AcpCall>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (!call.acpRunId) continue;
      runs.set(call.acpRunId, {
        runId: call.acpRunId,
        agent: call.acpAgentName ?? "ACP agent",
        status: call.status === "running" ? "running" : call.status === "error" ? "error" : "done",
        logoUrl: call.acpAgentLogo ?? null,
      });
    }
  }
  return [...runs.values()];
}

const PROMPT_PREVIEW_HEIGHT = 200;
const UserMessage = memo(function UserMessage({ message }: { message: MessageView }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [copied, setCopied] = useState(false);
  const metaId = useId();
  const contentId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => {
      const body = content.firstElementChild as HTMLElement | null;
      const fullHeight = body ? body.scrollHeight : content.scrollHeight;
      setTruncated(fullHeight > PROMPT_PREVIEW_HEIGHT + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [message.text]);

  const copyPrompt = async () => {
    if (!message.text) return;
    if (!(await copyText(message.text))) return;
    setCopied(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  };

  const activatePrompt = () => {
    if (truncated && !expanded) {
      setExpanded(true);
      return;
    }
    setOpen((value) => !value);
  };

  return (
    <div className={`msg user${open ? " meta-open" : ""}`} data-message-id={message.id}>
      <div
        className="user-prompt-block"
        role="button"
        tabIndex={0}
        aria-expanded={truncated && !expanded ? false : open}
        aria-controls={truncated && !expanded ? contentId : metaId}
        title={
          truncated && !expanded
            ? "Show full prompt"
            : open
              ? "Hide send time"
              : "Show send time and copy prompt"
        }
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a, button, input, textarea, select, summary, label")) return;
          if (window.getSelection()?.toString()) return;
          activatePrompt();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          activatePrompt();
        }}
      >
        {message.fromName && (
          <div className="team-message-from">
            <Bot size={11} aria-hidden="true" /> From {message.fromName}
          </div>
        )}
        <div
          ref={contentRef}
          id={contentId}
          className={`user-prompt-content${truncated && !expanded ? " is-collapsed" : ""}`}
          style={truncated && !expanded ? { maxHeight: PROMPT_PREVIEW_HEIGHT } : undefined}
        >
          {message.text.trim() ? <Markdown text={message.text} /> : null}
        </div>
        {truncated && expanded && (
          <button
            type="button"
            className="prompt-expand"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => {
              setExpanded(false);
              setOpen(false);
            }}
          >
            <ChevronUp size={12} />
            Show less
          </button>
        )}
        {message.attachments && message.attachments.length > 0 && (
          <div className="attachments user-prompt-attachments">
            {message.attachments.map((a) => (
              <span key={a.id} className="attachment" title={a.path}>
                {a.name}
              </span>
            ))}
          </div>
        )}
      </div>
      {open && (
        <div className="user-meta" id={metaId}>
          <span className="message-meta-time">
            <Clock size={12} aria-hidden="true" /> Sent {formatDateTime(message.createdAt)}
          </span>
          <button
            type="button"
            className={`message-copy${copied ? " copied" : ""}`}
            onClick={() => void copyPrompt()}
            disabled={!message.text}
            title={copied ? "Prompt copied" : "Copy prompt"}
            aria-label={copied ? "Prompt copied" : "Copy prompt"}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? "Copied" : "Copy prompt"}
          </button>
        </div>
      )}
    </div>
  );
});

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

function formatDateTime(ts?: number | null): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const Thought = memo(function Thought({ message }: { message: MessageView }) {
  const active = message.reasoningStartedAt != null && message.reasoningEndedAt == null && !message.done;
  const [open, setOpen] = useState(active);
  const [now, setNow] = useState(() => Date.now());
  const wasActive = useRef(active);
  const content = useRef<HTMLDivElement>(null);
  const bodyId = useId();

  useEffect(() => {
    if (wasActive.current === active) return;
    wasActive.current = active;
    setOpen(active);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (!open || !active) return;
    const el = content.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [message.reasoning, open, active]);

  const start = message.reasoningStartedAt;
  const end = message.reasoningEndedAt ?? (active ? now : null);
  const duration = start != null && end != null ? formatDuration(end - start) : null;
  const label = "Thought";

  return (
    <div className={`thought${open ? " open" : ""}${active ? " active" : ""}`}>
      <button
        type="button"
        className="thought-trigger"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={bodyId}
        title={open ? "Hide reasoning" : "Show reasoning"}
      >
        <span className="thought-icon" aria-hidden="true">
          {open ? <ChevronDown size={16} /> : <Brain size={16} />}
        </span>
        <span className="thought-copy">
          <span className="thought-label">{label}</span>
          {duration && <span className="thought-time">{" "}for {duration}</span>}
        </span>
      </button>
      <div className="thought-body" id={bodyId} aria-hidden={!open}>
        <div className="thought-body-inner">
          <div className="thought-content" ref={content}>
            {message.reasoning}
          </div>
        </div>
      </div>
    </div>
  );
});

type TimelineBlock =
  | { kind: "thought"; key: string; message: MessageView }
  | { kind: "tool"; key: string; call: ToolCallView; message: MessageView };

function blockStartedAt(block: TimelineBlock): number {
  return block.kind === "thought" ? (block.message.reasoningStartedAt ?? block.message.createdAt) : block.message.createdAt;
}

function toolPath(call: ToolCallView): string {
  return stringArg(parseToolArgs(call.args), "file_path");
}

function patchedPaths(call: ToolCallView): string[] {
  const patch = stringArg(parseToolArgs(call.args), "input");
  if (!patch) return [];
  const paths: string[] = [];
  for (const line of patch.split("\n")) {
    const match =
      /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line.trim()) ?? /^\*\*\* Move to: (.+)$/.exec(line.trim());
    if (match) paths.push(match[1].trim());
  }
  return paths;
}

/** Closed-timeline activity: "4 steps • 5 files changed • read 6 files • ran 3 commands". */
function summarizeBlocks(blocks: TimelineBlock[]): string {
  let steps = 0;
  let commands = 0;
  const read = new Set<string>();
  const changed = new Set<string>();
  const add = (set: Set<string>, path: string) => {
    if (path) set.add(path);
  };
  for (const block of blocks) {
    if (block.kind === "thought") {
      steps += 1;
      continue;
    }
    const { name, status } = block.call;
    if (name === "file_read") {
      if (status === "done") add(read, toolPath(block.call));
    } else if (name === "str_replace" || name === "file_write") {
      if (status === "done") add(changed, toolPath(block.call));
    } else if (name === "apply_patch") {
      if (status === "done") {
        for (const path of patchedPaths(block.call)) add(changed, path);
      }
    } else if (name === "shall_tool") {
      commands += 1;
    } else {
      steps += 1;
    }
  }
  const parts: string[] = [];
  if (steps) parts.push(`${steps} step${steps === 1 ? "" : "s"}`);
  if (changed.size) parts.push(`${changed.size} file${changed.size === 1 ? "" : "s"} changed`);
  if (read.size) parts.push(`read ${read.size} file${read.size === 1 ? "" : "s"}`);
  if (commands) parts.push(`ran ${commands} command${commands === 1 ? "" : "s"}`);
  return parts.join(" • ");
}

/**
 * One run of reasoning/tool blocks before a text answer. A single block stays inline; two or more
 * collapse into a disclosure that reads "Working for 3s" while live and an activity summary once
 * the answer starts streaming.
 */
const Timeline = memo(function Timeline({
  blocks,
  active,
  sessionId,
}: {
  blocks: TimelineBlock[];
  active: boolean;
  sessionId?: string;
}) {
  const [open, setOpen] = useState(active);
  const [now, setNow] = useState(() => Date.now());
  const wasActive = useRef(active);
  const bodyId = useId();

  useEffect(() => {
    if (wasActive.current === active) return;
    wasActive.current = active;
    setOpen(active);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (blocks.length === 1) {
    const block = blocks[0];
    return (
      <div className="timeline-single" data-message-id={block.message.id}>
        {block.kind === "thought" ? <Thought message={block.message} /> : <ToolBlock call={block.call} sessionId={sessionId} />}
      </div>
    );
  }

  const startedAt = Math.min(...blocks.map(blockStartedAt));
  const label = active ? `Working for ${formatDuration(Math.max(0, now - startedAt))}` : summarizeBlocks(blocks);

  return (
    <div className={`timeline${open ? " open" : ""}${active ? " active" : ""}`}>
      <button
        type="button"
        className="timeline-trigger"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={bodyId}
        title={open ? "Hide steps" : label}
      >
        <span className="timeline-icon" aria-hidden="true">
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </span>
        <span className="timeline-label">{label}</span>
      </button>
      <div className="timeline-body" id={bodyId} aria-hidden={!open}>
        <div className="timeline-body-inner">
          <div className="timeline-content">
            {blocks.map((block) => (
              <div className="timeline-block" key={block.key} data-message-id={block.message.id}>
                {block.kind === "thought" ? <Thought message={block.message} /> : <ToolBlock call={block.call} sessionId={sessionId} />}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});

const AssistantText = memo(function AssistantText({
  message,
  streaming,
  onMetaToggle,
  onSendMessage,
  stateScope,
}: {
  message: MessageView;
  streaming: boolean;
  onMetaToggle?: () => void;
  onSendMessage?: (text: string) => void;
  /** Session id: generated pages remember their form state per message. */
  stateScope?: string;
}) {
  const hasText = message.text.trim().length > 0;
  const segments = useMemo(() => (hasText ? splitGenerativeSegments(message.text) : []), [hasText, message.text]);
  if (!hasText && !message.error) return null;

  return (
    <div className="assistant-message" data-message-id={message.id}>
      {hasText && (
        <div
          className="assistant-body"
          title="Click to show completion time"
          onClick={(event) => {
            const target = event.target as HTMLElement;
            if (target.closest("[data-generative-ui]")) return;
            if (target.closest("a, button, input, textarea, select, [role='button']")) return;
            if (window.getSelection()?.toString()) return;
            onMetaToggle?.();
          }}
        >
          {segments.map((segment, index) =>
            segment.kind === "ui" ? (
              <GenerativeUi
                key={`ui-${index}`}
                code={segment.code}
                streaming={streaming && !segment.closed}
                onSendMessage={onSendMessage}
                stateKey={stateStorageKey(stateScope, message.id, index)}
              />
            ) : (
              <Markdown key={`text-${index}`} text={segment.text} streaming={streaming && index === segments.length - 1} />
            ),
          )}
        </div>
      )}

      {message.error && <div className="error-box">{message.error}</div>}
    </div>
  );
});

const TurnActions = memo(function TurnActions({
  input,
  output,
  createdAt,
  endedAt,
  workingMs,
  metaOpen,
  stopped,
  canRetry,
  onRetry,
}: {
  input: string;
  output: string;
  createdAt?: number;
  endedAt?: number | null;
  workingMs: number | null;
  metaOpen?: boolean;
  stopped?: boolean;
  canRetry: boolean;
  onRetry?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [liked, setLiked] = useState(false);
  const [disliked, setDisliked] = useState(false);
  const [likeBump, setLikeBump] = useState(0);
  const [dislikeBump, setDislikeBump] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0, width: 300 });
  const [copiedItem, setCopiedItem] = useState<string | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || moreRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    const closeOnScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    window.addEventListener("mousedown", closeOnOutside, true);
    window.addEventListener("keydown", closeOnKey);
    window.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", closeOnScroll);
    return () => {
      window.removeEventListener("mousedown", closeOnOutside, true);
      window.removeEventListener("keydown", closeOnKey);
      window.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", closeOnScroll);
    };
  }, [menuOpen]);

  const markCopied = (key: string | null) => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    setCopied(key === "output");
    setCopiedItem(key);
    copyTimer.current = window.setTimeout(() => {
      setCopied(false);
      setCopiedItem(null);
    }, 1500);
  };

  const copy = async (value: string, key: string) => {
    if (!value) return;
    if (await copyText(value)) markCopied(key);
  };

  const openMenu = () => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    const rect = moreRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(300, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const estimatedHeight = 260;
    const top = rect.top > estimatedHeight + 16 ? rect.top - estimatedHeight - 8 : Math.min(rect.bottom + 8, window.innerHeight - 16);
    setMenuPosition({ top, left, width });
    setMenuOpen(true);
  };

  const turnText = [input ? `You:\n${input}` : "", output ? `Mistgram:\n${output}` : ""].filter(Boolean).join("\n\n");
  const outputLabel = output ? `${output.length.toLocaleString()} characters` : "—";

  return (
    <div className="turn-actions">
      {metaOpen && (
        <div className="turn-actions-meta">
          <Clock size={12} aria-hidden="true" />
          <span>
            {stopped ? "Stopped" : "Completed"} <strong>{formatDateTime(endedAt)}</strong>
          </span>
          {workingMs != null && <span className="turn-actions-worked">· worked {formatDuration(workingMs)}</span>}
        </div>
      )}
      <button
        type="button"
        className={`turn-action${copied ? " success" : ""}`}
        onClick={() => void copy(output, "output")}
        disabled={!output}
        title={copied ? "Copied" : "Copy response"}
        aria-label={copied ? "Copied" : "Copy response"}
      >
        {copied ? <Check size={17} /> : <Copy size={17} />}
      </button>

      <button
        type="button"
        className={`turn-action turn-reaction${liked ? " active" : ""}`}
        onClick={() => {
          setLiked((value) => !value);
          setDisliked(false);
          setLikeBump((value) => value + 1);
        }}
        aria-pressed={liked}
        title={liked ? "Liked" : "Like"}
        aria-label={liked ? "Liked" : "Like"}
      >
        <span key={`like-${likeBump}`} className={`reaction-icon${likeBump ? " reaction-pop" : ""}`}>
          <ThumbsUp size={17} />
          {liked && (
            <span className="reaction-tick" aria-hidden="true">
              <Check size={10} />
            </span>
          )}
        </span>
      </button>

      <button
        type="button"
        className={`turn-action turn-reaction${disliked ? " active" : ""}`}
        onClick={() => {
          setDisliked((value) => !value);
          setLiked(false);
          setDislikeBump((value) => value + 1);
        }}
        aria-pressed={disliked}
        title={disliked ? "Disliked" : "Dislike"}
        aria-label={disliked ? "Disliked" : "Dislike"}
      >
        <span key={`dislike-${dislikeBump}`} className={`reaction-icon${dislikeBump ? " reaction-drop" : ""}`}>
          <ThumbsDown size={17} />
          {disliked && (
            <span className="reaction-tick" aria-hidden="true">
              <Check size={10} />
            </span>
          )}
        </span>
      </button>

      {onRetry && (
        <button
          type="button"
          className="turn-action"
          onClick={onRetry}
          disabled={!canRetry}
          title={canRetry ? "Retry response" : "Only the latest turn can be retried"}
          aria-label="Retry response"
        >
          <RotateCw size={17} />
        </button>
      )}

      <div className="turn-action-more">
        <button
          ref={moreRef}
          type="button"
          className={`turn-action${menuOpen ? " selected" : ""}`}
          onClick={openMenu}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="More options"
          aria-label="More options"
        >
          <Ellipsis size={17} />
        </button>
      </div>

      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            className="turn-menu"
            style={{ top: menuPosition.top, left: menuPosition.left, width: menuPosition.width }}
            role="menu"
            aria-label="Turn options"
          >
            <div className="turn-menu-meta">
              <span className="turn-menu-eyebrow">This turn</span>
              <div className="turn-menu-row">
                <span>Sent</span>
                <strong>{formatDateTime(createdAt)}</strong>
              </div>
              <div className="turn-menu-row">
                <span>{stopped ? "Stopped" : "Completed"}</span>
                <strong>{formatDateTime(endedAt)}</strong>
              </div>
              <div className="turn-menu-row">
                <span>Worked</span>
                <strong>{workingMs == null ? "—" : formatDuration(workingMs)}</strong>
              </div>
              <div className="turn-menu-row">
                <span>Output</span>
                <strong>{outputLabel}</strong>
              </div>
            </div>
            <div className="turn-menu-divider" />
            <button
              type="button"
              className="turn-menu-item"
              role="menuitem"
              onClick={() => void copy(input, "input")}
              disabled={!input}
            >
              {copiedItem === "input" ? <Check size={15} /> : <Copy size={15} />}
              {copiedItem === "input" ? "Copied" : "Copy input prompt"}
            </button>
            <button
              type="button"
              className="turn-menu-item"
              role="menuitem"
              onClick={() => void copy(output, "output")}
              disabled={!output}
            >
              {copiedItem === "output" ? <Check size={15} /> : <Copy size={15} />}
              {copiedItem === "output" ? "Copied" : "Copy output"}
            </button>
            <button
              type="button"
              className="turn-menu-item"
              role="menuitem"
              onClick={() => void copy(turnText, "turn")}
              disabled={!turnText}
            >
              {copiedItem === "turn" ? <Check size={15} /> : <Copy size={15} />}
              {copiedItem === "turn" ? "Copied" : "Copy turn"}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
});

function Working() {
  return (
    <div className="working" role="status" aria-live="polite">
      <span className="working-orb" aria-hidden="true" />
      <span className="working-label">Working</span>
    </div>
  );
}

function TurnTimer({ startAt, active, endedAt }: { startAt: number | null; active: boolean; endedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (active) {
    return (
      <span className="assistant-timer">
        Working for {startAt == null ? "<1s" : formatDuration(Math.max(0, now - startAt))}
      </span>
    );
  }
  if (startAt == null || endedAt == null) return null;
  return <span className="assistant-timer">Worked for {formatDuration(Math.max(0, endedAt - startAt))}</span>;
}

interface TurnItem {
  key: string;
  blocks?: TimelineBlock[];
  message?: MessageView;
  todos?: ToolCallView;
}

/** Project IDs from completed present_slides calls in this turn, deduped in presentation order. */
function presentedProjectIds(messages: MessageView[]): string[] {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== "present_slides" || call.status !== "done") continue;
      const args = parseToolArgs(call.args);
      const values = args.project_ids;
      if (Array.isArray(values)) {
        for (const value of values) {
          if (typeof value === "string" && value.trim()) ids.add(value.trim());
        }
      }
      const output = /project_ids=([a-z0-9,]+)/.exec(call.output ?? "")?.[1];
      if (output) {
        for (const id of output.split(",")) {
          if (id) ids.add(id);
        }
      }
    }
  }
  return [...ids];
}

/** Design IDs from completed present_design calls in this turn, deduped in presentation order. */
function presentedDesignIds(messages: MessageView[]): string[] {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== "present_design" || call.status !== "done") continue;
      const output = /design_id=([a-z0-9]+)/.exec(call.output ?? "")?.[1];
      if (output) ids.add(output);
    }
  }
  return [...ids];
}

/** Artifact IDs from completed show_artifact_to_user calls in this turn, deduped in presentation order. */
function presentedArtifactIds(messages: MessageView[]): string[] {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== "show_artifact_to_user" || call.status !== "done") continue;
      const args = parseToolArgs(call.args);
      const fromArgs = stringArg(args, "artifact_id").trim();
      const fromOutput = /artifact_id=([a-z0-9]+)/.exec(call.output ?? "")?.[1] ?? "";
      const id = fromArgs || fromOutput;
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

/** Audio clips generated in this turn, in generation order. */
function speechClipsForTurn(messages: MessageView[]): SpeechClip[] {
  const clips: SpeechClip[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    for (const clip of message.speech ?? []) {
      if (seen.has(clip.id)) continue;
      seen.add(clip.id);
      clips.push(clip);
    }
  }
  return clips;
}

const SpeechCards = memo(function SpeechCards({ clips }: { clips: SpeechClip[] }) {
  if (!clips.length) return null;
  return (
    <div className="speech-cards">
      {clips.map((clip, index) => (
        <SpeechCard
          key={clip.id}
          clip={clip}
          autoPlay={index === clips.length - 1 && Boolean(clip.autoPlay)}
        />
      ))}
    </div>
  );
});

/** Files attached by attach_files calls in this turn, deduped by attachment id. */
function attachedFilesForTurn(messages: MessageView[]): AttachedFile[] {
  const files = new Map<string, AttachedFile>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      for (const file of call.attachedFiles ?? []) files.set(file.id, file);
    }
  }
  return [...files.values()];
}

/** Split a turn into text answers and the runs of reasoning/tool blocks that precede each one. */
function buildTurnItems(messages: MessageView[]): TurnItem[] {
  const items: TurnItem[] = [];
  let pending: TimelineBlock[] = [];
  const flush = () => {
    if (!pending.length) return;
    items.push({ key: `blocks-${pending[0].key}`, blocks: pending });
    pending = [];
  };
  for (const message of messages) {
    if (message.reasoning) pending.push({ kind: "thought", key: `thought-${message.id}`, message });
    for (const call of message.toolCalls ?? []) {
      if (call.name === "todo_write") {
        // The todo card replaces the tool row and must stay visible outside a collapsed timeline.
        flush();
        items.push({ key: `todos-${call.id}`, todos: call });
        continue;
      }
      pending.push({ kind: "tool", key: `tool-${call.id}`, call, message });
    }
    if (message.text.trim() || message.error) {
      flush();
      items.push({ key: `text-${message.id}`, message });
    }
  }
  flush();
  return items;
}

function AssistantTurn({
  messages,
  user,
  active,
  streamingId,
  sessionId,
  canRetry,
  onRetry,
  onOpenSlides,
  onOpenDesigns,
  onOpenArtifacts,
  onOpenAttached,
  onOpenSubAgents,
  onOpenAcpAgents,
  onOpenUrl,
  onSendMessage,
}: {
  messages: MessageView[];
  user?: MessageView;
  active: boolean;
  streamingId: string | null;
  sessionId?: string;
  canRetry?: boolean;
  onRetry?: () => void;
  onOpenSlides: (projectId: string) => void;
  onOpenDesigns: (designId: string) => void;
  onOpenArtifacts: (artifactId: string) => void;
  onOpenAttached: (fileId: string) => void;
  onOpenSubAgents: (runId: string) => void;
  onOpenAcpAgents: (runId: string) => void;
  onOpenUrl: (url: string) => void;
  onSendMessage?: (text: string) => void;
}) {
  const [metaOpen, setMetaOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const stepsId = useId();
  const toggleMeta = useCallback(() => setMetaOpen((value) => !value), []);
  const mountAt = useRef(Date.now()).current;
  const visible = messages.filter((message) => !message.superseded);
  const stopped = visible.some((message) => message.done && message.aborted);
  const first = visible[0];
  const last = visible[visible.length - 1];
  const createdAt = user?.createdAt ?? first?.createdAt;
  const endedAt = last?.endedAt ?? null;
  const timerStart = first?.createdAt ?? user?.createdAt ?? mountAt;
  const workedMs = endedAt != null ? Math.max(0, endedAt - timerStart) : null;
  const workingMs = first && endedAt != null ? Math.max(0, endedAt - first.createdAt) : null;
  const input = user?.text ?? "";
  const output = visible
    .map((message) => message.text)
    .filter(Boolean)
    .join("\n\n")
    .trim();
  const items = buildTurnItems(visible);
  const slideProjects = presentedProjectIds(visible);
  const designIds = presentedDesignIds(visible);
  const artifactIds = presentedArtifactIds(visible);
  const attachedFiles = attachedFilesForTurn(visible);
  const speechClips = speechClipsForTurn(visible);
  const subAgentRuns = subAgentCalls(visible);
  const acpAgentRuns = acpCalls(visible);
  const connectors = connectorStates(visible);
  const mcps = mcpStates(visible);
  const urls = embeddedUrls(visible);
  const lastItem = items[items.length - 1];
  const activeGroup = active && lastItem?.blocks ? lastItem.key : null;

  let finalItem: TurnItem | undefined;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.message && (item.message.text.trim() || item.message.error)) {
      finalItem = item;
      break;
    }
  }
  const stepItems = finalItem
    ? items.filter((item) => item.key !== finalItem.key && !item.todos)
    : items.filter((item) => !item.todos);
  const todoItemsToRender = items.filter((item) => item.todos);
  const collapsed = !active && !stopped && Boolean(finalItem) && stepItems.length > 0;

  useEffect(() => {
    if (!active) setStepsOpen(false);
  }, [active]);

  const renderItem = (item: TurnItem) =>
    item.todos ? (
      <TodosCard key={item.key} call={item.todos} />
    ) : item.blocks ? (
      <Timeline key={item.key} blocks={item.blocks} active={item.key === activeGroup} sessionId={sessionId} />
    ) : item.message ? (
      <AssistantText
        key={item.key}
        message={item.message}
        streaming={item.message.id === streamingId}
        onMetaToggle={toggleMeta}
        onSendMessage={onSendMessage}
        stateScope={sessionId}
      />
    ) : null;

  return (
    <div className="assistant-turn">
      <div className="assistant-brand">
        <Logo size={18} className="assistant-brand-logo" />
        {collapsed ? (
          <button
            type="button"
            className="assistant-timer assistant-timer-toggle"
            onClick={() => setStepsOpen((value) => !value)}
            aria-expanded={stepsOpen}
            aria-controls={stepsOpen ? stepsId : undefined}
            title={stepsOpen ? "Hide steps" : "Show steps"}
          >
            Worked for {workedMs == null ? "—" : formatDuration(workedMs)}
            <ChevronDown size={13} aria-hidden="true" />
          </button>
        ) : (
          <TurnTimer startAt={timerStart} active={active} endedAt={endedAt} />
        )}
      </div>

      {collapsed && stepsOpen && (
        <div className="assistant-steps" id={stepsId}>
          {stepItems.map(renderItem)}
        </div>
      )}

      {visible.length > 0 && (
        <div className="assistant-turn-body">
          {collapsed ? (
            <>
              {todoItemsToRender.map(renderItem)}
              {finalItem && renderItem(finalItem)}
            </>
          ) : (
            items.map(renderItem)
          )}
        </div>
      )}

      <SlideCards projectIds={slideProjects} onOpen={onOpenSlides} />
      <DesignCards designIds={designIds} onOpen={onOpenDesigns} />
      <ArtifactCards artifactIds={artifactIds} onOpen={onOpenArtifacts} />
      <AttachedFileCards files={attachedFiles} sessionId={sessionId} onOpen={onOpenAttached} />
      <EmbedUrlCards urls={urls} onOpen={onOpenUrl} />
      <ConnectorCards connectors={connectors} />
      <McpCards servers={mcps} />
      <SubAgentCards runs={subAgentRuns} onOpen={onOpenSubAgents} />
      <AcpAgentCards runs={acpAgentRuns} onOpen={onOpenAcpAgents} />
      <SpeechCards clips={speechClips} />

      {active && <Working />}
      {stopped && <div className="assistant-note">Stopped</div>}
      {!active && visible.length > 0 && (
        <TurnActions
          input={input}
          output={output}
          createdAt={createdAt}
          endedAt={endedAt}
          workingMs={workingMs}
          metaOpen={metaOpen}
          stopped={stopped}
          canRetry={Boolean(canRetry)}
          onRetry={onRetry}
        />
      )}
    </div>
  );
}

interface Turn {
  key: string;
  user?: MessageView;
  assistants: MessageView[];
}

interface ListProps {
  messages: MessageView[];
  streamingId: string | null;
  busy: boolean;
  loading: boolean;
  sessionId?: string;
  focusMessageId?: string | null;
  onRetry?: () => void;
  onOpenSlides: (projectId: string) => void;
  onOpenDesigns: (designId: string) => void;
  onOpenArtifacts: (artifactId: string) => void;
  onOpenAttached: (fileId: string) => void;
  onOpenSubAgent?: (runId: string) => void;
  onOpenAcpAgent?: (runId: string) => void;
  onOpenUrl?: (url: string) => void;
  onSendMessage?: (text: string) => void;
}

export function MessageList({
  messages,
  streamingId,
  busy,
  loading,
  sessionId,
  focusMessageId,
  onRetry,
  onOpenSlides,
  onOpenDesigns,
  onOpenArtifacts,
  onOpenAttached,
  onOpenSubAgent,
  onOpenAcpAgent,
  onOpenUrl,
  onSendMessage,
}: ListProps) {
  const openUrl = onOpenUrl ?? ((url: string) => window.open(url, "_blank", "noopener,noreferrer"));
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastFocus = useRef<string | null>(null);
  const [showJump, setShowJump] = useState(false);

  const scrollToBottom = (smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  useEffect(() => {
    if (pinned.current) scrollToBottom();
  }, [messages]);

  useEffect(() => {
    if (!focusMessageId) {
      lastFocus.current = null;
      return;
    }
    if (lastFocus.current === focusMessageId) return;
    const root = scroller.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(`[data-message-id="${focusMessageId}"]`);
    if (!target) return;
    lastFocus.current = focusMessageId;
    pinned.current = false;
    let cancelled = false;
    const reveal = () => {
      if (cancelled) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("message-focus");
    };
    const timeline = target.closest<HTMLElement>(".timeline");
    if (timeline && !timeline.classList.contains("open")) {
      // The match is inside a collapsed timeline: expand it before scrolling to the message.
      timeline.querySelector<HTMLButtonElement>(".timeline-trigger")?.click();
      window.requestAnimationFrame(() => window.requestAnimationFrame(reveal));
    } else {
      reveal();
    }
    const timer = window.setTimeout(() => target.classList.remove("message-focus"), 2600);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      target.classList.remove("message-focus");
    };
  }, [focusMessageId, messages.length]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinned.current = distance < 80;
    setShowJump(distance > 220);
  };

  const turns = useMemo(() => {
    const next: Turn[] = [];
    for (const message of messages) {
      if (message.role === "user") {
        next.push({ key: message.id, user: message, assistants: [] });
        continue;
      }
      let turn = next[next.length - 1];
      if (!turn) {
        turn = { key: message.id, assistants: [] };
        next.push(turn);
      }
      turn.assistants.push(message);
    }
    return next;
  }, [messages]);

  if (loading) {
    return (
      <div className="loading-block">
        <span className="spinner" />
        <span>Restoring session…</span>
      </div>
    );
  }

  return (
    <>
      <div className="thread" ref={scroller} onScroll={onScroll}>
        <div className="thread-inner">
          {turns.map((turn, index) => {
            const isLast = index === turns.length - 1;
            const active = busy && isLast;
            const hasVisible = turn.assistants.some((message) => !message.superseded);
            return (
              <div className="turn" key={turn.key}>
                {turn.user && <UserMessage message={turn.user} />}
                {(hasVisible || active) && (
                  <AssistantTurn
                    messages={turn.assistants}
                    user={turn.user}
                    active={active}
                    streamingId={streamingId}
                    sessionId={sessionId}
                    canRetry={Boolean(turn.user) && isLast && !busy}
                    onRetry={onRetry}
                    onOpenSlides={onOpenSlides}
                    onOpenDesigns={onOpenDesigns}
                    onOpenArtifacts={onOpenArtifacts}
                    onOpenAttached={onOpenAttached}
                    onOpenSubAgents={onOpenSubAgent ?? (() => {})}
                    onOpenAcpAgents={onOpenAcpAgent ?? (() => {})}
                    onOpenUrl={openUrl}
                    onSendMessage={onSendMessage}
                  />
                )}
              </div>
            );
          })}
          {busy && turns.length === 0 && (
            <AssistantTurn
              messages={[]}
              active
              streamingId={null}
              sessionId={sessionId}
              onOpenSlides={onOpenSlides}
              onOpenDesigns={onOpenDesigns}
              onOpenArtifacts={onOpenArtifacts}
              onOpenAttached={onOpenAttached}
              onOpenSubAgents={onOpenSubAgent ?? (() => {})}
              onOpenAcpAgents={onOpenAcpAgent ?? (() => {})}
              onOpenUrl={openUrl}
            />
          )}
          {messages.length === 0 && !busy && (
            <div className="empty" style={{ textAlign: "center", paddingTop: 60 }}>
              Send a message to start.
            </div>
          )}
        </div>
      </div>
      {showJump && (
        <button
          className="jump"
          onClick={() => {
            pinned.current = true;
            setShowJump(false);
            scrollToBottom(true);
          }}
        >
          Jump to latest
        </button>
      )}
    </>
  );
}
