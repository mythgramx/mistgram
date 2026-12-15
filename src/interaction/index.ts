import { newId } from "../util/ids.ts";
import type {
  UserInputAnswer,
  UserInputItem,
  UserInputKind,
  UserInputQuestion,
  UserInputState,
  UserInputValue,
} from "../session/events.ts";

const DEFAULT_TIMEOUT_MS = 3 * 60 * 1000;

export interface UserInputOutcome {
  status: "submitted" | "rejected" | "skipped" | "timeout" | "cancelled";
  values?: UserInputValue[];
  answers?: UserInputAnswer[];
}

interface PendingUserInput {
  state: UserInputState;
  sessionId: string;
  timer: NodeJS.Timeout;
  resolve: (outcome: UserInputOutcome) => void;
}

const pending = new Map<string, PendingUserInput>();

function timeoutMs(): number {
  const configured = Number(process.env.MYTHGRAM_INPUT_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
}

function settle(id: string, outcome: UserInputOutcome): boolean {
  const request = pending.get(id);
  if (!request) return false;
  pending.delete(id);
  clearTimeout(request.timer);
  request.state.status = outcome.status;
  request.state.values = outcome.values;
  request.state.answers = outcome.answers;
  request.resolve(outcome);
  return true;
}

export function createUserInputRequest(input: {
  sessionId: string;
  toolCallId: string;
  kind: UserInputKind;
  items?: UserInputItem[];
  questions?: UserInputQuestion[];
  plan?: string;
}): { request: UserInputState; result: Promise<UserInputOutcome> } {
  const id = newId("input");
  const state: UserInputState = {
    requestId: id,
    toolCallId: input.toolCallId,
    kind: input.kind,
    status: "pending",
    createdAt: Date.now(),
    ...(input.items ? { items: input.items } : {}),
    ...(input.questions ? { questions: input.questions } : {}),
    ...(input.plan ? { plan: input.plan } : {}),
  };
  const result = new Promise<UserInputOutcome>((resolve) => {
    const timer = setTimeout(() => settle(id, { status: "timeout" }), timeoutMs());
    timer.unref?.();
    pending.set(id, { state, sessionId: input.sessionId, timer, resolve });
  });
  return { request: state, result };
}

export function respondToUserInput(
  sessionId: string,
  requestId: string,
  response: UserInputOutcome,
): boolean {
  const request = pending.get(requestId);
  if (!request || request.sessionId !== sessionId) return false;
  return settle(requestId, response);
}

export function cancelUserInput(requestId: string, status: "cancelled" | "timeout" = "cancelled"): boolean {
  return settle(requestId, { status });
}

export function cancelSessionUserInputs(sessionId: string): void {
  for (const [id, request] of pending) {
    if (request.sessionId === sessionId) settle(id, { status: "cancelled" });
  }
}

export function isUserInputPending(requestId: string): boolean {
  return pending.has(requestId);
}

export function pendingUserInputCount(sessionId?: string): number {
  if (!sessionId) return pending.size;
  let count = 0;
  for (const request of pending.values()) if (request.sessionId === sessionId) count += 1;
  return count;
}

export const USER_INPUT_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
