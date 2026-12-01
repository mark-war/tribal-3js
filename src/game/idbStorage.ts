// idbStorage.ts  (next to store.ts)
// Where the game is saved, and the biggest single cause of lag in a big world.
//
// The old way: `createJSONStorage` turned the WHOLE game into one huge text (JSON.stringify) on EVERY change of the game state, which is
// about four times a second. With thousands of villages that is megabytes of text every 250 ms, even though the text was only written to
// disk every 1.5 s: the conversion was the slow part, and it ran on every tick.
//
// This storage receives the game as an object and only keeps a reference to the latest one. Every SAVE_EVERY_MS it stores it in
// IndexedDB (no 5 MB limit like localStorage, which also made saves fail silently and roll the game back). So the heavy work happens
// once per few seconds instead of four times a second.
import type { PersistStorage, StorageValue } from "zustand/middleware";

const DB_NAME = "tribal-3js";
const STORE = "kv";
const SAVE_EVERY_MS = 5000;

let dbPromise: Promise<IDBDatabase> | null = null;
const openDb = (): Promise<IDBDatabase> => {
  if (!dbPromise)
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  return dbPromise;
};
async function idb<T>(
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = run(t.objectStore(STORE));
    t.oncomplete = () => resolve(r.result); // for a write this means it is really stored
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

let timer: ReturnType<typeof setTimeout> | null = null;
let pending: [string, unknown] | null = null;
let failedOnce = false;

/** Write the latest state now. Also runs when the page is hidden or closed, and before a hot reload. */
export const flushSave = async (): Promise<void> => {
  const p = pending;
  pending = null;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!p) return;
  try {
    await idb("readwrite", (s) => s.put(p[1], p[0]));
    try {
      localStorage.removeItem(p[0]); // the old copy is out of date now (and takes the 5 MB it was filling)
    } catch {
      /* no localStorage */
    }
  } catch (e) {
    if (!failedOnce) {
      failedOnce = true;
      console.error("[save] the game could NOT be saved:", e);
    }
  }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const idbStorage: PersistStorage<any> = {
  getItem: async (name) => {
    try {
      const v = await idb<unknown>("readonly", (s) => s.get(name));
      if (v && typeof v === "object") return v as StorageValue<any>;
      if (typeof v === "string") return JSON.parse(v); // a text save from the first version of this file
    } catch (e) {
      console.error("[save] could not read the saved game from IndexedDB:", e);
    }
    try {
      const raw = localStorage.getItem(name); // the save from before IndexedDB: imported on the first load
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    pending = [name, value];
    if (!timer) timer = setTimeout(() => void flushSave(), SAVE_EVERY_MS);
  },
  removeItem: async (name) => {
    pending = null;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      await idb("readwrite", (s) => s.delete(name));
    } catch {
      /* nothing to delete */
    }
    try {
      localStorage.removeItem(name);
    } catch {
      /* no localStorage */
    }
  },
};

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushSave());
  window.addEventListener("beforeunload", () => void flushSave());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushSave();
  });
}
// a hot reload (saving a file while the game runs) replaces this module without closing the page: save what was pending first
(import.meta as any).hot?.dispose(() => void flushSave());
