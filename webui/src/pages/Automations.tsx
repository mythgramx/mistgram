import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  CalendarClock,
  Check,
  Clock,
  Copy,
  ExternalLink,
  History,
  KeyRound,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Square,
  Trash2,
  TriangleAlert,
  Webhook,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import { connectGlobal } from "../lib/ws.ts";
import type {
  Automation,
  AutomationDraft,
  AutomationRun,
  AutomationRunStatus,
  AutomationsResponse,
  ScheduleIntervalUnit,
  ScheduleTrigger,
  ScheduleTriggerKind,
  ScheduleWebhook,
  WebhookAuthMode,
  WebhookFilterOperator,
} from "../lib/types.ts";
import { WorkspacePicker } from "../components/WorkspacePicker.tsx";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const FREQUENCIES: { id: ScheduleTriggerKind; label: string; hint: string }[] = [
  { id: "once", label: "Once", hint: "Run a single time at a chosen date and time." },
  { id: "interval", label: "Interval", hint: "Repeat every N minutes, hours or days." },
  { id: "daily", label: "Daily", hint: "Every day at a fixed local time." },
  { id: "weekly", label: "Weekly", hint: "On chosen weekdays at a fixed local time." },
  { id: "monthly", label: "Monthly", hint: "On a chosen day of each month." },
  { id: "cron", label: "Cron", hint: "A custom 5-field cron expression." },
];

const CRON_PRESETS: { label: string; expression: string }[] = [
  { label: "Every 5 minutes", expression: "*/5 * * * *" },
  { label: "Every 15 minutes", expression: "*/15 * * * *" },
  { label: "Hourly", expression: "0 * * * *" },
  { label: "Every 6 hours", expression: "0 */6 * * *" },
  { label: "Weekdays at 09:00", expression: "0 9 * * 1-5" },
  { label: "Mondays at 09:00", expression: "0 9 * * 1" },
  { label: "First of the month", expression: "0 0 1 * *" },
];

const FILTER_OPERATORS: { id: WebhookFilterOperator; label: string }[] = [
  { id: "equals", label: "equals" },
  { id: "not_equals", label: "does not equal" },
  { id: "contains", label: "contains" },
  { id: "starts_with", label: "starts with" },
  { id: "matches", label: "matches regex" },
  { id: "exists", label: "exists" },
];

const AUTH_MODES: { id: WebhookAuthMode; label: string; hint: string }[] = [
  { id: "secret", label: "Secret URL", hint: "The URL itself is the credential. Keep it private." },
  { id: "hmac", label: "HMAC signature", hint: "Senders sign the raw body with a shared secret." },
  { id: "header", label: "Header token", hint: "Senders must send a fixed header value." },
];

const STATUS_LABEL: Record<AutomationRunStatus, string> = {
  running: "running",
  success: "succeeded",
  error: "failed",
  aborted: "stopped",
  interrupted: "interrupted",
  skipped: "skipped",
};

const TRIGGER_LABEL: Record<AutomationRun["trigger"], string> = {
  schedule: "schedule",
  manual: "manual",
  webhook: "webhook",
  test: "test event",
};

type Filter = "all" | "active" | "paused" | "normal" | "webhook";

function absoluteUrl(path: string | null): string {
  return path ? `${window.location.origin}${path}` : "";
}

function relative(ms: number | null): string {
  if (!ms) return "never";
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const units: [number, string][] = [
    [86_400_000, "d"],
    [3_600_000, "h"],
    [60_000, "m"],
    [1_000, "s"],
  ];
  for (const [size, label] of units) {
    if (abs >= size) {
      const value = Math.round(abs / size);
      return diff > 0 ? `in ${value}${label}` : `${value}${label} ago`;
    }
  }
  return "just now";
}

function formatMoment(ms: number | null, timeZone: string, withDate = true): string {
  if (!ms) return "—";
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      ...(withDate ? { dateStyle: "medium" as const } : {}),
      timeStyle: "short",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return `${minutes}m ${seconds}s`;
}

function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function emptyWebhook(): ScheduleWebhook {
  return {
    secret: "",
    authMode: "secret",
    signatureHeader: "X-Signature-256",
    hmacSecret: "",
    headerName: "X-Webhook-Token",
    headerValue: "",
    methods: ["POST"],
    eventHeader: "X-Event",
    filter: null,
    cooldownSeconds: 0,
    maxRunsPerHour: 0,
    idempotencyHeader: "Idempotency-Key",
    idempotencyWindowSeconds: 0,
    appendPayload: true,
  };
}

function emptyDraft(timezone: string, workspace: string): AutomationDraft {
  return {
    name: "",
    description: "",
    prompt: "",
    method: "normal",
    enabled: true,
    agent: null,
    workspace,
    trigger: {
      kind: "daily",
      timezone,
      at: null,
      every: 15,
      unit: "minutes",
      time: "09:00",
      weekdays: [1, 2, 3, 4, 5],
      dayOfMonth: 1,
      expression: "0 9 * * 1-5",
      startAt: null,
      endAt: null,
    },
    webhook: emptyWebhook(),
    maxRuntimeMinutes: 60,
  };
}

