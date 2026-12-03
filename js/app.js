import * as db from './db.js';

const $ = (sel) => document.querySelector(sel);
const WORKER_URL = new URL('./archive-worker.js', import.meta.url);

// ================================================================ Einstellungen

const DEFAULTS = { fit: 'screen', dir: 'ltr', tapZones: 'on', bg: 'black' };
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('settings') || '{}') };
function saveSettings() { localStorage.setItem('settings', JSON.stringify(settings)); }

// ================================================================ Hilfen

let toastTimer;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function cleanName(fileName) {
  return fileName.replace(/\.(cbr|cbz|rar|zip)$/i, '').replace(/[_]+/g, ' ').trim();
}

function formatSize(bytes) {
  if (bytes > 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  if (bytes > 1e6) return (bytes / 1e6).toFixed(0) + ' MB';
  return Math.max(1, Math.round(bytes / 1e3)) + ' KB';
}

function bookIdFor(file) {
  return `${file.name}|${file.size}`;
}

/** Entpackt ein Archiv in einem frischen Worker. Liefert {worker, token}. */
function runArchive(blob, { first = false, onMeta, onPage, onDone, onError }) {
  const worker = new Worker(WORKER_URL, { type: 'module' });
  const token = Math.random().toString(36).slice(2);
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.id !== token) return;
    if (m.type === 'meta') onMeta && onMeta(m);
    else if (m.type === 'page') onPage && onPage(m);
    else if (m.type === 'done') { onDone && onDone(); worker.terminate(); }
    else if (m.type === 'error') { onError && onError(new Error(m.message)); worker.terminate(); }
  };
  worker.onerror = (e) => { onError && onError(new Error(e.message || 'Worker-Fehler')); worker.terminate(); };
  blob.arrayBuffer().then(
    (buffer) => worker.postMessage({ type: 'open', id: token, buffer, first }, [buffer]),
    (err) => { onError && onError(err); worker.terminate(); },
  );
  return worker;
}

/** Erzeugt ein kleines JPEG-Cover. Breite Doppelseiten werden auf die rechte Hälfte zugeschnitten. */
async function makeThumb(blob) {
  const bmp = await createImageBitmap(blob);
  let sx = 0, sw = bmp.width;
  if (bmp.width > bmp.height * 1.15) { sx = Math.floor(bmp.width / 2); sw = bmp.width - sx; }
  const W = 300;
  const H = Math.round(bmp.height * (W / sw));
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, sx, 0, sw, bmp.height, 0, 0, W, H);
  bmp.close && bmp.close();
  return new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
}

// ================================================================ Bibliothek

const coverUrls = [];

async function renderLibrary() {
  const books = await db.allBooks();
  books.sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0) || b.added - a.added);
  coverUrls.splice(0).forEach(URL.revokeObjectURL);

  const grid = $('#grid');
  grid.textContent = '';
  $('#empty').hidden = books.length > 0;

  for (const book of books) {
    const li = document.createElement('li');
    li.className = 'book';
    li.dataset.id = book.id;

    const cover = document.createElement('div');
    cover.className = 'cover';
    if (book.cover) {
      const img = document.createElement('img');
      const url = URL.createObjectURL(book.cover);
      coverUrls.push(url);
      img.src = url;
      img.alt = '';
      img.loading = 'lazy';
      cover.append(img);
    }
    if (book.pageCount && book.lastOpened) {
      const prog = document.createElement('div');
      prog.className = 'progress';
      const bar = document.createElement('i');
      bar.style.width = `${Math.min(100, ((book.page + 1) / book.pageCount) * 100)}%`;
      prog.append(bar);
      cover.append(prog);
    }
    if (!book.lastOpened) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'NEU';
      cover.append(badge);
    }

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = book.name;

    const meta = document.createElement('div');
    meta.className = 'meta';
    if (book.pageCount && book.page + 1 >= book.pageCount) meta.textContent = 'Gelesen ✓';
    else if (book.pageCount && book.lastOpened) meta.textContent = `Seite ${book.page + 1} / ${book.pageCount}`;
    else meta.textContent = formatSize(book.size);

    li.append(cover, name, meta);
    grid.append(li);
  }
}

