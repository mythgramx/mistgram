const LEGACY_PREFIX = "mythgram.";
const CURRENT_PREFIX = "mistgram.";

function migrateStorage(storage: Storage): void {
  try {
    const legacyKeys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(LEGACY_PREFIX)) legacyKeys.push(key);
    }
    for (const key of legacyKeys) {
      const value = storage.getItem(key);
      if (value === null) continue;
      const next = CURRENT_PREFIX + key.slice(LEGACY_PREFIX.length);
      if (storage.getItem(next) === null) storage.setItem(next, value);
      storage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable; the app still works with in-memory defaults.
  }
}

/** Move drafts, sidebar widths and terminal ids written before the rebrand. */
export function migrateLegacyStorage(): void {
  if (typeof window === "undefined") return;
  migrateStorage(window.localStorage);
  migrateStorage(window.sessionStorage);
}
