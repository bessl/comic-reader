// Kleine IndexedDB-Hülle: Metadaten ("books") und Archivdaten ("files") getrennt,
// damit die Bibliotheksansicht nicht alle großen Blobs anfassen muss.

const DB_NAME = 'cbr-reader';
const DB_VERSION = 1;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(stores, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaktion abgebrochen'));
  }));
}

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export function allBooks() {
  return tx(['books'], 'readonly', (t) => req(t.objectStore('books').getAll()));
}

export function getBook(id) {
  return tx(['books'], 'readonly', (t) => req(t.objectStore('books').get(id)));
}

export function getFile(id) {
  return tx(['files'], 'readonly', (t) => req(t.objectStore('files').get(id)));
}

export function putBook(book, file) {
  return tx(['books', 'files'], 'readwrite', (t) => {
    t.objectStore('books').put(book);
    if (file) t.objectStore('files').put(file, book.id);
  });
}

export function updateBook(id, patch) {
  return tx(['books'], 'readwrite', async (t) => {
    const store = t.objectStore('books');
    const book = await req(store.get(id));
    if (book) store.put({ ...book, ...patch });
  });
}

export function deleteBook(id) {
  return tx(['books', 'files'], 'readwrite', (t) => {
    t.objectStore('books').delete(id);
    t.objectStore('files').delete(id);
  });
}