async function importFiles(files) {
  files = [...files].filter((f) => f && f.size > 0);
  if (!files.length) return;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  const added = [];
  for (const file of files) {
    const id = bookIdFor(file);
    const existing = await db.getBook(id);
    if (existing) { added.push(id); continue; }
    const book = {
      id, name: cleanName(file.name), fileName: file.name, size: file.size,
      added: Date.now(), lastOpened: 0, page: 0, pageCount: 0, cover: null,
    };
    try {
      await db.putBook(book, file);
      added.push(id);
    } catch (err) {
      toast(`„${file.name}“ konnte nicht gespeichert werden: ${err.message}`);
    }
  }
  await renderLibrary();
  added.forEach((id) => queueCover(id));
  if (files.length === 1 && added.length === 1) openBook(added[0]);
  else if (added.length) toast(`${added.length} Comics hinzugefügt`);
}

// Cover nacheinander im Hintergrund erzeugen
const coverQueue = [];
let coverBusy = false;
function queueCover(id) {
  coverQueue.push(id);
  pumpCovers();
}
async function pumpCovers() {
  if (coverBusy) return;
  const id = coverQueue.shift();
  if (!id) return;
  coverBusy = true;
  try {
    const book = await db.getBook(id);
    if (book && !book.cover) {
      const file = await db.getFile(id);
      await new Promise((resolve) => {
        let count = 0;
        runArchive(file, {
          first: true,
          onMeta: (m) => { count = m.count; },
          onPage: async (m) => {
            try {
              const cover = await makeThumb(m.blob);
              await db.updateBook(id, { cover, pageCount: count });
              renderLibrary();
            } catch { /* Cover ist optional */ }
          },
          onDone: () => setTimeout(resolve, 50),
          onError: (err) => { toast(`„${book.name}“: ${err.message}`); resolve(); },
        });
      });
    }
  } finally {
    coverBusy = false;
    pumpCovers();
  }
}

// ================================================================ Leser – Zustand

const stage = $('#stage');
const readerEl = $('#reader');
const strip = document.createElement('div');
strip.className = 'strip';
stage.append(strip);

const GAP = 18;
const R = {
  book: null,
  worker: null,
  pages: [],      // Object-URLs je Seite (oder undefined, solange nicht entpackt)
  count: 0,
  loaded: 0,
  index: 0,
  slots: [],
  stripX: 0,
  anim: null,     // laufende Blätter-Animation
};

function makeSlot() {
  const el = document.createElement('div');
  el.className = 'slot';
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  const wait = document.createElement('div');
  wait.className = 'wait';
  wait.innerHTML = '<div class="spinner"></div>';
  el.append(img, wait);
  strip.append(el);
  const slot = { el, img, wait, page: -1, url: null, offset: 0, nw: 0, nh: 0, s: 1, z: 1, tx: 0, ty: 0 };
  img.onload = () => {
    if (img.src !== slot.url) return;
    slot.nw = img.naturalWidth;
    slot.nh = img.naturalHeight;
    img.style.width = slot.nw + 'px';
    img.style.height = slot.nh + 'px';
    resetView(slot);
    img.style.visibility = 'visible';
    slot.wait.hidden = true;
  };
  img.onerror = () => {
    if (img.src !== slot.url) return;
    slot.wait.hidden = false;
    slot.wait.textContent = 'Bild kann nicht angezeigt werden';
  };
  return slot;
}
R.slots = [makeSlot(), makeSlot(), makeSlot()];

const vw = () => stage.clientWidth;
const vh = () => stage.clientHeight;
const rtl = () => settings.dir === 'rtl';
const cur = () => R.slots.find((s) => s.offset === 0);

function slotX(offset) { return offset * (vw() + GAP) * (rtl() ? -1 : 1); }

function placeSlot(slot) {
  slot.el.style.width = vw() + 'px';
  slot.el.style.height = vh() + 'px';
  slot.el.style.transform = `translateX(${slotX(slot.offset)}px)`;
}

