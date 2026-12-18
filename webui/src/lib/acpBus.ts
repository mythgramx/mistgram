type Handler = (runId: string) => void;

const handlers = new Set<Handler>();

/** Ask the active chat to reveal an external ACP agent run in the side panel. */
export function requestOpenAcpRun(runId: string) {
  for (const handler of handlers) handler(runId);
}

export function onOpenAcpRunRequest(handler: Handler): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}
