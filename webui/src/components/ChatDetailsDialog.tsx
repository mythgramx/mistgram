import { useEffect, useMemo, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import { formatTokens } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import type { MessageView, SessionMeta } from "../lib/types.ts";

interface Props {
  open: boolean;
  session: SessionMeta;
  messages: MessageView[];
  providerName?: string | null;
  onClose: () => void;
}

function formatDate(ts: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? "mono" : undefined}>{value}</dd>
    </div>
  );
}

export function ChatDetailsDialog({ open, session, messages, providerName, onClose }: Props) {
  const [copied, setCopied] = useState(false);
  const visible = useMemo(() => messages.filter((message) => !message.superseded), [messages]);
  const counts = useMemo(() => {
    const user = visible.filter((message) => message.role === "user").length;
    const assistant = visible.filter((message) => message.role === "assistant").length;
    const toolCalls = visible.reduce((count, message) => count + (message.toolCalls?.length ?? 0), 0);
    return { user, assistant, toolCalls };
  }, [visible]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!open) return null;

  const copyAll = async () => {
    const ok = await copyText(JSON.stringify({ session, messages }, null, 2));
    if (ok) setCopied(true);
  };

  return (
    <div className="confirm-overlay" onClick={onClose}>
      <div className="confirm-dialog details-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Chat details">
        <div className="details-head">
          <div>
            <div className="confirm-title">Chat details</div>
            <div className="details-subtitle">Everything Mistgram knows about this session.</div>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="details-body">
          <dl className="settings-meta">
            <Row label="Session ID" value={session.id} mono />
            <Row label="Title" value={session.title || "New chat"} />
            <Row label="Status" value={`${session.status}${session.running ? " · running" : ""}`} />
            <Row label="Archived" value={session.archived ? "Yes" : "No"} />
            <Row label="Workspace" value={session.workspace} mono />
            <Row label="Provider" value={providerName ?? session.providerId ?? "—"} />
            <Row label="Model" value={session.modelId ?? "—"} mono />
            <Row label="Created" value={formatDate(session.createdAt)} />
            <Row label="Updated" value={formatDate(session.updatedAt)} />
            <Row label="Context window" value={session.contextWindow ? formatTokens(session.contextWindow) : "—"} />
            <Row label="Prompt tokens" value={formatTokens(session.usage.prompt)} />
            <Row label="Completion tokens" value={formatTokens(session.usage.completion)} />
            <Row label="Total tokens" value={formatTokens(session.usage.total)} />
            <Row label="Messages" value={String(visible.length)} />
            <Row label="User messages" value={String(counts.user)} />
            <Row label="Assistant messages" value={String(counts.assistant)} />
            <Row label="Tool calls" value={String(counts.toolCalls)} />
            <Row label="Last event seq" value={String(session.lastSeq)} />
            <Row label="Persisted seq" value={String(session.persistedSeq)} />
            <Row label="Queued messages" value={String(session.queued)} />
          </dl>
        </div>

        <div className="details-actions">
          <button className="btn" onClick={() => void copyAll()}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? "Copied" : "Copy JSON"}
          </button>
          <button className="btn primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