function setStrip(x, animate) {
  R.stripX = x;
  strip.style.transition = animate ? 'transform .24s cubic-bezier(.2,.8,.25,1)' : 'none';
  strip.style.transform = `translateX(${x}px)`;
}

function baseScale(slot) {
  if (!slot.nw) return 1;
  return settings.fit === 'width' ? vw() / slot.nw : Math.min(vw() / slot.nw, vh() / slot.nh);
}

function clampView(slot) {
  const w = slot.nw * slot.s * slot.z;
  const h = slot.nh * slot.s * slot.z;
  slot.tx = w <= vw() ? (vw() - w) / 2 : Math.min(0, Math.max(vw() - w, slot.tx));
  slot.ty = h <= vh() ? (vh() - h) / 2 : Math.min(0, Math.max(vh() - h, slot.ty));
}

function applyView(slot, animate) {
  slot.img.style.transition = animate ? 'transform .2s ease' : 'none';
  slot.img.style.transform = `translate(${slot.tx}px, ${slot.ty}px) scale(${slot.s * slot.z})`;
}

function resetView(slot, { animate = false, fromBottom = false } = {}) {
  slot.s = baseScale(slot);
  slot.z = 1;
  slot.tx = 0;
  slot.ty = fromBottom ? -1e9 : 0;
  clampView(slot);
  applyView(slot, animate);
}

function assign(slot, page) {
  slot.page = page;
  placeSlot(slot);
  if (page < 0 || page >= R.count) {
    slot.el.hidden = true;
    slot.url = null;
    return;
  }
  slot.el.hidden = false;
  const url = R.pages[page];
  if (!url) {
    slot.url = null;
    slot.img.style.visibility = 'hidden';
    slot.img.removeAttribute('src');
    slot.wait.hidden = false;
    slot.wait.innerHTML = '<div class="spinner"></div>';
    return;
  }
  if (slot.url === url) {
    if (slot.nw) resetView(slot);
    return;
  }
  slot.url = url;
  slot.nw = 0;
  slot.img.style.visibility = 'hidden';
  slot.img.src = url;
}

function layoutAll() {
  R.slots.forEach((slot) => {
    placeSlot(slot);
    if (slot.nw) resetView(slot);
  });
  setStrip(0, false);
}

// ================================================================ Leser – Navigation

function finishAnim() {
  if (R.anim) R.anim();
}

function go(delta, { fromBottom = false } = {}) {
  finishAnim();
  const target = R.index + delta;
  if (target < 0 || target >= R.count) {
    if (R.count) toast(target < 0 ? 'Erste Seite' : 'Letzte Seite', 1200);
    setStrip(0, true);
    return;
  }

  if (Math.abs(delta) !== 1) { jump(target); return; }

  const done = () => {
    strip.removeEventListener('transitionend', done);
    clearTimeout(timer);
    R.anim = null;
    // Slots weiterrotieren: der hinausgeschobene Slot wird für die neue Nachbarseite recycelt
    R.slots.forEach((s) => { s.offset -= delta; });
    const recycled = R.slots.find((s) => Math.abs(s.offset) > 1);
    recycled.offset = delta;
    R.slots.forEach((s) => { if (s !== recycled) { placeSlot(s); if (s.offset !== 0 && s.nw) resetView(s); } });
    assign(recycled, target + delta);
    setStrip(0, false);
    if (fromBottom && cur().nw) resetView(cur(), { fromBottom: true });
  };
  R.index = target;
  const timer = setTimeout(done, 400);
  strip.addEventListener('transitionend', done);
  R.anim = done;
  setStrip(-slotX(delta), true);
  pageChanged();
}

function jump(target) {
  finishAnim();
  R.index = Math.max(0, Math.min(R.count - 1, target));
  R.slots[0].offset = -1; R.slots[1].offset = 0; R.slots[2].offset = 1;
  R.slots.forEach((s) => assign(s, R.index + s.offset));
  setStrip(0, false);
  pageChanged();
}

