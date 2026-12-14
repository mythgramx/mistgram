import { useEffect, useRef, useState } from "react";

const PREFIX = "mistgram.draft.";

export const HOME_DRAFT_KEY = `${PREFIX}home`;

export function chatDraftKey(id: string): string {
  return `${PREFIX}chat.${id}`;
}

export function readDraft(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable (private mode/quota); the composer still works in memory.
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}

/** Controlled textarea value that survives a refresh, keyed per page or chat. */
export function usePersistentDraft(key: string) {
  const [value, setValue] = useState(() => readDraft(key));
  const keyRef = useRef(key);

  useEffect(() => {
    if (keyRef.current !== key) {
      keyRef.current = key;
      setValue(readDraft(key));
      return;
    }
    writeDraft(key, value);
  }, [key, value]);

  return [value, setValue] as const;
}
