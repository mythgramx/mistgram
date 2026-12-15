import { useEffect, useState } from "react";
import { Ban, Check, Eye, Loader2, Pencil, SkipForward, X } from "lucide-react";
import { api } from "../lib/api.ts";
import type { UserInputState } from "../lib/types.ts";
import { Markdown } from "./Markdown.tsx";

export function UserInputCard({ sessionId, input }: { sessionId: string; input: UserInputState }) {
  const items = input.items ?? [];
  const questions = input.questions ?? [];
  const [values, setValues] = useState<string[]>(() => items.map(() => ""));
  const [rejected, setRejected] = useState<boolean[]>(() => items.map(() => false));
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
  const [skipped, setSkipped] = useState<boolean[]>(() => questions.map(() => false));
  const [customOpen, setCustomOpen] = useState<boolean[]>(() => questions.map(() => false));
  const [planText, setPlanText] = useState(() => input.plan ?? "");
  const [editingPlan, setEditingPlan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setValues((input.items ?? []).map(() => ""));
    setRejected((input.items ?? []).map(() => false));
    setAnswers((input.questions ?? []).map(() => ""));
    setSkipped((input.questions ?? []).map(() => false));
    setCustomOpen((input.questions ?? []).map(() => false));
    setPlanText(input.plan ?? "");
    setEditingPlan(false);
    setBusy(false);
    setError(null);
  }, [input.requestId]);

  const pending = input.status === "pending";
  const expired = pending && Date.now() - input.createdAt > 3 * 60 * 1000;

  const send = async (body: Parameters<typeof api.respondToInput>[2]) => {
    setBusy(true);
    setError(null);
    try {
      await api.respondToInput(sessionId, input.requestId, body);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!pending && input.kind === "plan") {
    const finalPlan = input.values?.find((value) => !value.rejected)?.value?.trim() || input.plan || "";
    const edited = finalPlan.replace(/\s+/g, " ") !== (input.plan ?? "").replace(/\s+/g, " ");
    const approved = input.status === "submitted";
    const statusLabel = input.status === "rejected" || input.status === "cancelled" ? "cancelled" : input.status === "timeout" ? "timed out" : input.status;
    return (
      <div className="user-input-card resolved plan-card">
        <div className="user-input-head">
          {approved ? <Check size={14} /> : <Ban size={14} />}
          <span>{approved ? (edited ? "Plan approved with edits" : "Plan approved") : "Plan review closed"}</span>
          {!approved && <span className="user-input-status">{statusLabel}</span>}
        </div>
        {approved && finalPlan && (
          <div className="plan-body">
            <Markdown text={finalPlan} />
          </div>
        )}
        {input.status === "timeout" && <div className="user-input-note">This plan review timed out after 3 minutes.</div>}
        {input.status === "cancelled" && <div className="user-input-note">This plan review was cancelled.</div>}
        {input.status === "rejected" && <div className="user-input-note">You cancelled this plan.</div>}
      </div>
    );
  }

  if (!pending) {
    const valuesList = input.values ?? [];
    const answerList = input.answers ?? [];
    return (
      <div className="user-input-card resolved">
        <div className="user-input-head">
          <Check size={14} />
          <span>{input.kind === "form" ? "Information provided" : "Questions answered"}</span>
          <span className="user-input-status">{input.status}</span>
        </div>
        {input.status === "submitted" && input.kind === "form" && (
          <div className="user-input-summary">
            {valuesList.map((value) => (
              <div className="user-input-summary-row" key={`${value.index}-${value.request}`}>
                <span>{value.request}</span>
                <strong>{value.rejected ? "Rejected" : value.value || "—"}</strong>
              </div>
            ))}
          </div>
        )}
        {input.status === "submitted" && input.kind === "questions" && (
          <div className="user-input-summary">
            {answerList.map((answer) => (
              <div className="user-input-summary-row" key={`${answer.index}-${answer.question}`}>
                <span>{answer.question}</span>
                <strong>{answer.skipped ? "Skipped" : answer.answer || "—"}</strong>
              </div>
            ))}
          </div>
        )}
        {input.status === "timeout" && <div className="user-input-note">This request timed out after 3 minutes.</div>}
        {input.status === "cancelled" && <div className="user-input-note">This request was cancelled.</div>}
        {input.status === "rejected" && <div className="user-input-note">You rejected this request.</div>}
        {input.status === "skipped" && <div className="user-input-note">You skipped these questions.</div>}
      </div>
    );
  }

  if (expired) {
    return (
      <div className="user-input-card">
        <div className="user-input-head">
          <Ban size={14} />
          <span>This request expired</span>
        </div>
        <div className="user-input-note">No response was received within 3 minutes.</div>
      </div>
    );
  }

  if (input.kind === "plan") {
    const plan = planText.trim();
    return (
      <div className="user-input-card plan-card">
        <div className="user-input-head">
          <span>Plan review</span>
          <span className="user-input-hint">Approve, edit, or cancel. The agent waits up to 3 minutes.</span>
        </div>
        {editingPlan ? (
          <textarea
            className="plan-editor"
            value={planText}
            onChange={(event) => setPlanText(event.target.value)}
            rows={12}
            spellCheck={false}
            disabled={busy}
            aria-label="Edit plan"
          />
        ) : (
          <div className="plan-body">
            <Markdown text={planText} />
          </div>
        )}
        {error && <div className="error-box user-input-error">{error}</div>}
        <div className="user-input-actions">
          <button type="button" className="btn" onClick={() => void send({ action: "reject" })} disabled={busy}>
            <Ban size={13} /> Cancel
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setEditingPlan((value) => !value)}
            disabled={busy}
            aria-pressed={editingPlan}
          >
            {editingPlan ? <Eye size={13} /> : <Pencil size={13} />} {editingPlan ? "Preview" : "Edit"}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void send({ action: "submit", values: [{ index: 0, request: "plan", value: plan }] })}
            disabled={busy || !plan}
          >
            {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Approve plan
          </button>
        </div>
      </div>
    );
  }

  const formReady = items.every((_, index) => rejected[index] || values[index]?.trim());
  const questionsReady = questions.every((_, index) => skipped[index] || answers[index]?.trim());

  return (
    <div className="user-input-card">
      <div className="user-input-head">
        <span>{input.kind === "form" ? "Information needed" : "Question"}</span>
        <span className="user-input-hint">The agent is waiting for your response.</span>
      </div>

      {input.kind === "form" ? (
        <div className="user-input-form">
          {items.map((item, index) => (
            <div className={`user-input-item${rejected[index] ? " rejected" : ""}`} key={`${index}-${item.request}`}>
              <label htmlFor={`${input.requestId}-${index}`}>{item.request}</label>
              <div className="user-input-row">
                <input
                  id={`${input.requestId}-${index}`}
                  value={values[index] ?? ""}
                  onChange={(event) =>
                    setValues((current) => current.map((value, valueIndex) => (valueIndex === index ? event.target.value : value)))
                  }
                  placeholder={item.placeholder}
                  disabled={busy || rejected[index]}
                />
                <button
                  type="button"
                  className={`user-input-reject${rejected[index] ? " active" : ""}`}
                  onClick={() =>
                    setRejected((current) => current.map((value, valueIndex) => (valueIndex === index ? !value : value)))
                  }
                  disabled={busy}
                  title={rejected[index] ? "Undo reject" : "Reject this item"}
                >
                  {rejected[index] ? <Check size={13} /> : <X size={13} />}
                  <span>{rejected[index] ? "Undo" : "Reject"}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="user-input-questions">
          {questions.map((question, index) => (
            <div className={`user-input-question${skipped[index] ? " skipped" : ""}`} key={`${index}-${question.question}`}>
              <div className="user-input-question-title">{question.question}</div>
              <p className="user-input-question-context">{question.context}</p>
              <div className="user-input-options">
                {question.options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`user-input-option${answers[index] === option ? " active" : ""}`}
                    onClick={() => {
                      setAnswers((current) => current.map((value, valueIndex) => (valueIndex === index ? option : value)));
                      setSkipped((current) => current.map((value, valueIndex) => (valueIndex === index ? false : value)));
                      setCustomOpen((current) => current.map((value, valueIndex) => (valueIndex === index ? false : value)));
                    }}
                    disabled={busy || skipped[index]}
                  >
                    {option}
                  </button>
                ))}
                <button
                  type="button"
                  className={`user-input-option custom${customOpen[index] ? " active" : ""}`}
                  onClick={() =>
                    setCustomOpen((current) => current.map((value, valueIndex) => (valueIndex === index ? !value : value)))
                  }
                  disabled={busy || skipped[index]}
                >
                  Custom answer
                </button>
                <button
                  type="button"
                  className={`user-input-skip${skipped[index] ? " active" : ""}`}
                  onClick={() =>
                    setSkipped((current) => current.map((value, valueIndex) => (valueIndex === index ? !value : value)))
                  }
                  disabled={busy}
                  title={skipped[index] ? "Undo skip" : "Skip this question"}
                >
                  <SkipForward size={13} />
                  <span>{skipped[index] ? "Undo" : "Skip"}</span>
                </button>
              </div>
              {customOpen[index] && !skipped[index] && (
                <input
                  className="user-input-custom"
                  value={answers[index] ?? ""}
                  onChange={(event) =>
                    setAnswers((current) => current.map((value, valueIndex) => (valueIndex === index ? event.target.value : value)))
                  }
                  placeholder="Type your answer…"
                  disabled={busy}
                  autoFocus
                />
              )}
            </div>
          ))}
        </div>
      )}

      {error && <div className="error-box user-input-error">{error}</div>}

      <div className="user-input-actions">
        <button
          type="button"
          className="btn"
          onClick={() => void send({ action: input.kind === "form" ? "reject" : "skip" })}
          disabled={busy}
        >
          <Ban size={13} /> {input.kind === "form" ? "Reject all" : "Skip all"}
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={() =>
            void send(
              input.kind === "form"
                ? {
                    action: "submit",
                    values: items.map((item, index) => ({
                      index,
                      request: item.request,
                      value: rejected[index] ? "" : values[index] ?? "",
                      rejected: rejected[index],
                    })),
                  }
                : {
                    action: "submit",
                    answers: questions.map((question, index) => ({
                      index,
                      question: question.question,
                      answer: skipped[index] ? "" : answers[index] ?? "",
                      skipped: skipped[index],
                    })),
                  },
            )
          }
          disabled={busy || (input.kind === "form" ? !formReady : !questionsReady)}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Done
        </button>
      </div>
    </div>
  );
}