// "Nächste"/"vorige" in Bildschirmrichtung → Seitenrichtung
const screenToPage = (screenDir) => (rtl() ? -screenDir : screenDir);

let saveTimer;
function pageChanged() {
  updateChrome();
  clearTimeout(saveTimer);
  const { book } = R;
  const page = R.index;
  saveTimer = setTimeout(() => {
    if (book) db.updateBook(book.id, { page, pageCount: R.count, lastOpened: Date.now() });
  }, 300);
  if (R.index !== 0) setUi(false);
}

function updateChrome() {
  $('#page-label').textContent = R.count ? `${R.index + 1} / ${R.count}` : '–';
  const slider = $('#slider');
  slider.max = Math.max(1, R.count);
  slider.value = R.index + 1;
  $('#reader-status').textContent = R.count && R.loaded < R.count
    ? `Entpackt ${R.loaded} / ${R.count}` : (R.count ? `${R.count} Seiten` : '');
}

function setUi(show) {
  readerEl.classList.toggle('ui-hidden', !show);
  if (!show) $('#settings').hidden = true;
}
const uiVisible = () => !readerEl.classList.contains('ui-hidden');

// ================================================================ Leser – Öffnen/Schließen

let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && !document.hidden) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* egal */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && R.book) keepAwake(); });

async function openBook(id, { fromStart = false } = {}) {
  const book = await db.getBook(id);
  const file = book && await db.getFile(id);
  if (!book || !file) { toast('Comic nicht gefunden'); return; }

  closeReader(false);
  R.book = book;
  R.pages = [];
  R.count = 0;
  R.loaded = 0;
  R.index = 0;
  const startPage = fromStart ? 0 : (book.page || 0);

  $('#reader-title').textContent = book.name;
  $('#library').hidden = true;
  readerEl.hidden = false;
  applyReaderSettings();
  setUi(true);
  $('#loading').hidden = false;
  $('#loading-text').textContent = 'Wird entpackt …';
  R.slots.forEach((s) => { s.el.hidden = true; s.url = null; s.nw = 0; s.img.removeAttribute('src'); });
  updateChrome();
  if (history.state?.reader !== id) history.pushState({ reader: id }, '');
  keepAwake();
  db.updateBook(id, { lastOpened: Date.now() });

  R.worker = runArchive(file, {
    onMeta: (m) => {
      R.count = m.count;
      if (!m.count) { toast('Keine Bilder im Archiv gefunden'); history.back(); return; }
      R.pages = new Array(m.count);
      jump(Math.min(startPage, m.count - 1));
      $('#loading-text').textContent = `Seite ${R.index + 1} wird entpackt …`;
    },
    onPage: (m) => {
      if (R.book !== book) return;
      R.pages[m.index] = URL.createObjectURL(m.blob);
      R.loaded++;
      for (const s of R.slots) if (s.page === m.index) assign(s, m.index);
      if (m.index === R.index) $('#loading').hidden = true;
      if (m.index === 0 && !book.cover) {
        makeThumb(m.blob).then((cover) => { book.cover = cover; return db.updateBook(book.id, { cover }); }).catch(() => {});
      }
      updateChrome();
    },
    onDone: () => { R.worker = null; $('#loading').hidden = true; updateChrome(); },
    onError: (err) => {
      R.worker = null;
      $('#loading').hidden = true;
      toast(err.message, 4000);
      if (!R.loaded) history.back();
    },
  });
}

function closeReader(render = true) {
  finishAnim();
  if (R.worker) { R.worker.terminate(); R.worker = null; }
  if (R.book) {
    db.updateBook(R.book.id, { page: R.index, pageCount: R.count || R.book.pageCount, lastOpened: Date.now() });
  }
  R.pages.forEach((u) => u && URL.revokeObjectURL(u));
  R.pages = [];
  R.book = null;
  R.slots.forEach((s) => { s.url = null; s.img.removeAttribute('src'); });
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  $('#settings').hidden = true;
  readerEl.hidden = true;
  $('#library').hidden = false;
  if (render) {
    if (document.fullscreenElement && enteredFullscreen) document.exitFullscreen().catch(() => {});
    enteredFullscreen = false;
    setTimeout(renderLibrary, 350);
  }
}

