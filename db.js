// Minimal promise wrapper around IndexedDB for the "sightings" store.
//
// Each sighting has a local numeric `id` (key) and a `uuid` used on the server.
// `synced` is false until the server has confirmed it; `updatedAt` changes on
// every local edit so a change made mid-sync is not wrongly marked as synced.
const DB = (() => {
  const DB_NAME = 'fieldtrack';
  const DB_VERSION = 2;
  const STORE = 'sightings';
  let dbPromise;

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = req.result;
          let store;
          if (!db.objectStoreNames.contains(STORE)) {
            store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
            store.createIndex('timestamp', 'timestamp');
          } else {
            store = req.transaction.objectStore(STORE);
          }
          // v1 → v2: give existing sightings a uuid and mark them for upload.
          if (e.oldVersion < 2) {
            store.openCursor().onsuccess = (ev) => {
              const cursor = ev.target.result;
              if (!cursor) return;
              const s = cursor.value;
              if (!s.uuid) {
                s.uuid = crypto.randomUUID();
                s.synced = false;
                s.deleted = false;
                s.updatedAt = s.timestamp;
                cursor.update(s);
              }
              cursor.continue();
            };
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          // If a newer version of the app opens the database, let it upgrade.
          db.onversionchange = () => db.close();
          resolve(db);
        };
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const result = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  return {
    add: (sighting) => tx('readwrite', (s) => s.add(sighting)),
    put: (sighting) => tx('readwrite', (s) => s.put(sighting)),
    remove: (id) => tx('readwrite', (s) => s.delete(id)),
    all: () => tx('readonly', (s) => s.getAll()),

    // After the server accepts `sent`, mark each as synced — unless it was
    // changed locally since it was sent. Synced deletions are removed locally.
    markSynced: (sent) => tx('readwrite', (store) => {
      sent.forEach((s) => {
        store.get(s.id).onsuccess = (ev) => {
          const cur = ev.target.result;
          if (!cur || cur.updatedAt !== s.updatedAt) return;
          if (cur.deleted) store.delete(cur.id);
          else store.put({ ...cur, synced: true });
        };
      });
    }),
  };
})();
