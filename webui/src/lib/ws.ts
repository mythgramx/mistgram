export interface GlobalWsEvent {
  type:
    | "sessions"
    | "session_status"
    | "title"
    | "session_created"
    | "session_deleted"
    | "assets"
    | "subagent_run"
    | "acp_run"
    | "context_run"
    | "memory_run"
    | "team_chat"
    | "mcp"
    | "schedule"
    | "schedule_run"
    | "channel";
  sessionId?: string;
  status?: string;
  title?: string;
  sessions?: unknown[];
  asset?: "artifacts" | "slides" | "designs";
  id?: string;
  runId?: string;
  subAgent?: string;
  method?: string;
  agentId?: string;
}

/** Global stream for sidebar status/title updates, reconnecting with exponential backoff. */
export function connectGlobal(onEvent: (event: GlobalWsEvent) => void): () => void {
  let socket: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(`${protocol}://${location.host}/api/ws`);
    socket.onopen = () => {
      attempt = 0;
    };
    socket.onmessage = (event) => {
      try {
        onEvent(JSON.parse(event.data) as GlobalWsEvent);
      } catch {
        /* ignore */
      }
    };
    socket.onclose = () => {
      if (closed) return;
      const delay = Math.min(15_000, 400 * 2 ** Math.min(attempt++, 5));
      timer = setTimeout(open, delay);
    };
    socket.onerror = () => socket?.close();
  };

  open();

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    socket?.close();
  };
}