window.addEventListener('popstate', () => {
  if (!$('#menu').hidden) { closeMenu(); return; }
  if (R.book) closeReader();
});

let enteredFullscreen = false;
function maybeFullscreen() {
  // Im Browser-Tab beim Öffnen in den Vollbildmodus; installierte App ist schon Vollbild
  if (!matchMedia('(display-mode: browser)').matches) return;
  if (!/Android|Mobi/i.test(navigator.userAgent)) return;
  if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
  document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    .then(() => { enteredFullscreen = true; }).catch(() => {});
}

// ================================================================ Leser – Gesten

const pointers = new Map();
let g = null;            // aktuelle Geste
let lastTap = null;
let tapTimer = null;

function stagePoint(e) {
  const r = stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function pinchInfo() {
  const [a, b] = [...pointers.values()];
  return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
}

function startSingle(p) {
  const c = cur();
  g = { mode: null, x0: p.x, y0: p.y, t0: performance.now(), tx0: c ? c.tx : 0, ty0: c ? c.ty : 0, overX: 0, lastX: p.x, lastT: performance.now(), vx: 0 };
}

stage.addEventListener('pointerdown', (e) => {
  if (!R.count) return;
  stage.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, stagePoint(e));
  if (pointers.size === 1) {
    finishAnim();
    startSingle(stagePoint(e));
  } else if (pointers.size === 2) {
    const c = cur();
    if (!c || !c.nw) return;
    if (R.stripX) setStrip(0, true);
    const { dist, mid } = pinchInfo();
    g = { mode: 'pinch', dist0: dist, mid0: mid, z0: c.z, tx0: c.tx, ty0: c.ty };
  }
});

stage.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !g) return;
  const p = stagePoint(e);
  pointers.set(e.pointerId, p);
  const c = cur();

  if (g.mode === 'pinch') {
    if (pointers.size < 2 || !c) return;
    const { dist, mid } = pinchInfo();
    const z = Math.max(1, Math.min(6, g.z0 * (dist / g.dist0)));
    const k = c.s;
    // Bildpunkt unter der Anfangsmitte bleibt unter den Fingern
    const ix = (g.mid0.x - g.tx0) / (k * g.z0);
    const iy = (g.mid0.y - g.ty0) / (k * g.z0);
    c.z = z;
    c.tx = mid.x - ix * k * z;
    c.ty = mid.y - iy * k * z;
    clampView(c);
    applyView(c);
    return;
  }

  const dx = p.x - g.x0;
  const dy = p.y - g.y0;
  const now = performance.now();
  if (now > g.lastT) { g.vx = (p.x - g.lastX) / (now - g.lastT); g.lastX = p.x; g.lastT = now; }

  if (!g.mode) {
    if (Math.hypot(dx, dy) < 10) return;
    const w = c && c.nw ? c.nw * c.s * c.z : 0;
    const h = c && c.nw ? c.nh * c.s * c.z : 0;
    const panX = w > vw() + 1;
    const panY = h > vh() + 1;
    if (Math.abs(dx) > Math.abs(dy) && !panX) g.mode = 'swipe';
    else if (panX || panY) g.mode = 'pan';
    else g.mode = Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'none';
  }

  if (g.mode === 'swipe') {
    const screenDir = dx < 0 ? 1 : -1;
    const target = R.index + screenToPage(screenDir);
    const resist = target < 0 || target >= R.count ? 0.3 : 1;
    setStrip(dx * resist, false);
  } else if (g.mode === 'pan' && c) {
    c.tx = g.tx0 + dx;
    c.ty = g.ty0 + dy;
    const wantX = c.tx;
    clampView(c);
    applyView(c);
    // Über den Rand hinaus ziehen → Seite wird sichtbar mitgezogen
    g.overX = wantX - c.tx;
    setStrip(g.overX * 0.5, false);
  }
});

