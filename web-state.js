import { normalizeState } from './core.js';

const name = 'dhakkirni:' + new URL('./', import.meta.url).pathname;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null;
let memory = normalizeState();
let persistent = true;
let database;

function open() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('app');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  return database;
}

export function onWebChange(callback) {
  if (channel) channel.onmessage = callback;
}

export function persistentStorage() { return persistent; }

export async function webState(update) {
  let db;
  try {
    db = await open();
  } catch {
    persistent = false;
    if (update) memory = update(memory);
    return memory;
  }
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('app', update ? 'readwrite' : 'readonly');
    const store = transaction.objectStore('app');
    const request = store.get('state');
    let state;
    let changed = false;
    request.onsuccess = () => {
      state = normalizeState(request.result);
      if (!update) return;
      const before = JSON.stringify(state);
      state = update(state);
      changed = before !== JSON.stringify(state);
      if (changed) store.put(state, 'state');
    };
    transaction.oncomplete = () => {
      if (changed) channel?.postMessage('changed');
      resolve(state);
    };
    transaction.onabort = () => reject(transaction.error ?? new Error('Storage transaction aborted'));
  });
}
