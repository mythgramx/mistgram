import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bot } from "lucide-react";
import { api } from "../lib/api.ts";
import { isMobileInput } from "../lib/device.ts";
import { clearDraft, HOME_DRAFT_KEY, usePersistentDraft } from "../lib/drafts.ts";
import type { Attachment, CustomAgent, SettingsResponse } from "../lib/types.ts";
import { PromptBox } from "../components/PromptBox.tsx";

interface Props {
  settings: SettingsResponse | null;
  sidebarOpen: boolean;
  onOpenSettings: () => void;
  refreshSessions: () => void;
  refreshSettings: () => void;
}

export function Home({ settings, sidebarOpen, onOpenSettings, refreshSessions, refreshSettings }: Props) {
  const navigate = useNavigate();
  const mobileInput = useRef(isMobileInput()).current;
  const [text, setText] = usePersistentDraft(HOME_DRAFT_KEY);
  const [workspace, setWorkspace] = useState(settings?.settings.default_workspace ?? "");
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>([]);
  const [agent, setAgent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .customAgents()
      .then((res) => setCustomAgents(res.customAgents))
      .catch(() => {});
  }, []);

  const currentWorkspace = workspace || settings?.settings.default_workspace || "";
  const providerId = settings?.settings.default_provider ?? null;
  const modelId = settings?.settings.default_model ?? null;
  const provider = settings?.providers.find((p) => p.id === providerId) ?? null;
  const providerName = provider?.name ?? null;

  const submit = async (value: string, attachments: Attachment[]) => {
    if (!value && attachments.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const { session } = await api.createSession({
        workspace: currentWorkspace,
        providerId,
        modelId,
        customAgent: agent || null,
      });
      clearDraft(HOME_DRAFT_KEY);
      refreshSessions();
      navigate(`/chat/session=${session.id}`, { state: { draft: value, attachments } });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const changeModel = async (nextProviderId: string, nextModelId: string) => {
    setError(null);
    try {
      await api.saveSettings({ default_provider: nextProviderId, default_model: nextModelId });
      refreshSettings();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="home">
      {!sidebarOpen && (
        <div className="home-brand">
          <span className="home-brand-name">Mistgram</span>
          <span className="home-brand-version">V1</span>
        </div>
      )}

      <div className="home-inner">
        <div className="hero">
          <h1>What should Mistgram do?</h1>
        </div>

        {customAgents.length > 0 && (
          <div className="home-agent-row">
            <span className="home-agent-label">
              <Bot size={14} /> Agent
            </span>
            <select
              className="home-agent-select"
              value={agent}
              onChange={(event) => setAgent(event.target.value)}
              aria-label="Choose the agent for this chat"
            >
              <option value="">Default agent</option>
              {customAgents.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <PromptBox
          value={text}
          onChange={setText}
          onSubmit={submit}
          busy={false}
          workspace={currentWorkspace}
          onWorkspaceChange={(path) => {
            setWorkspace(path);
            void api.setDefaultWorkspace(path).then(refreshSettings);
          }}
          providerId={providerId}
          providerName={providerName}
          provider={provider}
          modelId={modelId}
          onModelSelect={(nextProviderId, nextModelId) => void changeModel(nextProviderId, nextModelId)}
          onOpenSettings={onOpenSettings}
          uploadSession="unsorted"
          autoFocus
        />

        {error && <div className="error-box">{error}</div>}

        <div className="prompt-hint">
          {busy
            ? "Starting session…"
            : mobileInput
              ? "Tap send to submit"
              : "Enter to send · Shift+Enter for a new line"}
        </div>
      </div>
    </div>
  );
}