function endGesture(e) {
  if (!pointers.has(e.pointerId)) return;
  const p = stagePoint(e);
  pointers.delete(e.pointerId);
  if (!g) return;
  const c = cur();

  if (g.mode === 'pinch') {
    if (pointers.size === 1) {
      // Mit dem verbleibenden Finger weiter verschieben, aber nicht als Tipp werten
      startSingle([...pointers.values()][0]);
      g.mode = 'pan';
    } else if (pointers.size === 0) {
      if (c && c.z < 1.03) resetView(c, { animate: true });
      g = null;
    }
    return;
  }
  if (pointers.size > 0) return;

  const dx = p.x - g.x0;
  const elapsed = performance.now() - g.t0;

  if (g.mode === 'swipe') {
    const fast = Math.abs(g.vx) > 0.45 && Math.abs(dx) > 30;
    if (Math.abs(dx) > vw() * 0.2 || fast) go(screenToPage(dx < 0 ? 1 : -1));
    else setStrip(0, true);
  } else if (g.mode === 'pan') {
    if (Math.abs(g.overX) > vw() * 0.22) go(screenToPage(g.overX < 0 ? 1 : -1));
    else if (R.stripX) setStrip(0, true);
  } else if (!g.mode && elapsed < 500) {
    handleTap(p);
  }
  g = null;
}
stage.addEventListener('pointerup', endGesture);
stage.addEventListener('pointercancel', (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size === 0) { g = null; setStrip(0, true); }
});

function handleTap(p) {
  if (lastTap && performance.now() - lastTap.t < 280 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40) {
    clearTimeout(tapTimer);
    lastTap = null;
    doubleTap(p);
    return;
  }
  lastTap = { ...p, t: performance.now() };
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => { lastTap = null; singleTap(p); }, 240);
}

function singleTap(p) {
  if (!$('#settings').hidden) { $('#settings').hidden = true; return; }
  const zones = settings.tapZones === 'on';
  if (zones && p.x < vw() * 0.3) { go(screenToPage(-1)); return; }
  if (zones && p.x > vw() * 0.7) { go(screenToPage(1)); return; }
  setUi(!uiVisible());
}

function doubleTap(p) {
  const c = cur();
  if (!c || !c.nw) return;
  if (c.z > 1.05) { resetView(c, { animate: true }); return; }
  const z = 2.5;
  const ix = (p.x - c.tx) / (c.s * c.z);
  const iy = (p.y - c.ty) / (c.s * c.z);
  c.z = z;
  c.tx = p.x - ix * c.s * z;
  c.ty = p.y - iy * c.s * z;
  clampView(c);
  applyView(c, true);
}

// Maus/Trackpad (Desktop)
let wheelLock = 0;
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const c = cur();
  if (!c || !c.nw) return;
  if (e.ctrlKey) {
    const p = stagePoint(e);
    const z = Math.max(1, Math.min(6, c.z * Math.exp(-e.deltaY / 200)));
    const ix = (p.x - c.tx) / (c.s * c.z);
    const iy = (p.y - c.ty) / (c.s * c.z);
    c.z = z; c.tx = p.x - ix * c.s * z; c.ty = p.y - iy * c.s * z;
    clampView(c); applyView(c);
    return;
  }
  const h = c.nh * c.s * c.z;
  const atEdge = e.deltaY > 0 ? c.ty <= vh() - h + 1 : c.ty >= -1;
  if (h > vh() + 1 && !atEdge) {
    c.ty -= e.deltaY; c.tx -= e.deltaX; clampView(c); applyView(c);
    return;
  }
  const now = performance.now();
  if (now - wheelLock < 350 || Math.abs(e.deltaY) < 4) return;
  wheelLock = now;
  go(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

document.addEventListener('keydown', (e) => {
  if (!R.book || e.target.matches('input')) return;
  const k = e.key;
  if (k === 'ArrowRight') go(screenToPage(1));
  else if (k === 'ArrowLeft') go(screenToPage(-1));
  else if (k === ' ' || k === 'PageDown') go(1);
  else if (k === 'PageUp') go(-1);
  else if (k === 'Home') jump(0);
  else if (k === 'End') jump(R.count - 1);
  else if (k === 'f') toggleFullscreen();
  else if (k === 'Escape' && !document.fullscreenElement) history.back();
  else return;
  e.preventDefault();
});

let resizeRaf;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => { if (R.book) { finishAnim(); layoutAll(); } });
});

