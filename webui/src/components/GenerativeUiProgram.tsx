import { Component, useCallback, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { Renderer, type ActionEvent, type OpenUIError } from "@openuidev/react-lang";
import { ThemeProvider } from "@openuidev/intelligent-ui-library";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { copyText } from "../lib/clipboard.ts";
import { library } from "../lib/generative-ui/library.ts";
import { loadUiState, saveUiState } from "../lib/generative-ui/state.ts";
import { generativeUiTheme } from "../lib/generative-ui/theme.ts";

interface Props {
  /** The OpenUI Lang program, as it streams. */
  code: string;
  /** True while the message is still being generated. */
  streaming: boolean;
  /** Sends `@ToAssistant` (and button labels) as the user's next message. */
  onSendMessage?: (text: string) => void;
  onOpenUrl?: (url: string) => void;
  /** Where this program's form and `$var` state is remembered across a refresh. */
  stateKey?: string;
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** A generated component threw: keep the rest of the transcript alive. */
class UiBoundary extends Component<{ children: ReactNode; resetKey: string }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn("generative UI failed to render", error, info.componentStack);
  }

  componentDidUpdate(previous: { resetKey: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) return <UiFallback code={this.props.resetKey} reason="The interface stopped while rendering." />;
    return this.props.children;
  }
}

function UiFallback({ code, reason }: { code: string; reason: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="genui-fallback" role="note">
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{reason}</span>
      <button type="button" className="genui-fallback-toggle" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {open ? "Hide" : "Show"} OpenUI Lang
        <ChevronDown size={12} aria-hidden="true" className={open ? "rotated" : undefined} />
      </button>
      {open && <pre className="genui-fallback-code">{code}</pre>}
    </div>
  );
}

/**
 * One OpenUI Lang program inside an assistant message. `Renderer` owns the streaming parser,
 * so components appear as soon as their statements are complete; the program stays interactive
 * once the message is done. Actions are routed to the app: `@ToAssistant` becomes a real user
 * message, `@OpenUrl` opens a guarded http(s) tab, `@CopyToClipboard` copies.
 */
export function GenerativeUiProgram({ code, streaming, onSendMessage, onOpenUrl, stateKey }: Props) {
  const [errors, setErrors] = useState<OpenUIError[]>([]);
  const lastErrorKey = useRef("");
  // Read once per program: hydrating on every render would fight the user's input.
  const [initialState] = useState(() => (stateKey ? loadUiState(stateKey) : undefined));

  useEffect(() => {
    lastErrorKey.current = "";
    setErrors([]);
  }, [code]);

  const handleErrors = useCallback((next: OpenUIError[]) => {
    const key = next.map((error) => `${error.code}:${error.message}`).join("|");
    if (key === lastErrorKey.current) return;
    lastErrorKey.current = key;
    setErrors(next);
  }, []);

  const handleStateUpdate = useCallback(
    (state: Record<string, unknown>) => {
      if (stateKey) saveUiState(stateKey, state);
    },
    [stateKey],
  );

  const handleAction = useCallback(
    (event: ActionEvent) => {
      if (event.type === "continue_conversation") {
        const message = typeof event.params?.message === "string" ? event.params.message : event.humanFriendlyMessage;
        if (message?.trim()) onSendMessage?.(message.trim());
        return;
      }
      if (event.type === "open_url") {
        const url = httpUrl(event.params?.url);
        if (!url) return;
        if (onOpenUrl) onOpenUrl(url);
        else window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
      if (event.type === "CopyToClipboard") {
        const text = event.params?.text;
        if (typeof text === "string") void copyText(text);
      }
    },
    [onOpenUrl, onSendMessage],
  );

  // Warnings mean the program still renders, and a reference that resolves later in the
  // stream is not a failure either; anything left at the end is.
  const failed = !streaming && errors.some((error) => error.code !== "render-error" && error.severity !== "warning");

  return (
    <div className={`genui${streaming ? " is-streaming" : ""}`} data-generative-ui>
      <ThemeProvider mode="dark" darkTheme={generativeUiTheme}>
        <UiBoundary resetKey={code}>
          <Renderer
            response={code}
            library={library}
            isStreaming={streaming}
            initialState={initialState}
            onStateUpdate={handleStateUpdate}
            onAction={handleAction}
            onError={handleErrors}
            publishObservability={false}
          />
        </UiBoundary>
      </ThemeProvider>
      {failed && <UiFallback code={code} reason="This interface could not be rendered completely." />}
    </div>
  );
}
