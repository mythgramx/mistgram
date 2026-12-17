import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clearUiState, loadUiState, saveUiState, stateStorageKey } from "./state.ts";

// sessionStorage is a browser API; this in-memory stand-in is the only seam that exists.
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  get size() {
    return this.map.size;
  }
}

const storage = new MemoryStorage();
(globalThis as { window?: unknown }).window = { sessionStorage: storage };

describe("generated UI state", () => {
  it("scopes a key by session, message and program index", () => {
    assert.equal(stateStorageKey("abc", "m1", 0), "mistgram.genui.abc:m1:0");
    assert.equal(stateStorageKey(undefined, "m1", 2), "mistgram.genui.chat:m1:2");
  });

  it("round-trips form and binding state", () => {
    const key = stateStorageKey("s1", "m1", 0);
    saveUiState(key, { $rate: 6.5, plan: { value: "Team", componentType: "Select" } });
    assert.deepEqual(loadUiState(key), { $rate: 6.5, plan: { value: "Team", componentType: "Select" } });
    clearUiState(key);
    assert.equal(loadUiState(key), undefined);
  });

  it("forgets the key when the state is empty", () => {
    const key = stateStorageKey("s1", "m2", 0);
    saveUiState(key, { $rate: 1 });
    saveUiState(key, {});
    assert.equal(storage.size, 0);
    assert.equal(loadUiState(key), undefined);
  });

  it("drops state too large for sessionStorage instead of throwing", () => {
    const key = stateStorageKey("s1", "m3", 0);
    saveUiState(key, { blob: "x".repeat(40 * 1024) });
    assert.equal(loadUiState(key), undefined);
  });

  it("ignores corrupt or non-object entries", () => {
    const key = stateStorageKey("s1", "m4", 0);
    storage.setItem(key, "{not json");
    assert.equal(loadUiState(key), undefined);
    storage.setItem(key, "[1,2]");
    assert.equal(loadUiState(key), undefined);
    clearUiState(key);
  });
});