// ================================================================ Leser – Bedienelemente

$('#back-btn').addEventListener('click', () => history.back());

const slider = $('#slider');
slider.addEventListener('input', () => {
  $('#page-label').textContent = `${slider.value} / ${R.count}`;
});
slider.addEventListener('change', () => jump(Number(slider.value) - 1));

$('#settings-btn').addEventListener('click', () => {
  const sheet = $('#settings');
  sheet.hidden = !sheet.hidden;
  syncSegs();
});

function syncSegs() {
  document.querySelectorAll('#settings .seg').forEach((seg) => {
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', settings[seg.dataset.key] === b.dataset.val));
  });
}

$('#settings').addEventListener('click', (e) => {
  const btn = e.target.closest('.seg button');
  if (!btn) return;
  settings[btn.closest('.seg').dataset.key] = btn.dataset.val;
  saveSettings();
  syncSegs();
  applyReaderSettings();
  if (R.count) layoutAll();
});

function applyReaderSettings() {
  readerEl.classList.toggle('rtl', rtl());
  readerEl.classList.remove('bg-gray', 'bg-white');
  if (settings.bg !== 'black') readerEl.classList.add('bg-' + settings.bg);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => toast('Vollbild nicht verfügbar'));
}
$('#fullscreen-btn').addEventListener('click', toggleFullscreen);

// ================================================================ Bibliothek – Bedienelemente

$('#add-btn').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  importFiles(files);
});

$('#grid').addEventListener('click', (e) => {
  const li = e.target.closest('.book');
  if (!li) return;
  maybeFullscreen();
  openBook(li.dataset.id);
});

let menuBookId = null;
$('#grid').addEventListener('contextmenu', async (e) => {
  const li = e.target.closest('.book');
  if (!li) return;
  e.preventDefault();
  menuBookId = li.dataset.id;
  const book = await db.getBook(menuBookId);
  $('#menu-title').textContent = book ? book.name : '';
  $('#menu').hidden = false;
  $('#scrim').hidden = false;
  history.pushState({ menu: true }, '');
});

function closeMenu() {
  $('#menu').hidden = true;
  $('#scrim').hidden = true;
  menuBookId = null;
}

$('#scrim').addEventListener('click', () => history.back());
$('#menu').addEventListener('click', async (e) => {
  const action = e.target.closest('button')?.dataset.action;
  if (!action) return;
  const id = menuBookId;
  history.back(); // schließt das Menü über popstate
  if (action === 'delete') {
    await db.deleteBook(id);
    renderLibrary();
    toast('Gelöscht');
  } else if (action === 'start') {
    // Warten, bis das popstate des Menüs verarbeitet ist
    setTimeout(() => { maybeFullscreen(); openBook(id, { fromStart: true }); }, 60);
  }
});

// Installations-Hinweis
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('#install-btn').hidden = false;
});
$('#install-btn').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('#install-btn').hidden = true;
});

// ================================================================ Dateien von außen

// "Teilen → Comic Reader" auf Android: der Service Worker legt die Dateien hier ab
async function importShared() {
  if (!('caches' in window)) return;
  const cache = await caches.open('share-inbox');
  const keys = await cache.keys();
  if (!keys.length) return;
  const files = [];
  for (const req of keys) {
    const res = await cache.match(req);
    const name = decodeURIComponent(res.headers.get('x-filename') || 'comic.cbr');
    files.push(new File([await res.blob()], name));
    await cache.delete(req);
  }
  history.replaceState(null, '', location.pathname);
  await importFiles(files);
}

// Desktop: "Öffnen mit" über file_handlers
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    if (!params.files?.length) return;
    const files = await Promise.all(params.files.map((h) => h.getFile()));
    importFiles(files);
  });
}

// ================================================================ Start

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW', err));
}

renderLibrary().then(importShared);
