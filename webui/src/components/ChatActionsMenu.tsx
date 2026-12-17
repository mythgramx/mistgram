import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  Archive,
  ArchiveRestore,
  Bug,
  Check,
  Columns2,
  Copy,
  Eraser,
  FileDown,
  FileJson,
  GitFork,
  Info,
  MessageSquarePlus,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  Printer,
  Search,
  Trash2,
} from "lucide-react";

interface Props {
  pinned: boolean;
  archived: boolean;
  onRename: () => void;
  onTogglePin: () => Promise<void> | void;
  onArchive: () => Promise<void> | void;
  onFork: () => Promise<void> | void;
  onNewChat: () => void;
  onViewDetails: () => void;
  onExport: () => void;
  onDownload: () => Promise<void> | void;
  onSideBySide: () => void;
  onSearch: () => void;
  onPrint: () => void;
  onReport: () => void;
  onClear: () => void;
  onCopyLink: () => Promise<boolean>;
  onDelete: () => void;
  /** Multi-agent chats have no fork/JSON export and no side-by-side pane. */
  teamMode?: boolean;
}

/** Vertical three-dot menu in the chat header. */
export function ChatActionsMenu({
  pinned,
  archived,
  onRename,
  onTogglePin,
  onArchive,
  onFork,
  onNewChat,
  onViewDetails,
  onExport,
  onDownload,
  onSideBySide,
  onSearch,
  onPrint,
  onReport,
  onClear,
  onCopyLink,
  onDelete,
  teamMode = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  const toggle = () => {
    if (!open) {
      setCopied(false);
      setError(null);
    }
    setOpen((value) => !value);
  };

  const run = async (action: () => Promise<void> | void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setOpen(false);
      triggerRef.current?.focus();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const act = (action: () => void) => {
    setOpen(false);
    action();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (event.key === "ArrowDown") next = (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = (current - 1 + items.length) % items.length;
    else if (event.key === "End") next = items.length - 1;
    items[next]?.focus();
  };

  const copyLink = async () => {
    setError(null);
    try {
      if (!(await onCopyLink())) {
        setError("Could not copy the link.");
        return;
      }
      setCopied(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2500);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const disabled = busy;

  return (
    <div className="chat-actions" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`icon-btn${open ? " active" : ""}`}
        onClick={toggle}
        title="Chat options"
        aria-label="Chat options"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <MoreVertical size={18} />
      </button>

      {open && (
        <div
          ref={menuRef}
          className="chat-actions-menu"
          role="menu"
          aria-label="Chat options"
          onKeyDown={onMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            className="chat-actions-item"
            disabled={disabled}
            onClick={() => act(onRename)}
          >
            <Pencil size={16} /> Rename chat
          </button>
          <button
            type="button"
            role="menuitem"
            className="chat-actions-item"
            disabled={disabled}
            onClick={() => void run(onTogglePin)}
          >
            {pinned ? <PinOff size={16} /> : <Pin size={16} />} {pinned ? "Unpin chat" : "Pin chat"}
          </button>
          <button
            type="button"
            role="menuitem"
            className="chat-actions-item"
            disabled={disabled}
            onClick={() => void run(onArchive)}
          >
            {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}{" "}
            {archived ? "Unarchive chat" : "Archive chat"}
          </button>
          {!teamMode && (
            <button
              type="button"
              role="menuitem"
              className="chat-actions-item"
              disabled={disabled}
              onClick={() => void run(onFork)}
            >
              <GitFork size={16} /> Fork chat
            </button>
          )}

          <div className="chat-actions-sep" />

          <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onViewDetails)}>
            <Info size={16} /> View chat details
          </button>
          <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onExport)}>
            <FileDown size={16} /> Export chat
          </button>
          {!teamMode && (
            <>
              <button
                type="button"
                role="menuitem"
                className="chat-actions-item"
                disabled={disabled}
                onClick={() => void run(onDownload)}
              >
                <FileJson size={16} /> Download chat
              </button>
              <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onSideBySide)}>
                <Columns2 size={16} /> Side by side
              </button>
            </>
          )}
          <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onSearch)}>
            <Search size={16} /> Search in chat
          </button>
          <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onPrint)}>
            <Printer size={16} /> Print conversation
          </button>

          <div className="chat-actions-sep" />

          <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onNewChat)}>
            <MessageSquarePlus size={16} /> New chat
          </button>
          <button
            type="button"
            role="menuitem"
            className="chat-actions-item"
            disabled={disabled}
            onClick={() => void copyLink()}
          >
            {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Link copied" : "Copy session link"}
          </button>

          <div className="chat-actions-sep" />

          <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onReport)}>
            <Bug size={16} /> Report a problem
          </button>
          <button type="button" role="menuitem" className="chat-actions-item" onClick={() => act(onClear)}>
            <Eraser size={16} /> Clear conversation
          </button>
          <button
            type="button"
            role="menuitem"
            className="chat-actions-item danger"
            disabled={disabled}
            onClick={() => act(onDelete)}
          >
            <Trash2 size={16} /> Delete chat
          </button>

          {error && <div className="chat-actions-error">{error}</div>}
        </div>
      )}
    </div>
  );
}
