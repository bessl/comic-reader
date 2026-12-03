// Entpackt CBR (RAR) und CBZ (ZIP) Archive im Hintergrund und schickt die
// Bildseiten nacheinander an die App.
//
// Nachrichten an den Worker:   { type: 'open', id, buffer, first? }  (first: nur Seite 1, fürs Cover)
// Nachrichten vom Worker:      { type: 'meta', id, count, names }
//                              { type: 'page', id, index, blob }
//                              { type: 'done', id }
//                              { type: 'error', id, message }

import { createExtractorFromData } from '../vendor/unrar/index.js';

const IMAGE_RE = /\.(jpe?g|png|gif|webp|avif|bmp|jxl)$/i;
const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', jxl: 'image/jxl',
};

let wasmBinary = null;
async function getWasm() {
  if (!wasmBinary) {
    const res = await fetch(new URL('../vendor/unrar/unrar.wasm', import.meta.url));
    wasmBinary = await res.arrayBuffer();
  }
  return wasmBinary;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function isPage(name) {
  const base = name.split(/[\\/]/).pop();
  if (!base || base.startsWith('.')) return false;
  if (/(^|[\\/])__MACOSX[\\/]/.test(name)) return false;
  return IMAGE_RE.test(base);
}

function sortPages(names) {
  return names.slice().sort((a, b) => collator.compare(a, b));
}

function mimeOf(name) {
  return MIME[name.split('.').pop().toLowerCase()] || 'application/octet-stream';
}

function detect(bytes) {
  const b = bytes;
  if (b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21) return 'rar';
  if (b[0] === 0x50 && b[1] === 0x4b) return 'zip';
  if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return '7z';
  return 'unknown';
}

// ---------------------------------------------------------------- RAR

async function openRar(id, buffer, first) {
  const extractor = await createExtractorFromData({ wasmBinary: await getWasm(), data: buffer });
  const list = extractor.getFileList();
  const names = [];
  for (const h of list.fileHeaders) {
    if (!h.flags.directory && isPage(h.name)) names.push(h.name);
  }
  if (list.arcHeader.flags.headerEncrypted) throw new Error('Passwortgeschützte Archive werden nicht unterstützt.');
  const sorted = sortPages(names);
  postMessage({ type: 'meta', id, count: sorted.length, names: sorted });
  if (!sorted.length) return;
  const wanted = first ? sorted.slice(0, 1) : sorted;
  const order = new Map(wanted.map((n, i) => [n, i]));

  const { files } = extractor.extract({ files: (h) => order.has(h.name) });
  for (const file of files) {
    const index = order.get(file.fileHeader.name);
    if (index === undefined || !file.extraction) continue;
    const blob = new Blob([file.extraction], { type: mimeOf(file.fileHeader.name) });
    postMessage({ type: 'page', id, index, blob });
  }
}

// ---------------------------------------------------------------- ZIP

function readZipDirectory(buf) {
  const view = new DataView(buf);
  const len = buf.byteLength;
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Defektes ZIP/CBZ-Archiv (kein Inhaltsverzeichnis).');

  let count = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);

  // ZIP64
  if (cdOffset === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && view.getUint32(loc, true) === 0x07064b50) {
      const z64 = Number(view.getBigUint64(loc + 8, true));
      count = Number(view.getBigUint64(z64 + 32, true));
      cdOffset = Number(view.getBigUint64(z64 + 48, true));
    }
  }

  const utf8 = new TextDecoder('utf-8');
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const flags = view.getUint16(p + 8, true);
    let compSize = view.getUint32(p + 20, true);
    let size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    let localOffset = view.getUint32(p + 42, true);
    const name = utf8.decode(new Uint8Array(buf, p + 46, nameLen));

    // ZIP64 Extra-Feld
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const tag = view.getUint16(e, true);
      const sz = view.getUint16(e + 2, true);
      if (tag === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = Number(view.getBigUint64(q, true)); q += 8; }
        if (compSize === 0xffffffff) { compSize = Number(view.getBigUint64(q, true)); q += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(view.getBigUint64(q, true)); }
      }
      e += 4 + sz;
    }

    entries.push({ name, method, compSize, size, localOffset, encrypted: !!(flags & 1) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function openZip(id, buffer, first) {
  const view = new DataView(buffer);
  const entries = readZipDirectory(buffer).filter((e) => !e.name.endsWith('/') && isPage(e.name));
  const byName = new Map(entries.map((e) => [e.name, e]));
  const sorted = sortPages(entries.map((e) => e.name));
  postMessage({ type: 'meta', id, count: sorted.length, names: sorted });

  for (let index = 0; index < (first ? Math.min(1, sorted.length) : sorted.length); index++) {
    const entry = byName.get(sorted[index]);
    if (entry.encrypted) throw new Error('Passwortgeschützte Archive werden nicht unterstützt.');
    const lh = entry.localOffset;
    const start = lh + 30 + view.getUint16(lh + 26, true) + view.getUint16(lh + 28, true);
    const raw = new Uint8Array(buffer, start, entry.compSize);
    let data;
    if (entry.method === 0) data = raw;
    else if (entry.method === 8) data = await inflateRaw(raw);
    else throw new Error(`ZIP-Kompressionsmethode ${entry.method} wird nicht unterstützt.`);
    postMessage({ type: 'page', id, index, blob: new Blob([data], { type: mimeOf(entry.name) }) });
  }
}

// ---------------------------------------------------------------- Dispatch

self.onmessage = async (ev) => {
  const { type, id, buffer, first = false } = ev.data;
  if (type !== 'open') return;
  try {
    const kind = detect(new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength)));
    if (kind === 'rar') await openRar(id, buffer, first);
    else if (kind === 'zip') await openZip(id, buffer, first);
    else if (kind === '7z') throw new Error('CB7 (7-Zip) wird nicht unterstützt.');
    else throw new Error('Unbekanntes Dateiformat – erwartet wird CBR oder CBZ.');
    postMessage({ type: 'done', id });
  } catch (err) {
    const msg = err && err.reason === 'ERAR_MISSING_PASSWORD'
      ? 'Passwortgeschützte Archive werden nicht unterstützt.'
      : (err && err.message) || String(err);
    postMessage({ type: 'error', id, message: msg });
  }
};
