import { useEffect, useRef, useState } from "react";
import { api, formatBytes } from "../lib/api.ts";
import { isMobileInput } from "../lib/device.ts";
import type { Attachment } from "../lib/types.ts";
import { ArrowUp, CirclePlus, Folder, ListPlus, Paperclip, Square } from "lucide-react";
import { ModelPicker } from "./ModelPicker.tsx";
import { ProviderLogo, type ProviderLogoSource } from "./ProviderLogo.tsx";
import { StopPebble } from "./StopPebble.tsx";
import { WorkspacePicker } from "./WorkspacePicker.tsx";

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text: string, attachments: Attachment[]) => void;
  busy?: boolean;
  onAbort?: () => void;
  workspace: string;
  onWorkspaceChange: (path: string) => void;
  providerId: string | null;
  providerName?: string | null;
  provider?: ProviderLogoSource | null;
  modelId: string | null;
  onModelSelect: (providerId: string, modelId: string) => void;
  onOpenSettings: () => void;
  uploadSession: string;
  placeholder?: string;
  autoFocus?: boolean;
}

export function PromptBox({
  value,
  onChange,
  onSubmit,
  busy,
  onAbort,
  workspace,
  onWorkspaceChange,
  providerId,
  providerName,
  provider,
  modelId,
  onModelSelect,
  onOpenSettings,
  uploadSession,
  placeholder,
  autoFocus,
}: Props) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const mobileInput = useRef(isMobileInput()).current;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (autoFocus) textarea.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [value]);

  useEffect(() => {
    if (!addMenuOpen) return;
    const close = () => setAddMenuOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAddMenuOpen(false);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [addMenuOpen]);

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const res = await api.upload(uploadSession, Array.from(files));
      setAttachments((prev) => [...prev, ...res.attachments]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
      if (folderInput.current) folderInput.current.value = "";
    }
  };

  const hasContent = Boolean(value.trim() || attachments.length);

  const submit = () => {
    if (!hasContent) return;
    onSubmit(value.trim(), attachments);
    setAttachments([]);
  };

  const closePickers = () => {
    setPickerOpen(false);
    setModelPickerOpen(false);
    setAddMenuOpen(false);
  };

  return (
    <div
      className="prompt"
      onClick={(e) => {
        e.stopPropagation();
        if (!(e.target as HTMLElement).closest(".add-menu-wrap")) setAddMenuOpen(false);
      }}
    >
      {attachments.length > 0 && (
        <div className="attachments">
          {attachments.map((a) => (
            <span key={a.id} className="attachment" title={a.path}>
              <Paperclip size={14} />
              <span>{a.name}</span>
              <span style={{ color: "#5c5c5c" }}>{formatBytes(a.size)}</span>
              <button onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))} title="Remove">
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        ref={textarea}
        value={value}
        placeholder={placeholder ?? "Give the agent a task…"}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !mobileInput) {
            e.preventDefault();
            submit();
          }
        }}
      />

      <div className="prompt-bar">
        <input ref={fileInput} type="file" hidden onChange={(e) => void upload(e.target.files)} />
        <input
          ref={folderInput}
          type="file"
          hidden
          multiple
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => void upload(e.target.files)}
        />

        <div className="add-menu-wrap">
          <button
            className="icon-btn"
            title="Add files"
            aria-label="Add files"
            aria-haspopup="menu"
            aria-expanded={addMenuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setAddMenuOpen((open) => !open);
            }}
            disabled={uploading}
          >
            <CirclePlus size={19} />
          </button>
          {addMenuOpen && (
            <div className="add-menu" role="menu">
              <button
                role="menuitem"
                onClick={() => {
                  setAddMenuOpen(false);
                  fileInput.current?.click();
                }}
              >
                <Paperclip size={17} />
                <span>Upload file</span>
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setAddMenuOpen(false);
                  folderInput.current?.click();
                }}
              >
                <Folder size={17} />
                <span>Upload folder</span>
              </button>
            </div>
          )}
        </div>

        <button
          className="icon-btn"
          title={`Workspace: ${workspace}`}
          aria-label="Change workspace"
          onClick={(e) => {
            e.stopPropagation();
            setAddMenuOpen(false);
            setModelPickerOpen(false);
            setPickerOpen((open) => !open);
          }}
        >
          <Folder size={19} />
        </button>

        <button
          className="chip"
          onClick={(e) => {
            e.stopPropagation();
            setAddMenuOpen(false);
            setPickerOpen(false);
            setModelPickerOpen((open) => !open);
          }}
          title={provider ? `${provider.name} · ${modelId ?? "Select model"}` : "Change model"}
        >
          {provider && <ProviderLogo provider={provider} size={18} />}
          <span className="chip-label">{modelId ?? "Select model"}</span>
        </button>

        <div className="prompt-actions">
          {busy && hasContent && (
            <button
              type="button"
              className="queue-btn"
              onClick={submit}
              disabled={uploading}
              title="Add to queue"
              aria-label="Add to queue"
            >
              <ListPlus size={15} />
              <span>Add to queue</span>
            </button>
          )}
          {busy ? (
            <button
              type="button"
              className="send-btn stop"
              onClick={() => onAbort?.()}
              title="Stop agent"
              aria-label="Stop agent"
            >
              <StopPebble />
              <Square className="stop-glyph" size={19} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className="send-btn"
              onClick={submit}
              disabled={!hasContent}
              title="Send message"
              aria-label="Send message"
            >
              <ArrowUp size={19} />
            </button>
          )}
        </div>
      </div>

      {(pickerOpen || modelPickerOpen) && (
        <div className="picker-overlay" onClick={closePickers}>
          <div className="picker-shell" onClick={(e) => e.stopPropagation()}>
            {pickerOpen && (
              <WorkspacePicker
                current={workspace}
                onPick={(path) => {
                  onWorkspaceChange(path);
                  setPickerOpen(false);
                }}
                onClose={() => setPickerOpen(false)}
              />
            )}
            {modelPickerOpen && (
              <ModelPicker
                providerId={providerId}
                providerName={providerName}
                currentModelId={modelId}
                onPick={(nextModelId) => {
                  if (providerId) onModelSelect(providerId, nextModelId);
                  setModelPickerOpen(false);
                }}
                onClose={() => setModelPickerOpen(false)}
                onManage={() => {
                  setModelPickerOpen(false);
                  onOpenSettings();
                }}
              />
            )}
          </div>
        </div>
      )}

      {(error || uploading) && <div className="hint" style={{ paddingTop: 6 }}>{uploading ? "Uploading…" : error}</div>}
    </div>
  );
}