function draftFrom(automation: Automation): AutomationDraft {
  return {
    name: automation.name,
    description: automation.description,
    prompt: automation.prompt,
    method: automation.method,
    enabled: automation.enabled,
    agent: automation.agent,
    workspace: automation.workspace,
    trigger: { ...automation.trigger },
    webhook: automation.webhook
      ? {
          ...automation.webhook,
          methods: [...automation.webhook.methods],
          filter: automation.webhook.filter ? { ...automation.webhook.filter } : null,
        }
      : emptyWebhook(),
    maxRuntimeMinutes: automation.maxRuntimeMinutes,
  };
}

export function AutomationsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<AutomationsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ automation: Automation | null } | null>(null);
  const [history, setHistory] = useState<Automation | null>(null);
  const [pending, setPending] = useState<{ kind: "delete" | "rotate"; automation: Automation } | null>(null);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [agents, setAgents] = useState<string[]>([]);
  const noticeTimer = useRef<number | null>(null);

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 6_000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.automations();
      setData(res);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, [load]);

  useEffect(() => {
    api
      .customAgents()
      .then((res) => setAgents(res.customAgents.map((agent) => agent.name)))
      .catch(() => {});
  }, []);

  // The scheduler runs in the backend, so refresh on its events instead of polling.
  useEffect(() => {
    let timer: number | null = null;
    const disconnect = connectGlobal((event) => {
      if (event.type !== "schedule" && event.type !== "schedule_run") return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(true), 250);
    });
    return () => {
      disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [load]);

  useEffect(() => {
    if (!menuId) return;
    const onPointer = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest(".auto-menu-wrap")) return;
      setMenuId(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuId(null);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuId]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pendingBusy) setPending(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pending, pendingBusy]);

  const schedules = data?.schedules ?? [];
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return schedules.filter((schedule) => {
      if (filter === "active" && !schedule.enabled) return false;
      if (filter === "paused" && schedule.enabled) return false;
      if (filter === "normal" && schedule.method !== "normal") return false;
      if (filter === "webhook" && schedule.method !== "webhook") return false;
      if (!term) return true;
      return (
        schedule.name.toLowerCase().includes(term) ||
        schedule.description.toLowerCase().includes(term) ||
        schedule.prompt.toLowerCase().includes(term) ||
        schedule.summary.toLowerCase().includes(term)
      );
    });
  }, [schedules, query, filter]);

  const act = async (id: string, action: () => Promise<unknown>, message?: string) => {
    setBusyId(id);
    setError(null);
    try {
      await action();
      if (message) flash(message);
      await load(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const confirmPending = async () => {
    if (!pending) return;
    setPendingBusy(true);
    try {
      if (pending.kind === "delete") {
        await api.deleteAutomation(pending.automation.id);
        flash(`Deleted “${pending.automation.name}”.`);
      } else {
        await api.rotateAutomationSecret(pending.automation.id);
        flash("New webhook secret generated. Update the sender with the new URL.");
      }
      setPending(null);
      await load(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPendingBusy(false);
    }
  };

  const counts = data?.counts;
  // The soonest run belongs to one automation, so show it in that automation's timezone.
  const nextUp = schedules.find((schedule) => schedule.nextRunAt != null && schedule.nextRunAt === data?.nextRunAt);
  const nextZone = nextUp?.trigger.timezone ?? data?.timezone ?? "UTC";

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Automations</h1>
          <p>Run prompts on a schedule, or let an incoming webhook start the work.</p>
        </div>
        <button
          className="btn primary"
          onClick={() => setEditor({ automation: null })}
          disabled={!data}
        >
          <Plus size={15} /> New automation
        </button>
      </header>

      <main className="settings-main">
        <div className="auto-inner">
          <div className="settings-summary">
            <div className="settings-summary-item">
              <span>Automations</span>
              <strong>{counts?.total ?? 0}</strong>
            </div>
            <div className="settings-summary-item">
              <span>Active</span>
              <strong>
                {counts?.enabled ?? 0}
                {counts?.running ? ` · ${counts.running} running` : ""}
              </strong>
            </div>
            <div className="settings-summary-item">
              <span>Next run</span>
              <strong>
                {data?.nextRunAt
                  ? `${formatMoment(data.nextRunAt, nextZone)} · ${relative(data.nextRunAt)}`
                  : "Nothing scheduled"}
              </strong>
            </div>
          </div>

          {notice && (
            <div className="auto-notice">
              <Check size={14} />
              <span>{notice}</span>
              <button className="icon-btn" onClick={() => setNotice(null)} title="Dismiss">
                <X size={14} />
              </button>
            </div>
          )}
          {error && (
            <div className="auto-alert">
              <TriangleAlert size={14} />
              <span>{error}</span>
              <button className="icon-btn" onClick={() => setError(null)} title="Dismiss">
                <X size={14} />
              </button>
            </div>
          )}

          <div className="auto-toolbar">
            <label className="auto-search">
              <Search size={14} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search automations"
                aria-label="Search automations"
              />
            </label>
            <div className="auto-filters" role="tablist" aria-label="Filter automations">
              {(
                [
                  ["all", "All"],
                  ["active", "Active"],
                  ["paused", "Paused"],
                  ["normal", "Scheduled"],
                  ["webhook", "Webhook"],
                ] as [Filter, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={filter === id}
                  className={`auto-filter${filter === id ? " active" : ""}`}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button className="icon-btn" onClick={() => void load(true)} title="Refresh">
              <RefreshCw size={16} />
            </button>
          </div>

          {loading && !data ? (
            <div className="auto-skeleton-grid" aria-label="Loading automations">
              {Array.from({ length: 6 }).map((_, index) => (
                <div className="auto-skeleton" key={index} />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="auto-empty">
              <CalendarClock size={22} />
              <h3>{schedules.length ? "No automations match this filter" : "No automations yet"}</h3>
              <p>
                {schedules.length
                  ? "Try another search or filter."
                  : "Schedule a prompt, or create a webhook endpoint an external service can call."}
              </p>
              {!schedules.length && (
                <button className="btn primary" onClick={() => setEditor({ automation: null })}>
                  <Plus size={15} /> New automation
                </button>
              )}
            </div>
          ) : (
            <div className="auto-grid">
              {filtered.map((schedule) => (
                <article className="auto-card" key={schedule.id}>
                  <div className="auto-card-head">
                    <span className={`auto-method ${schedule.method}`} aria-hidden="true">
                      {schedule.method === "webhook" ? <Webhook size={15} /> : <CalendarClock size={15} />}
                    </span>
                    <div className="auto-card-title">
                      <div className="auto-card-name-row">
                        <strong className="auto-card-name" title={schedule.name}>
                          {schedule.name}
                        </strong>
                        <span className={`auto-badge ${schedule.enabled ? "active" : "paused"}`}>
                          {schedule.enabled ? "active" : "paused"}
                        </span>
                        {schedule.activeRun && <span className="auto-badge running">running</span>}
                      </div>
                      <span className="auto-card-sub" title={schedule.summary}>
                        {schedule.summary}
                      </span>
                    </div>
                    <div className="auto-menu-wrap">
                      <button
                        type="button"
                        className={`icon-btn${menuId === schedule.id ? " active" : ""}`}
                        aria-haspopup="menu"
                        aria-expanded={menuId === schedule.id}
                        aria-label={`Options for ${schedule.name}`}
                        onClick={() => setMenuId((current) => (current === schedule.id ? null : schedule.id))}
                      >
                        <MoreHorizontal size={16} />
                      </button>
                      {menuId === schedule.id && (
                        <div className="auto-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuId(null);
                              void act(
                                schedule.id,
                                () =>
                                  schedule.enabled
                                    ? api.disableAutomation(schedule.id)
                                    : api.enableAutomation(schedule.id),
                                schedule.enabled ? "Automation paused." : "Automation activated.",
                              );
                            }}
                          >
                            {schedule.enabled ? <Pause size={14} /> : <Play size={14} />}
                            {schedule.enabled ? "Pause" : "Activate"}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuId(null);
                              setHistory(schedule);
                            }}
                          >
                            <History size={14} /> Run history
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuId(null);
                              void act(
                                schedule.id,
                                () => api.duplicateAutomation(schedule.id),
                                "Duplicated as a paused copy.",
                              );
                            }}
                          >
                            <Copy size={14} /> Duplicate
                          </button>
                          {schedule.method === "webhook" && schedule.webhookUrl && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuId(null);
                                  void copyText(absoluteUrl(schedule.webhookUrl)).then((ok) =>
                                    flash(ok ? "Webhook URL copied." : "Could not copy the URL."),
                                  );
                                }}
                              >
                                <Copy size={14} /> Copy webhook URL
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                disabled={Boolean(schedule.activeRun)}
                                onClick={() => {
                                  setMenuId(null);
                                  void act(schedule.id, () => api.testAutomation(schedule.id), "Test event sent.");
                                }}
                              >
                                <Send size={14} /> Send test event
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuId(null);
                                  setPending({ kind: "rotate", automation: schedule });
                                }}
                              >
                                <KeyRound size={14} /> Rotate secret
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            className="danger"
                            onClick={() => {
                              setMenuId(null);
                              setPending({ kind: "delete", automation: schedule });
                            }}
                          >
                            <Trash2 size={14} /> Delete
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {schedule.description && <p className="auto-card-desc">{schedule.description}</p>}

                  <div className="auto-card-meta">
                    <div className="auto-meta-row">
                      <Clock size={12} />
                      <span>
                        {schedule.method === "webhook"
                          ? schedule.enabled
                            ? "Listening for events"
                            : "Endpoint paused"
                          : schedule.nextRunAt
                            ? `Next ${formatMoment(schedule.nextRunAt, schedule.trigger.timezone)}`
                            : "No next run"}
                      </span>
                    </div>
                    <div className="auto-meta-row">
                      <History size={12} />
                      <span>
                        Last {relative(schedule.lastRunAt)}
                        {schedule.lastStatus ? ` · ${STATUS_LABEL[schedule.lastStatus]}` : ""}
                        {schedule.runCount ? ` · ${schedule.runCount} run${schedule.runCount === 1 ? "" : "s"}` : ""}
                      </span>
                    </div>
                    {schedule.agent && (
                      <div className="auto-meta-row">
                        <span className="auto-meta-key">Agent</span>
                        <span>{schedule.agent}</span>
                      </div>
                    )}
                    {schedule.lastError && !schedule.activeRun && (
                      <div className="auto-meta-row error" title={schedule.lastError}>
                        <TriangleAlert size={12} />
                        <span>{schedule.lastError}</span>
                      </div>
                    )}
                  </div>

                  <div className="auto-card-actions">
                    {schedule.activeRun ? (
                      <button
                        className="btn"
                        disabled={busyId === schedule.id}
                        onClick={() =>
                          void act(schedule.id, () => api.stopAutomation(schedule.id), "Run stopped.")
                        }
                      >
                        <Square size={13} /> Stop
                      </button>
                    ) : (
                      <button
                        className="btn"
                        disabled={busyId === schedule.id}
                        onClick={() =>
                          void act(schedule.id, () => api.runAutomation(schedule.id), "Run started.")
                        }
                      >
                        <Play size={13} /> Run now
                      </button>
                    )}
                    <button className="btn" onClick={() => setEditor({ automation: schedule })}>
                      <Pencil size={13} /> Edit
                    </button>
                    <button className="btn" onClick={() => setHistory(schedule)}>
                      <History size={13} /> History
                    </button>
                    {(schedule.activeRun?.sessionId ?? schedule.lastRun?.sessionId) && (
                      <button
                        className="btn"
                        title="Open the latest run's chat"
                        onClick={() =>
                          navigate(`/chat/session=${schedule.activeRun?.sessionId ?? schedule.lastRun?.sessionId}`)
                        }
                      >
                        <ExternalLink size={13} /> Chat
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </main>

      {editor && data && (
        <AutomationEditor
          initial={editor.automation}
          timezone={data.timezone}
          timezones={data.timezones}
          workspace={data.defaultWorkspace}
          agents={agents}
          onClose={() => setEditor(null)}
          onSaved={(schedule) => {
            setEditor(null);
            flash(
              editor.automation
                ? `Saved “${schedule.name}”.`
                : schedule.method === "webhook"
                  ? "Webhook created. Copy its URL from the card menu."
                  : `“${schedule.name}” is scheduled.`,
            );
            void load(true);
          }}
        />
      )}

      {history && (
        <HistoryDialog
          automation={history}
          onClose={() => setHistory(null)}
          onOpenChat={(sessionId) => navigate(`/chat/session=${sessionId}`)}
        />
      )}

      {pending && (
        <div className="confirm-overlay" onClick={() => !pendingBusy && setPending(null)}>
          <div
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="confirm-title">
              {pending.kind === "delete" ? "Delete automation?" : "Rotate webhook secret?"}
            </div>
            <p className="confirm-text">
              {pending.kind === "delete"
                ? `“${pending.automation.name}” and its run history will be removed. Chats it already started stay in the sidebar.`
                : "The current URL stops working immediately. Every sender must be updated with the new URL."}
            </p>
            <div className="confirm-actions">
              <button className="btn" onClick={() => setPending(null)} disabled={pendingBusy}>
                Cancel
              </button>
              <button
                className={`btn ${pending.kind === "delete" ? "danger" : "primary"}`}
                onClick={() => void confirmPending()}
                disabled={pendingBusy}
              >
                {pendingBusy ? "Working…" : pending.kind === "delete" ? "Delete" : "Rotate"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- editor ---------------------------------------------------------------

interface EditorProps {
  initial: Automation | null;
  timezone: string;
  timezones: string[];
  workspace: string;
  agents: string[];
  onClose: () => void;
  onSaved: (automation: Automation) => void;
}

function AutomationEditor({ initial, timezone, timezones, workspace, agents, onClose, onSaved }: EditorProps) {
  const [draft, setDraft] = useState<AutomationDraft>(() =>
    initial ? draftFrom(initial) : emptyDraft(timezone, workspace),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<number[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy && !pickerOpen) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, pickerOpen, onClose]);

  const patch = (next: Partial<AutomationDraft>) => setDraft((current) => ({ ...current, ...next }));
  const patchTrigger = (next: Partial<ScheduleTrigger>) =>
    setDraft((current) => ({ ...current, trigger: { ...current.trigger, ...next } }));
  const patchWebhook = (next: Partial<ScheduleWebhook>) =>
    setDraft((current) => ({ ...current, webhook: { ...(current.webhook ?? emptyWebhook()), ...next } }));

  // Preview the next occurrences while the editor is filled in.
  useEffect(() => {
    if (draft.method !== "normal") {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    const trigger = draft.trigger;
    const incomplete =
      (trigger.kind === "once" && !trigger.at) ||
      (trigger.kind === "cron" && !trigger.expression?.trim()) ||
      (trigger.kind === "weekly" && !trigger.weekdays?.length);
    if (incomplete) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .previewAutomation(trigger, 5)
        .then((res) => {
          if (cancelled) return;
          setPreview(res.nextRuns);
          setPreviewError(null);
        })
        .catch((err: Error) => {
          if (cancelled) return;
          setPreview(null);
          setPreviewError(err.message);
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draft.method, draft.trigger]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: AutomationDraft = {
        ...draft,
        webhook: draft.method === "webhook" ? draft.webhook : null,
      };
      const res = initial
        ? await api.updateAutomation(initial.id, body)
        : await api.createAutomation(body);
      onSaved(res.schedule);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const trigger = draft.trigger;
  const webhook = draft.webhook ?? emptyWebhook();
  const webhookUrl = initial?.webhookUrl ? absoluteUrl(initial.webhookUrl) : "";

  return (
    <>
      <div className="confirm-overlay" onClick={() => !busy && onClose()}>
        <div
          className="confirm-dialog auto-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={initial ? "Edit automation" : "New automation"}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="details-head">
            <div>
              <div className="confirm-title">{initial ? "Edit automation" : "New automation"}</div>
              <p className="auto-dialog-sub">
                The prompt runs as a new chat, so every run appears in the sidebar like any other chat.
              </p>
            </div>
            <button className="icon-btn" onClick={onClose} disabled={busy} title="Close">
              <X size={16} />
            </button>
          </div>

          <div className="auto-dialog-body">
            <section className="auto-section">
              <h3>Automation</h3>
              <div className="auto-row">
                <label className="field">
                  <span>Name</span>
                  <input
                    autoFocus
                    value={draft.name}
                    onChange={(event) => patch({ name: event.target.value })}
                    placeholder="Nightly dependency review"
                    maxLength={120}
                    disabled={busy}
                  />
                </label>
                <label className="field">
                  <span>Run as</span>
                  <select
                    value={draft.agent ?? ""}
                    onChange={(event) => patch({ agent: event.target.value || null })}
                    disabled={busy}
                  >
                    <option value="">Default agent</option>
                    {agents.map((agent) => (
                      <option key={agent} value={agent}>
                        {agent}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="field">
                <span>Description</span>
                <input
                  value={draft.description}
                  onChange={(event) => patch({ description: event.target.value })}
                  placeholder="What this automation is for (optional)"
                  maxLength={2000}
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>Prompt</span>
                <textarea
                  className="auto-prompt"
                  value={draft.prompt}
                  onChange={(event) => patch({ prompt: event.target.value })}
                  placeholder="Review the open pull requests and post a summary to the team channel."
                  rows={5}
                  disabled={busy}
                />
              </label>
              <div className="auto-row">
                <label className="field">
                  <span>Workspace</span>
                  <div className="auto-workspace">
                    <input
                      value={draft.workspace}
                      onChange={(event) => patch({ workspace: event.target.value })}
                      spellCheck={false}
                      disabled={busy}
                    />
                    <button className="btn" type="button" onClick={() => setPickerOpen(true)} disabled={busy}>
                      Browse
                    </button>
                  </div>
                </label>
                <label className="field">
                  <span>Stop a run after (minutes, 0 = never)</span>
                  <input
                    type="number"
                    min={0}
                    max={1440}
                    value={draft.maxRuntimeMinutes}
                    onChange={(event) => patch({ maxRuntimeMinutes: Number(event.target.value) })}
                    disabled={busy}
                  />
                </label>
              </div>
            </section>

            <section className="auto-section">
              <h3>Trigger</h3>
              <div className="auto-freq" role="tablist" aria-label="Automation method">
                <button
                  type="button"
                  role="tab"
                  aria-selected={draft.method === "normal"}
                  className={draft.method === "normal" ? "active" : ""}
                  onClick={() => patch({ method: "normal" })}
                  disabled={busy}
                >
                  <CalendarClock size={13} /> Schedule
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={draft.method === "webhook"}
                  className={draft.method === "webhook" ? "active" : ""}
                  onClick={() => patch({ method: "webhook" })}
                  disabled={busy}
                >
                  <Webhook size={13} /> Webhook
                </button>
              </div>

              {draft.method === "normal" ? (
                <>
                  <div className="auto-freq" role="tablist" aria-label="Frequency">
                    {FREQUENCIES.map((frequency) => (
                      <button
                        key={frequency.id}
                        type="button"
                        role="tab"
                        aria-selected={trigger.kind === frequency.id}
                        className={trigger.kind === frequency.id ? "active" : ""}
                        onClick={() => {
                          const next: Partial<ScheduleTrigger> = { kind: frequency.id };
                          if (frequency.id === "once" && !trigger.at) {
                            next.at = localDateTimeValue(new Date(Date.now() + 3_600_000));
                          }
                          patchTrigger(next);
                        }}
                        disabled={busy}
                      >
                        {frequency.label}
                      </button>
                    ))}
                  </div>
                  <p className="auto-hint">{FREQUENCIES.find((entry) => entry.id === trigger.kind)?.hint}</p>

                  {trigger.kind === "once" && (
                    <label className="field">
                      <span>Run at</span>
                      <input
                        type="datetime-local"
                        value={trigger.at ?? ""}
                        onChange={(event) => patchTrigger({ at: event.target.value || null })}
                        disabled={busy}
                      />
                    </label>
                  )}

                  {trigger.kind === "interval" && (
                    <div className="auto-row">
                      <label className="field">
                        <span>Every</span>
                        <input
                          type="number"
                          min={1}
                          max={100000}
                          value={trigger.every ?? 1}
                          onChange={(event) => patchTrigger({ every: Number(event.target.value) })}
                          disabled={busy}
                        />
                      </label>
                      <label className="field">
                        <span>Unit</span>
                        <select
                          value={trigger.unit ?? "minutes"}
                          onChange={(event) =>
                            patchTrigger({ unit: event.target.value as ScheduleIntervalUnit })
                          }
                          disabled={busy}
                        >
                          <option value="minutes">Minutes</option>
                          <option value="hours">Hours</option>
                          <option value="days">Days</option>
                        </select>
                      </label>
                    </div>
                  )}

                  {trigger.kind === "daily" && (
                    <label className="field">
                      <span>Time of day</span>
                      <input
                        type="time"
                        value={trigger.time ?? "09:00"}
                        onChange={(event) => patchTrigger({ time: event.target.value })}
                        disabled={busy}
                      />
                    </label>
                  )}

                  {trigger.kind === "weekly" && (
                    <>
                      <div className="auto-field-block">
                        <span className="auto-label">Weekdays</span>
                        <div className="auto-weekdays">
                          {WEEKDAYS.map((label, index) => {
                            const selected = (trigger.weekdays ?? []).includes(index);
                            return (
                              <button
                                key={label}
                                type="button"
                                aria-pressed={selected}
                                className={`auto-weekday${selected ? " active" : ""}`}
                                onClick={() => {
                                  const current = trigger.weekdays ?? [];
                                  const next = selected
                                    ? current.filter((day) => day !== index)
                                    : [...current, index].sort((a, b) => a - b);
                                  patchTrigger({ weekdays: next });
                                }}
                                disabled={busy}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <label className="field">
                        <span>Time of day</span>
                        <input
                          type="time"
                          value={trigger.time ?? "09:00"}
                          onChange={(event) => patchTrigger({ time: event.target.value })}
                          disabled={busy}
                        />
                      </label>
                    </>
                  )}

                  {trigger.kind === "monthly" && (
                    <div className="auto-row">
                      <label className="field">
                        <span>Day of month</span>
                        <input
                          type="number"
                          min={1}
                          max={31}
                          value={trigger.dayOfMonth ?? 1}
                          onChange={(event) => patchTrigger({ dayOfMonth: Number(event.target.value) })}
                          disabled={busy}
                        />
                      </label>
                      <label className="field">
                        <span>Time of day</span>
                        <input
                          type="time"
                          value={trigger.time ?? "09:00"}
                          onChange={(event) => patchTrigger({ time: event.target.value })}
                          disabled={busy}
                        />
                      </label>
                    </div>
                  )}

                  {trigger.kind === "cron" && (
                    <>
                      <label className="field">
                        <span>Cron expression (minute hour day month weekday)</span>
                        <input
                          className="auto-mono"
                          value={trigger.expression ?? ""}
                          onChange={(event) => patchTrigger({ expression: event.target.value })}
                          placeholder="0 9 * * 1-5"
                          spellCheck={false}
                          disabled={busy}
                        />
                      </label>
                      <div className="auto-chips">
                        {CRON_PRESETS.map((preset) => (
                          <button
                            key={preset.expression}
                            type="button"
                            className="auto-chip"
                            onClick={() => patchTrigger({ expression: preset.expression })}
                            disabled={busy}
                            title={preset.expression}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  <div className="auto-row">
                    <label className="field">
                      <span>Timezone</span>
                      <input
                        list="automation-timezones"
                        value={trigger.timezone}
                        onChange={(event) => patchTrigger({ timezone: event.target.value })}
                        spellCheck={false}
                        disabled={busy}
                      />
                    </label>
                    <div className="auto-bounds">
                      <label className="field">
                        <span>Start date (optional)</span>
                        <input
                          type="datetime-local"
                          value={trigger.startAt ?? ""}
                          onChange={(event) => patchTrigger({ startAt: event.target.value || null })}
                          disabled={busy}
                        />
                      </label>
                      <label className="field">
                        <span>End date (optional)</span>
                        <input
                          type="datetime-local"
                          value={trigger.endAt ?? ""}
                          onChange={(event) => patchTrigger({ endAt: event.target.value || null })}
                          disabled={busy}
                        />
                      </label>
                    </div>
                  </div>
                  <datalist id="automation-timezones">
                    {timezones.map((zone) => (
                      <option key={zone} value={zone} />
                    ))}
                  </datalist>

                  <div className="auto-preview" aria-live="polite">
                    <span className="auto-label">Next runs</span>
                    {previewError ? (
                      <span className="auto-error">{previewError}</span>
                    ) : preview && preview.length ? (
                      preview.map((ms) => (
                        <span key={ms}>
                          {formatMoment(ms, trigger.timezone)} · {relative(ms)}
                        </span>
                      ))
                    ) : (
                      <span className="auto-hint">
                        Fill in the trigger to preview the next executions.
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {webhookUrl && (
                    <div className="auto-url">
                      <code title={webhookUrl}>{webhookUrl}</code>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void copyText(webhookUrl).then((ok) =>
                            setError(ok ? null : "Could not copy the URL."),
                          )
                        }
                      >
                        <Copy size={13} /> Copy
                      </button>
                    </div>
                  )}
                  <p className="auto-hint">
                    {webhookUrl
                      ? "Point the sending service at this URL. Rotate the secret from the card menu if it leaks."
                      : "The URL is generated when you save. Copy it from the card menu afterwards."}
                  </p>

                  <div className="auto-freq" role="tablist" aria-label="Webhook authentication">
                    {AUTH_MODES.map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        role="tab"
                        aria-selected={webhook.authMode === mode.id}
                        className={webhook.authMode === mode.id ? "active" : ""}
                        onClick={() => patchWebhook({ authMode: mode.id })}
                        disabled={busy}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                  <p className="auto-hint">{AUTH_MODES.find((mode) => mode.id === webhook.authMode)?.hint}</p>

                  {webhook.authMode === "hmac" && (
                    <div className="auto-row">
                      <label className="field">
                        <span>Signature header</span>
                        <input
                          value={webhook.signatureHeader}
                          onChange={(event) => patchWebhook({ signatureHeader: event.target.value })}
                          spellCheck={false}
                          disabled={busy}
                        />
                      </label>
                      <label className="field">
                        <span>HMAC secret (hex HMAC-SHA256 of the raw body)</span>
                        <input
                          value={webhook.hmacSecret}
                          onChange={(event) => patchWebhook({ hmacSecret: event.target.value })}
                          spellCheck={false}
                          disabled={busy}
                        />
                      </label>
                    </div>
                  )}

                  {webhook.authMode === "header" && (
                    <div className="auto-row">
                      <label className="field">
                        <span>Header name</span>
                        <input
                          value={webhook.headerName}
                          onChange={(event) => patchWebhook({ headerName: event.target.value })}
                          spellCheck={false}
                          disabled={busy}
                        />
                      </label>
                      <label className="field">
                        <span>Header value</span>
                        <input
                          value={webhook.headerValue}
                          onChange={(event) => patchWebhook({ headerValue: event.target.value })}
                          spellCheck={false}
                          disabled={busy}
                        />
                      </label>
                    </div>
                  )}

                  <div className="auto-row">
                    <div className="auto-field-block">
                      <span className="auto-label">Allowed methods</span>
                      <div className="auto-checks">
                        {(["POST", "GET"] as const).map((method) => (
                          <label className="auto-check" key={method}>
                            <input
                              type="checkbox"
                              checked={webhook.methods.includes(method)}
                              onChange={(event) => {
                                const next = event.target.checked
                                  ? [...webhook.methods, method]
                                  : webhook.methods.filter((entry) => entry !== method);
                                patchWebhook({ methods: next.length ? next : [method] });
                              }}
                              disabled={busy}
                            />
                            {method}
                          </label>
                        ))}
                      </div>
                    </div>
                    <label className="field">
                      <span>Event header</span>
                      <input
                        value={webhook.eventHeader}
                        onChange={(event) => patchWebhook({ eventHeader: event.target.value })}
                        spellCheck={false}
                        disabled={busy}
                      />
                    </label>
                  </div>

                  <div className="auto-field-block">
                    <span className="auto-label">Only run when (optional)</span>
                    <div className="auto-filter-row">
                      <input
                        className="auto-mono"
                        value={webhook.filter?.path ?? ""}
                        onChange={(event) =>
                          patchWebhook({
                            filter: event.target.value
                              ? { path: event.target.value, operator: webhook.filter?.operator ?? "equals", value: webhook.filter?.value ?? "" }
                              : null,
                          })
                        }
                        placeholder="payload path, e.g. action or issue.project.key"
                        spellCheck={false}
                        disabled={busy}
                      />
                      <select
                        value={webhook.filter?.operator ?? "equals"}
                        onChange={(event) =>
                          patchWebhook({
                            filter: {
                              path: webhook.filter?.path ?? "",
                              operator: event.target.value as WebhookFilterOperator,
                              value: webhook.filter?.value ?? "",
                            },
                          })
                        }
                        disabled={busy || !webhook.filter}
                      >
                        {FILTER_OPERATORS.map((operator) => (
                          <option key={operator.id} value={operator.id}>
                            {operator.label}
                          </option>
                        ))}
                      </select>
                      <input
                        value={webhook.filter?.value ?? ""}
                        onChange={(event) =>
                          patchWebhook({
                            filter: {
                              path: webhook.filter?.path ?? "",
                              operator: webhook.filter?.operator ?? "equals",
                              value: event.target.value,
                            },
                          })
                        }
                        placeholder="value"
                        disabled={busy || !webhook.filter || webhook.filter.operator === "exists"}
                      />
                    </div>
                  </div>

                  <div className="auto-row auto-row-three">
                    <label className="field">
                      <span>Cooldown (seconds)</span>
                      <input
                        type="number"
                        min={0}
                        max={86400}
                        value={webhook.cooldownSeconds}
                        onChange={(event) => patchWebhook({ cooldownSeconds: Number(event.target.value) })}
                        disabled={busy}
                      />
                    </label>
                    <label className="field">
                      <span>Max runs per hour (0 = unlimited)</span>
                      <input
                        type="number"
                        min={0}
                        max={100000}
                        value={webhook.maxRunsPerHour}
                        onChange={(event) => patchWebhook({ maxRunsPerHour: Number(event.target.value) })}
                        disabled={busy}
                      />
                    </label>
                    <label className="field">
                      <span>Duplicate window (seconds)</span>
                      <input
                        type="number"
                        min={0}
                        max={86400}
                        value={webhook.idempotencyWindowSeconds}
                        onChange={(event) =>
                          patchWebhook({ idempotencyWindowSeconds: Number(event.target.value) })
                        }
                        disabled={busy}
                      />
                    </label>
                  </div>

                  <div className="auto-row">
                    <label className="field">
                      <span>Idempotency header</span>
                      <input
                        value={webhook.idempotencyHeader}
                        onChange={(event) => patchWebhook({ idempotencyHeader: event.target.value })}
                        spellCheck={false}
                        disabled={busy}
                      />
                    </label>
                    <label className="auto-check auto-check-wide">
                      <input
                        type="checkbox"
                        checked={webhook.appendPayload}
                        onChange={(event) => patchWebhook({ appendPayload: event.target.checked })}
                        disabled={busy}
                      />
                      Append the payload to the prompt when it has no payload placeholder
                    </label>
                  </div>

                  <div className="auto-field-block">
                    <span className="auto-label">Prompt placeholders</span>
                    <div className="auto-chips">
                      {[
                        "{{payload}}",
                        "{{body}}",
                        "{{event}}",
                        "{{method}}",
                        "{{field:issue.title}}",
                        "{{header:X-Event}}",
                        "{{query:source}}",
                      ].map((token) => (
                        <span className="auto-chip" key={token}>
                          {token}
                        </span>
                      ))}
                    </div>
                    <p className="auto-hint">
                      Use these in the prompt to shape the message. The payload is appended automatically
                      when you do not reference it.
                    </p>
                  </div>
                </>
              )}
            </section>

            {error && (
              <div className="auto-alert">
                <TriangleAlert size={14} />
                <span>{error}</span>
              </div>
            )}
          </div>

          <div className="auto-dialog-foot">
            <label className="auto-check auto-foot-toggle">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => patch({ enabled: event.target.checked })}
                disabled={busy}
              />
              Active
            </label>
            <button className="btn" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => void save()} disabled={busy}>
              {busy ? "Saving…" : initial ? "Save changes" : "Create automation"}
            </button>
          </div>
        </div>
      </div>

      {pickerOpen && (
        <div className="picker-overlay" onClick={() => setPickerOpen(false)}>
          <div className="picker-shell" onClick={(event) => event.stopPropagation()}>
            <WorkspacePicker
              current={draft.workspace}
              onPick={(path) => {
                patch({ workspace: path });
                setPickerOpen(false);
              }}
              onClose={() => setPickerOpen(false)}
            />
          </div>
        </div>
      )}
    </>
  );
}

// ---- history --------------------------------------------------------------

function HistoryDialog({
  automation,
  onClose,
  onOpenChat,
}: {
  automation: Automation;
  onClose: () => void;
  onOpenChat: (sessionId: string) => void;
}) {
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .automationRuns(automation.id, 100)
      .then((res) => {
        if (!cancelled) setRuns(res.runs);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [automation.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const timezone = automation.trigger.timezone;

  return (
    <div className="confirm-overlay" onClick={onClose}>
      <div
        className="confirm-dialog auto-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Run history for ${automation.name}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="details-head">
          <div>
            <div className="confirm-title">Run history</div>
            <p className="auto-dialog-sub">
              {automation.name} · {automation.runCount} run{automation.runCount === 1 ? "" : "s"}
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>
        <div className="auto-dialog-body">
          {error && (
            <div className="auto-alert">
              <TriangleAlert size={14} />
              <span>{error}</span>
            </div>
          )}
          {runs === null ? (
            <div className="auto-run-list">
              {Array.from({ length: 4 }).map((_, index) => (
                <div className="auto-run auto-run-skeleton" key={index} />
              ))}
            </div>
          ) : runs.length === 0 ? (
            <p className="auto-hint">No runs yet. Use “Run now” to start one immediately.</p>
          ) : (
            <div className="auto-run-list">
              {runs.map((run) => (
                <div className="auto-run" key={run.id}>
                  <span className={`auto-run-status ${run.status}`} aria-hidden="true" />
                  <div className="auto-run-main">
                    <div className="auto-run-title">
                      {STATUS_LABEL[run.status]} · {TRIGGER_LABEL[run.trigger]} ·{" "}
                      {formatMoment(run.startedAt, timezone)}
                    </div>
                    <div className="auto-run-meta">
                      {run.durationMs !== null ? formatDuration(run.durationMs) : "running"}
                      {run.finishedAt ? ` · finished ${relative(run.finishedAt)}` : ""}
                    </div>
                    {run.error && <div className="auto-run-error">{run.error}</div>}
                    {(run.payload || run.prompt) && (
                      <details>
                        <summary>Details</summary>
                        {run.payload && <pre>{run.payload}</pre>}
                        {!run.payload && <pre>{run.prompt}</pre>}
                      </details>
                    )}
                  </div>
                  {run.sessionId && (
                    <button className="btn" onClick={() => onOpenChat(run.sessionId!)}>
                      Open chat
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
