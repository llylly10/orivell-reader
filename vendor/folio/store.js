// Isolated IndexedDB persistence for Folio's per-book ink strokes & metadata inside Gloss.
// Kept strictly separate from Gloss's `gloss:v1` localStorage sync ledger.

const DB_NAME = 'gloss-folio-marks';
const DB_VERSION = 1;
let dbp = null;
const memoryBooks = new Map();

function open() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('no indexedDB'));
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('marks')) {
        const s = db.createObjectStore('marks', { keyPath: 'key' });
        s.createIndex('bookId', 'bookId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(storeNames, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(storeNames, mode);
        let result;
        Promise.resolve(fn(t)).then((r) => (result = r));
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('transaction aborted'));
      }),
  );
}

const reqP = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

export async function getBookMeta(id) {
  if (memoryBooks.has(id)) return memoryBooks.get(id);
  try {
    const r = await tx(['books'], 'readonly', (t) => reqP(t.objectStore('books').get(id)));
    if (r) memoryBooks.set(id, r);
    return r || null;
  } catch {
    return null;
  }
}

export async function putBook(book) {
  if (!book || !book.id) return;
  memoryBooks.set(book.id, { ...book });
  try {
    await tx(['books'], 'readwrite', (t) => {
      t.objectStore('books').put(book);
    });
  } catch {}
}

export async function putBooks(books) {
  for (const b of books || []) await putBook(b);
}

export async function getFile() {
  // Gloss document adapter supplies pages directly in memory; return a tiny sentinel Blob.
  return new Blob(['gloss']);
}

export async function getCover() {
  return null;
}

export async function getOwnCover() {
  return null;
}

export async function getMarks(bookId) {
  try {
    const rows = await tx(['marks'], 'readonly', (t) =>
      reqP(t.objectStore('marks').index('bookId').getAll(IDBKeyRange.only(bookId))),
    );
    const map = new Map();
    for (const r of rows) if (r.strokes && r.strokes.length) map.set(r.page, r.strokes);
    return map;
  } catch {
    return new Map();
  }
}

export async function putMarks(bookId, page, strokes) {
  const key = `${bookId}|${page}`;
  try {
    await tx(['marks'], 'readwrite', (t) => {
      const s = t.objectStore('marks');
      if (!strokes || !strokes.length) s.delete(key);
      else s.put({ key, bookId, page, strokes });
    });
  } catch {}
}

export async function countMarks() {
  return new Map();
}
