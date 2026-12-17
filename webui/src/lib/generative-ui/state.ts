/**
 * Form and binding state for generated pages, kept per message in sessionStorage.
 *
 * OpenUI hands us the raw state map on every field change (`$vars` and form fields). Without
 * persisting it, a refresh rebuilds the page from the program's initial values and the user
 * loses every slider, tab and text field they touched. sessionStorage is the right scope: it
 * survives a reload, dies with the tab, and keeps each side-by-side pane independent.
 */

const PREFIX = "mistgram.genui.";
const MAX_BYTES = 32 * 1024;

export function stateStorageKey(sessionId: string | undefined, messageId: string, index: number): string {
  return `${PREFIX}${sessionId ?? "chat"}:${messageId}:${index}`;
}

export function loadUiState(key: string): Record<string, unknown> | undefined {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function saveUiState(key: string, state: Record<string, unknown>): void {
  try {
    if (!Object.keys(state).length) {
      window.sessionStorage.removeItem(key);
      return;
    }
    const raw = JSON.stringify(state);
    if (raw.length > MAX_BYTES) return;
    window.sessionStorage.setItem(key, raw);
  } catch {
    // Private mode or a full quota: a page that forgets its state still renders.
  }
}

export function clearUiState(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // nothing to clear
  }
}
