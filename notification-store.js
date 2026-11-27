// Loaded by the classic service worker and by the page module.
(() => {
  const location = globalThis.registration?.scope ?? new URL('./', document.baseURI).href;
  const name = 'dhakkirni-notifications:' + new URL(location).pathname;
  let opening;
  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('settings');
        request.result.createObjectStore('messages', { keyPath: 'id' }).createIndex('date', 'date');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { opening = undefined; reject(request.error); };
      request.onblocked = () => { opening = undefined; reject(new Error('Notification data unavailable')); };
    });
    return opening;
  }

  async function transaction(name, mode, operation) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      let result;
      operation(tx.objectStore(name), value => { result = value; });
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Could not save notifications'));
    });
  }

  function meta(update) {
    return transaction('settings', update ? 'readwrite' : 'readonly', (store, done) => {
      const request = store.get('device');
      request.onsuccess = () => {
        const record = request.result ?? {};
        if (!update) { done(record); return; }
        const next = update(record);
        store.put(next, 'device');
        done(next);
      };
    });
  }

  function inbox() {
    return transaction('messages', 'readonly', (store, done) => {
      const request = store.index('date').getAll();
      request.onsuccess = () => done(request.result.reverse());
    });
  }

  function save(event) {
    return transaction('messages', 'readwrite', (store, done) => {
      const request = store.get(event.id);
      request.onsuccess = () => {
        if (request.result) { done(false); return; }
        store.put({ ...event, date: Date.now(), unread: true });
        const trim = store.index('date').getAllKeys();
        trim.onsuccess = () => {
          for (const key of trim.result.slice(0, -40)) store.delete(key);
        };
        done(true);
      };
    });
  }

  function read(id) {
    return transaction('messages', 'readwrite', (store) => {
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (!entry) return;
        if ((!id || entry.key === id) && entry.value.unread) entry.update({ ...entry.value, unread: false });
        entry.continue();
      };
    });
  }

  async function badge() {
    const count = (await inbox()).filter(event => event.unread).length;
    try {
      if (count) await navigator.setAppBadge?.(count);
      else await navigator.clearAppBadge?.();
    } catch {
      // Not all platforms expose an app icon badge.
    }
    return count;
  }

  globalThis.DhakkirniNotificationStore = { meta, inbox, save, read, badge };
})();
