// Minimal ACP agent for the client tests: newline-delimited JSON-RPC over stdio.
// No SDK import, so it also proves the client speaks the wire protocol, not a shared object graph.
import { createInterface } from "node:readline";

const lines = createInterface({ input: process.stdin });
let nextSession = 0;
let nextRequest = 0;
const sessions = new Map();
const pendingRequests = new Map();

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function respondError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function update(sessionId, payload) {
  notify("session/update", { sessionId, update: payload });
}

function finish(session, id, stopReason) {
  if (session.pendingPromptId === id) session.pendingPromptId = undefined;
  respond(id, { stopReason });
}

function handlePrompt(message) {
  const sessionId = message.params.sessionId;
  const session = sessions.get(sessionId);
  if (!session) {
    respondError(message.id, -32602, `Unknown session ${sessionId}`);
    return;
  }
  const prompt = (message.params.prompt ?? [])
    .map((block) => (block && block.type === "text" ? block.text : ""))
    .join("\n");
  session.pendingPromptId = message.id;
  session.cancelled = false;

  if (prompt.includes("INTERRUPT")) {
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: "working on it" },
    });
    return;
  }

  if (prompt.includes("FAIL")) {
    respondError(message.id, -32000, "the fake provider exploded");
    return;
  }

  if (prompt.includes("PERMISSION")) {
    const requestId = `perm-${++nextRequest}`;
    pendingRequests.set(requestId, (result) => {
      const optionId = result?.outcome?.optionId ?? "none";
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Run the test suite",
        kind: "execute",
        status: "pending",
        rawInput: { command: "npm test" },
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: `approved via ${optionId}` } }],
      });
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "tests finished" },
      });
      finish(session, message.id, "end_turn");
    });
    send({
      jsonrpc: "2.0",
      id: requestId,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: {
          toolCallId: "call-1",
          title: "Run the test suite",
          kind: "execute",
          status: "pending",
          rawInput: { command: "npm test" },
        },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    return;
  }

  setTimeout(() => {
    if (session.cancelled) return;
    update(sessionId, {
      sessionUpdate: "agent_thought_chunk",
      messageId: "m1",
      content: { type: "text", text: "considering" },
    });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: "hello " },
    });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: prompt.includes("ECHO-SESSION") ? `session=${sessionId}` : "from fake agent" },
    });
    finish(session, message.id, "end_turn");
  }, 10);
}

lines.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }

  if (message.id !== undefined && message.method === undefined) {
    const handler = pendingRequests.get(message.id);
    if (handler) {
      pendingRequests.delete(message.id);
      handler(message.result, message.error);
    }
    return;
  }

  if (message.id === undefined) {
    if (message.method === "session/cancel") {
      const session = sessions.get(message.params?.sessionId);
      if (session?.pendingPromptId !== undefined) {
        session.cancelled = true;
        const id = session.pendingPromptId;
        session.pendingPromptId = undefined;
        respond(id, { stopReason: "cancelled" });
      }
    }
    return;
  }

  switch (message.method) {
    case "initialize":
      respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { image: false, audio: false, embeddedContext: false } },
        agentInfo: { name: "fake-acp-agent", title: "Fake Agent", version: "0.1.0" },
        authMethods: [],
      });
      return;
    case "session/new": {
      const sessionId = `fake-session-${++nextSession}`;
      sessions.set(sessionId, { pendingPromptId: undefined, cancelled: false });
      respond(message.id, { sessionId });
      return;
    }
    case "session/prompt":
      handlePrompt(message);
      return;
    case "session/close":
      sessions.delete(message.params?.sessionId);
      respond(message.id, {});
      return;
    default:
      respondError(message.id, -32601, `Method not found: ${message.method}`);
  }
});

process.stdin.on("end", () => process.exit(0));
