type Handler = (runId: string) => void;

const handlers = new Set<Handler>();

/** Ask the active chat to reveal a sub-agent run in the side panel. */
export function requestOpenSubAgent(runId: string) {
  for (const handler of handlers) handler(runId);
}

export function onOpenSubAgentRequest(handler: Handler): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}
