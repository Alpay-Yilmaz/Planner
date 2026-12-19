/* Daily Planner — vanilla JS, IndexedDB-backed, mobile-first.
   Architecture:
   - Storage layer: IndexedDB (stores: days, activities, inbox, categories, templates, library, recurring, kv)
     mirrored in an in-memory cache (S) for synchronous rendering. Every change goes through mutate(),
     which writes through to IndexedDB and records an undo log.
   - Optional private cloud backup through the host's db capability (when available).
   - Views: today, inbox, calendar (day/week/month), library. Sheets for editors and dialogs. */
{
'use strict';

/* ================= utils ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const clone = o => o == null ? o : JSON.parse(JSON.stringify(o));
const pad = n => String(n).padStart(2, '0');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dkey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isKey = k => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k);
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return dkey(d); };
const addMonths = (k, n) => { const d = parseKey(k); const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); d.setDate(Math.min(day, last)); return dkey(d); };
const todayKey = () => dkey(new Date());
const dayNum = k => { const [y, m, d] = k.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
const daysBetween = (a, b) => dayNum(b) - dayNum(a);
const dow = k => parseKey(k).getDay();
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const fmtT = m => m >= 1440 ? '24:00' : `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const inT = m => m >= 1440 ? '00:00' : fmtT(m);
const parseT = s => { if (!/^\d{1,2}:\d{2}/.test(s || '')) return null; const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const parseEnd = (s, start) => { const v = parseT(s); if (v == null) return null; return v === 0 && start > 0 ? 1440 : v; };
const fmtDur = m => m < 60 ? `${m} min` : (m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`);
const LOC = 'en-GB';
const fmtLong = k => parseKey(k).toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long' });
const fmtMed = k => parseKey(k).toLocaleDateString(LOC, { weekday: 'short', day: 'numeric', month: 'short', year: parseKey(k).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
const fmtShort = k => parseKey(k).toLocaleDateString(LOC, { day: 'numeric', month: 'short' });
const relDay = k => { const t = todayKey(); if (k === t) return 'Today'; if (k === addDays(t, -1)) return 'Yesterday'; if (k === addDays(t, 1)) return 'Tomorrow'; return fmtMed(k); };
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SLOT_H = 56; // px per 30 minutes
const PPM = SLOT_H / 30;

const IC = {
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M3.5 13.5 6 5.5h12l2.5 8V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"/><path d="M3.5 13.5H8l1.2 2.2h5.6L16 13.5h4.5"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg>',
  lib: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><path d="M16.75 14v5.5M14 16.75h5.5"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  l: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg>',
  r: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  sel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>',
  move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/></svg>',
  dup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/></svg>',
  arch: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="4" width="17" height="4.5" rx="1"/><path d="M5 8.5V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8.5M10 12.5h4"/></svg>',
};

/* ================= defaults ================= */
const DEF_SETTINGS = { theme: 'system', scheduleStart: 420, scheduleEnd: 1440, interval: 30, snap: 15, dragMode: 'fixed', autoCompleteParent: false, saveToLibraryDefault: false, notifications: false, cloudBackup: true };
const DEF_CATS = [['Work', '#4f6bed'], ['Personal', '#8a63d2'], ['Chores', '#c48a2a'], ['Health', '#d0566b'], ['Exercise', '#2f9e6e'], ['Study', '#2b8fb3'], ['Social', '#d06f3c'], ['Shopping', '#a0739b'], ['Rest', '#7b8794']];
const PALETTE = ['#4f6bed', '#8a63d2', '#c48a2a', '#d0566b', '#2f9e6e', '#2b8fb3', '#d06f3c', '#a0739b', '#7b8794', '#3f3f46'];
const PRI = { low: 'Low', medium: 'Medium', high: 'High' };
const DEF_LIB = [
  { name: 'Chores', cat: 'Chores', duration: 30, subtasks: ['Vacuum the floor', 'Do the laundry', 'Put the dishes away'], notes: '' },
  { name: 'Exercise', cat: 'Exercise', duration: 45, subtasks: [], notes: '' },
  { name: 'Breakfast', cat: 'Health', duration: 30, subtasks: [], notes: '' },
  { name: 'Reading', cat: 'Personal', duration: 30, subtasks: [], notes: '' },
  { name: 'Work', cat: 'Work', duration: 120, subtasks: [], notes: '' },
  { name: 'Study', cat: 'Study', duration: 60, subtasks: [], notes: '' },
  { name: 'Shopping', cat: 'Shopping', duration: 60, subtasks: [], notes: '' },
  { name: 'Morning Routine', cat: 'Personal', duration: 30, subtasks: ['Make the bed', 'Water', 'Plan the day'], notes: '' },
];

/* ================= storage ================= */
const STORES = ['days', 'activities', 'inbox', 'categories', 'templates', 'library', 'recurring'];
const keyOf = s => s === 'days' ? 'date' : 'id';
const S = {}; STORES.forEach(s => S[s] = new Map());
let settings = { ...DEF_SETTINGS };
let meta = { fired: {}, seeded: false };
let idb = null, pending = 0, lastSaved = 0, saveErr = null, IDX = null;

function openIDB() {
  return new Promise((res, rej) => {
    let r; try { r = indexedDB.open('daily-planner', 1); } catch (e) { return rej(e); }
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) {
        const os = db.createObjectStore(s, { keyPath: keyOf(s) });
        if (s === 'activities') { os.createIndex('date', 'date'); os.createIndex('seriesId', 'seriesId'); }
        if (s === 'inbox') os.createIndex('assignedDate', 'assignedDate');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('Database blocked by another tab'));
  });
}
const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function loadAll() {
  for (const s of STORES) { const all = await reqP(idb.transaction(s).objectStore(s).getAll()); all.forEach(o => S[s].set(o[keyOf(s)], o)); }
  const kv = await reqP(idb.transaction('kv').objectStore('kv').getAll());
  for (const { k, v } of kv) { if (k === 'settings') settings = { ...DEF_SETTINGS, ...v }; if (k === 'meta') meta = { ...meta, ...v }; }
  IDX = null;
}
let chain = Promise.resolve();
function dbOp(fn) {
  if (!idb) { lastSaved = Date.now(); updSaved(); cloudSchedule(); return; }
  pending++; updSaved();
  chain = chain.then(() => new Promise(res => {
    try {
      const tx = fn();
      tx.oncomplete = () => { pending--; lastSaved = Date.now(); saveErr = null; updSaved(); res(); };
      tx.onerror = tx.onabort = () => { pending--; failSave(tx.error); res(); };
    } catch (e) { pending--; failSave(e); res(); }
  }));
  cloudSchedule();
}
function failSave(e) { saveErr = e; updSaved(); toast('Could not save: ' + (e?.message || 'storage error') + '. Export a backup from Settings.'); }
const dbPut = (s, o) => dbOp(() => { const tx = idb.transaction(s, 'readwrite'); tx.objectStore(s).put(o); return tx; });
const dbDel = (s, k) => dbOp(() => { const tx = idb.transaction(s, 'readwrite'); tx.objectStore(s).delete(k); return tx; });
const kvPut = (k, v) => dbOp(() => { const tx = idb.transaction('kv', 'readwrite'); tx.objectStore('kv').put({ k, v: clone(v) }); return tx; });
const saveSettings = () => kvPut('settings', settings);
const saveMeta = () => kvPut('meta', meta);
function dbClearAll() { if (!idb) return; dbOp(() => { const tx = idb.transaction(STORES, 'readwrite'); STORES.forEach(s => tx.objectStore(s).clear()); return tx; }); }

/* mutate(): every user change runs through here — write-through + undo log */
const undoStack = [];
function mutate(label, fn, opt = {}) {
  const log = [];
  const api = {
    get: (s, k) => S[s].get(k),
    put(s, o) {
      const k = o[keyOf(s)]; const prev = S[s].get(k);
      log.push([s, k, prev ? clone(prev) : null]);
      o.updatedAt = Date.now(); if (!o.createdAt) o.createdAt = o.updatedAt;
      if (s === 'activities') o.duration = o.end - o.start;
      S[s].set(k, o); dbPut(s, o); IDX = null;
    },
    edit(s, k, f) { const o = clone(S[s].get(k)); if (!o) return null; f(o); api.put(s, o); return o; },
    del(s, k) { const prev = S[s].get(k); if (!prev) return; log.push([s, k, clone(prev)]); S[s].delete(k); dbDel(s, k); IDX = null; },
  };
  const r = fn(api);
  if (log.length && opt.undo !== false) { undoStack.push({ label, log }); if (undoStack.length > 60) undoStack.shift(); }
  if (opt.render !== false) render();
  if (label && opt.toast !== false) toast(label, log.length && opt.undo !== false ? doUndo : null);
  return r;
}
function doUndo() {
  const u = undoStack.pop(); if (!u) { toast('Nothing to undo'); return; }
  for (const [s, k, prev] of u.log.slice().reverse()) {
    if (prev) { S[s].set(k, prev); dbPut(s, prev); } else { S[s].delete(k); dbDel(s, k); }
  }
  IDX = null; render(); refreshSheets(); toast('Undone: ' + u.label);
}
function quietPut(s, o) { o.updatedAt = Date.now(); if (!o.createdAt) o.createdAt = o.updatedAt; S[s].set(o[keyOf(s)], o); dbPut(s, o); IDX = null; }

/* ================= cloud backup (optional, private to the signed-in viewer) ================= */
let cloud = null, cloudTimer = 0, cloudBusy = false, cloudAgain = false, cloudLast = 0, cloudState = 'off';
async function initCloud(localEmpty) {
  try {
    if (!window.claude || typeof window.claude.use !== 'function') return;
    const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
    if (!db || !user) return;
    const id = await user.id(); if (!id) return;
    cloud = { ref: db.doc('data/users/' + id + '/backup') };
    cloudState = 'on';
    const snap = await cloud.ref.get();
    if (snap.exists) {
      const d = snap.data(); cloudLast = d.savedAt || 0;
      if (localEmpty() && d.json) {
        const ok = await confirmDlg('Restore your planner?', `A private backup from ${new Date(cloudLast).toLocaleString(LOC)} was found, but this device has no planner data. Restore it here?`, 'Restore');
        if (ok) importData(JSON.parse(d.json), 'replace', true);
      }
    }
    updSaved();
  } catch (e) { cloudState = 'error'; console.warn('cloud', e); }
}
function cloudSchedule() { if (!cloud || !settings.cloudBackup) return; clearTimeout(cloudTimer); cloudTimer = setTimeout(cloudWrite, 4000); }
async function cloudWrite() {
  if (!cloud || !settings.cloudBackup) return;
  if (cloudBusy) { cloudAgain = true; return; }
  cloudBusy = true;
  try {
    const json = JSON.stringify(exportData());
    if (json.length > 900000) { cloudState = 'too large'; }
    else { await cloud.ref.set({ json, savedAt: Date.now(), v: 1 }); cloudLast = Date.now(); cloudState = 'on'; }
  } catch (e) { cloudState = 'error'; console.warn(e); }
  cloudBusy = false; updSaved();
  if (cloudAgain) { cloudAgain = false; cloudSchedule(); }
}

/* ================= data helpers ================= */
const catOf = id => S.categories.get(id);
const cats = () => [...S.categories.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
const colorOf = a => a.color || catOf(a.categoryId)?.color || '#7b8794';
function idx() {
  if (!IDX) { IDX = new Map(); for (const a of S.activities.values()) { if (!IDX.has(a.date)) IDX.set(a.date, []); IDX.get(a.date).push(a); } for (const l of IDX.values()) l.sort((a, b) => a.start - b.start || a.end - b.end); }
  return IDX;
}
const actsOn = (d, all = false) => (idx().get(d) || []).filter(a => all || !a.archived);
function newActivity(f) {
  const t = Date.now();
  return Object.assign({ id: uid(), date: todayKey(), title: '', description: '', notes: '', start: 540, end: 570, categoryId: null, color: null, priority: 'medium', isCompleted: false, completedAt: null, subtasks: [], reminder: null, seriesId: null, seriesDate: null, archived: false, history: [{ t: 'created', at: t }], createdAt: t, updatedAt: t }, f, { originalDate: f.originalDate || f.date, originalStart: f.originalStart ?? f.start });
}
const mkSubs = (titles, keepDone) => (titles || []).map((s, i) => typeof s === 'string' ? { id: uid(), title: s, isCompleted: false, completedAt: null, order: i } : { id: uid(), title: s.title, isCompleted: keepDone ? !!s.isCompleted : false, completedAt: keepDone ? s.completedAt : null, order: i });
function pushMove(o, date, start, end) {
  if (o.date === date && o.start === start && o.end === end) return;
  (o.history ||= []).push({ t: 'moved', at: Date.now(), from: { date: o.date, start: o.start, end: o.end }, to: { date, start, end } });
  o.date = date; o.start = start; o.end = end;
}
function setDone(o, v) {
  if (!!o.isCompleted === !!v) return;
  o.isCompleted = !!v; (o.history ||= []).push({ t: v ? 'completed' : 'reopened', at: Date.now() });
  if (v) o.completedAt = Date.now();
}
function dayStatus(a, date) {
  const t = todayKey();
  if (a.isCompleted) return 'done';
  if (date < t) return 'over';
  if (date > t) return 'up';
  const n = nowMin();
  if (a.end <= n) return 'over';
  if (a.start <= n) return 'cur';
  return 'up';
}
function progressFor(date) {
  const l = actsOn(date); const done = l.filter(a => a.isCompleted).length;
  const over = l.filter(a => dayStatus(a, date) === 'over').length;
  return { total: l.length, done, left: l.length - done, over, pct: l.length ? Math.round(done / l.length * 100) : 0 };
}
function conflictsFor(date, start, end, ignore = []) {
  return actsOn(date).filter(b => !ignore.includes(b.id) && b.start < end && start < b.end);
}
function planPush(date, movingId, start, end, ignore = []) {
  const others = actsOn(date).filter(b => b.id !== movingId && !ignore.includes(b.id) && b.end > start).sort((a, b) => a.start - b.start);
  let cursor = end; const shifts = [];
  for (const b of others) {
    if (b.start >= cursor) break;
    const dur = b.end - b.start; const ns = cursor; const ne = ns + dur;
    if (ne > 1440) return { ok: false, shifts };
    shifts.push({ id: b.id, start: ns, end: ne }); cursor = ne;
  }
  return { ok: true, shifts };
}
function freeSlots(date, dur, from, ignore = [], n = 3) {
  const busy = actsOn(date).filter(b => !ignore.includes(b.id));
  const step = 15, out = [];
  const lo = Math.min(settings.scheduleStart, from);
  const cands = [];
  for (let s = Math.ceil(lo / step) * step; s + dur <= Math.max(settings.scheduleEnd, 1440); s += step) cands.push(s);
  cands.sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
  for (const s of cands) { if (!busy.some(b => b.start < s + dur && s < b.end)) { out.push(s); if (out.length >= n) break; } }
  return out.sort((a, b) => a - b);
}

/* ================= recurring ================= */
function ruleMatches(r, date) {
  if (!r || date < r.startDate || (r.endDate && date > r.endDate) || (r.exceptions || []).includes(date)) return false;
  const diff = daysBetween(r.startDate, date); const iv = Math.max(1, r.interval || 1);
  switch (r.frequency) {
    case 'daily': return diff % iv === 0;
    case 'weekdays': return (r.weekdays || []).includes(dow(date));
    case 'weekly': return dow(date) === dow(r.startDate) && Math.floor(diff / 7) % iv === 0;
    case 'monthly': { const a = parseKey(r.startDate), b = parseKey(date); const md = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth(); const last = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate(); return md % iv === 0 && b.getDate() === Math.min(a.getDate(), last); }
    case 'custom': return diff % iv === 0;
  }
  return false;
}
function ruleText(r) {
  const iv = r.interval || 1;
  const f = { daily: iv > 1 ? `Every ${iv} days` : 'Every day', weekdays: (r.weekdays || []).length === 7 ? 'Every day' : (r.weekdays || []).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => WD[d]).join(', '), weekly: iv > 1 ? `Every ${iv} weeks on ${WD[dow(r.startDate)]}` : `Weekly on ${WD[dow(r.startDate)]}`, monthly: `Monthly on day ${parseKey(r.startDate).getDate()}`, custom: `Every ${iv} days` }[r.frequency] || '';
  return f + (r.endDate ? ` · until ${fmtShort(r.endDate)}` : '');
}
function instFromRule(r, date) {
  const t = r.activityTemplate;
  return newActivity({ date, title: t.title, description: t.description || '', notes: t.notes || '', start: t.start, end: t.end, categoryId: t.categoryId || null, color: t.color || null, priority: t.priority || 'medium', subtasks: mkSubs(t.subtasks), reminder: t.reminder ?? null, seriesId: r.id, seriesDate: date });
}
function ensureRecurring(date) {
  const rules = [...S.recurring.values()].filter(r => ruleMatches(r, date));
  if (!rules.length) return;
  const have = new Set([...S.activities.values()].filter(a => a.seriesId).map(a => a.seriesId + '|' + a.seriesDate));
  for (const r of rules) if (!have.has(r.id + '|' + date)) { const a = instFromRule(r, date); a.duration = a.end - a.start; quietPut('activities', a); }
}
function virtualCount(date, have) {
  let n = actsOn(date).length;
  for (const r of S.recurring.values()) if (ruleMatches(r, date) && !have.has(r.id + '|' + date)) n++;
  return n;
}

/* ================= state ================= */
const state = { view: 'today', today: todayKey(), calMode: 'day', calDate: todayKey(), selecting: false, sel: new Set(), selDate: null, inbox: { q: '', status: 'active', cat: '', pri: '', sort: 'created' }, libTab: 'activities', firstScroll: true, scroll: {} };
const viewDate = () => state.view === 'calendar' ? state.calDate : state.today;

/* ================= theme ================= */
const mq = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  let dark;
  if (settings.theme === 'dark') dark = true; else if (settings.theme === 'light') dark = false;
  else { const v = document.documentElement.dataset.theme; dark = v === 'dark' ? true : v === 'light' ? false : mq.matches; }
  document.documentElement.classList.toggle('dark', dark);
  const m = $('meta[name=theme-color]'); if (m) m.content = dark ? '#0f0f11' : '#f4f4f2';
}
mq.addEventListener?.('change', applyTheme);
new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

/* ================= toast / banner / saved ================= */
let toastT = 0;
function toast(msg, undo) {
  const el = $('#toast'); clearTimeout(toastT); el.classList.toggle('insheet', sheets.length > 0);
  el.innerHTML = `<div role="status"><span>${esc(msg)}</span>${undo ? '<button data-a="undo">Undo</button>' : ''}</div>`;
  toastT = setTimeout(() => el.innerHTML = '', undo ? 5000 : 2600);
}
function updSaved() {
  const t = pending ? 'Saving…' : saveErr ? 'Not saved — see Settings' : lastSaved ? 'Saved ' + new Date(lastSaved).toLocaleTimeString(LOC, { hour: '2-digit', minute: '2-digit' }) : (idb ? 'All changes saved' : 'Temporary storage');
  $$('.saved').forEach(e => e.textContent = t);
  const c = $('#cloudstate'); if (c) c.textContent = cloudText();
}
const cloudText = () => !cloud ? 'Not available in this view' : !settings.cloudBackup ? 'Off' : cloudState === 'error' ? 'Error — local data is still safe' : cloudState === 'too large' ? 'Data too large for cloud backup' : cloudLast ? 'Backed up ' + new Date(cloudLast).toLocaleString(LOC, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'On';

/* ================= render ================= */
function render() {
  applyTheme();
  const m = $('#main');
  state.scroll[state.view + state.calMode] = scrollY;
  let h = '';
  if (state.view === 'today') h = viewToday();
  else if (state.view === 'inbox') h = viewInbox();
  else if (state.view === 'calendar') h = viewCalendar();
  else h = viewLibrary();
  m.innerHTML = h;
  renderNav();
  updSaved();
  if (state.view === 'inbox') renderInboxList();
  const bulk = $('#bulk'); if (bulk) bulk.remove();
  if (state.selecting) document.body.insertAdjacentHTML('beforeend', `<div id="bulk"><b>${state.sel.size} selected</b><button data-a="bulkDone">Done ✓</button><button data-a="bulkCopy">Copy</button><button data-a="bulkMove">Move</button><button data-a="bulkDel">Delete</button><button data-a="selEnd">✕</button></div>`);
  $('#fab').style.display = state.selecting ? 'none' : '';
}
function renderNav() {
  const ib = [...S.inbox.values()].filter(i => !i.isCompleted && !i.isArchived && !i.assignedDate).length;
  const items = [['today', 'Today', IC.today], ['inbox', 'Inbox', IC.inbox], ['calendar', 'Calendar', IC.cal], ['library', 'Library', IC.lib]];
  $('#nav').innerHTML = items.map(([k, l, i]) => `<button data-a="nav" data-v="${k}" class="${state.view === k ? 'on' : ''}" aria-label="${l}">${i}<span>${l}</span>${k === 'inbox' && ib ? `<em class="bd">${ib > 99 ? '99+' : ib}</em>` : ''}</button>`).join('');
}
function header(title, sub) {
  return `<header class="top"><div><div class="sub">${esc(sub)}</div><h1>${esc(title)}</h1></div><div class="tools"><button class="ib" data-a="search" aria-label="Search">${IC.search}</button><button class="ib" data-a="settings" aria-label="Settings">${IC.gear}</button></div></header>`;
}

/* ---------- Today / Day view ---------- */
function viewToday() {
  const d = state.today;
  return header('Today', fmtLong(d)) + dayBody(d, true);
}
function dayBody(date, isToday) {
  ensureRecurring(date);
  const p = progressFor(date);
  let h = '';
  h += `<section class="card prog">${p.total ? `<div class="pg-top"><div><b>${p.done}</b> <span class="sub">of ${p.total} done</span></div><button class="lnk" data-a="review" data-d="${date}">Review</button></div><div class="bar"><i style="width:${p.pct}%"></i></div><div class="stats"><span>${p.total} total</span><span>${p.left} remaining</span>${p.over ? `<span class="red">${p.over} overdue</span>` : ''}<span>${p.pct}%</span><span class="saved" style="margin-left:auto"></span></div>`
    : `<div class="pg-top"><div><b style="font-size:16px">Nothing planned${isToday ? ' yet' : ''}</b><div class="sub">Tap a time below, or reuse an earlier plan.</div></div></div><div class="chips" style="padding:12px 0 0"><button class="chip" data-a="copyFrom" data-src="yesterday" data-d="${date}">${IC.copy}Copy previous day</button><button class="chip" data-a="copyFrom" data-src="lastweek" data-d="${date}">Same day last week</button><button class="chip" data-a="copyFrom" data-src="template" data-d="${date}">Use a template</button></div>`}</section>`;
  h += `<div class="chips"><button class="chip" data-a="copyFrom" data-d="${date}">${IC.copy}Copy plan</button><button class="chip ${state.selecting ? 'on' : ''}" data-a="selStart" data-d="${date}">${IC.sel}Select</button><button class="chip" data-a="toggleMode">${IC.move}${settings.dragMode === 'push' ? 'Push mode' : 'Fixed mode'}</button><button class="chip" data-a="dayMenu" data-d="${date}">${IC.more}More</button></div>`;
  // assigned (date without time)
  const asg = [...S.inbox.values()].filter(i => i.assignedDate === date && !i.isArchived).sort((a, b) => a.isCompleted - b.isCompleted || a.createdAt - b.createdAt);
  if (asg.length) h += `<h2 class="sec">For this day · no set time</h2><div class="card list">${asg.map(i => inboxRow(i, true)).join('')}</div>`;
  h += timeline(date);
  // unfinished
  let unf = [];
  if (isToday) unf = [...S.activities.values()].filter(a => a.date < date && !a.isCompleted && !a.archived).sort((a, b) => b.date.localeCompare(a.date) || a.start - b.start);
  else if (date < todayKey()) unf = actsOn(date).filter(a => !a.isCompleted);
  if (unf.length) h += `<h2 class="sec">UNFINISHED TASKS <span>${unf.length}</span></h2><div class="card list">${unf.slice(0, 60).map(a => `<div class="row" data-a="unfin" data-id="${a.id}"><span class="dot" style="background:${esc(colorOf(a))}"></span><div class="grow"><div class="t">${esc(a.title || 'Untitled')}</div><div class="m"><span>${relDay(a.date)} · ${fmtT(a.start)}–${fmtT(a.end)}</span>${a.subtasks?.length ? `<span>${a.subtasks.filter(s => s.isCompleted).length}/${a.subtasks.length} subtasks</span>` : ''}</div></div><span class="pill">Choose</span></div>`).join('')}</div><p class="note">Unfinished activities stay where they are until you decide what to do with them.</p>`;
  const day = S.days.get(date);
  h += `<h2 class="sec">Daily notes</h2><div class="card dn"><textarea id="dnotes" data-d="${date}" placeholder="Notes for ${esc(fmtShort(date))}…">${esc(day?.dailyNotes || '')}</textarea></div>`;
  return h;
}
function timeline(date) {
  const acts = actsOn(date);
  let lo = settings.scheduleStart, hi = settings.scheduleEnd;
  for (const a of acts) { lo = Math.min(lo, Math.floor(a.start / 60) * 60); hi = Math.max(hi, Math.ceil(a.end / 30) * 30); }
  hi = Math.min(Math.max(hi, lo + 60), 1440);
  const iv = settings.interval; const H = (hi - lo) * PPM;
  let h = `<div class="tl" id="tl" data-d="${date}" data-lo="${lo}" style="height:${H}px">`;
  for (let m = lo; m < hi; m += iv) h += `<div class="slot ${m % 60 ? 'half' : ''}" data-a="slot" data-m="${m}" style="top:${(m - lo) * PPM}px;height:${iv * PPM}px">${m % 60 === 0 || iv < 60 ? `<span class="tlab">${m % 60 === 0 ? fmtT(m) : ''}</span>` : ''}</div>`;
  // overlap layout
  const cols = []; const placed = [];
  let cluster = [], clusterEnd = -1;
  const flush = () => { const n = Math.max(1, ...cluster.map(c => c.col + 1)); cluster.forEach(c => c.n = n); cluster = []; };
  for (const a of acts) {
    if (a.start >= clusterEnd && cluster.length) { flush(); cols.length = 0; }
    let c = cols.findIndex(e => e <= a.start); if (c < 0) { c = cols.length; cols.push(0); }
    cols[c] = a.end; const p = { a, col: c }; placed.push(p); cluster.push(p); clusterEnd = Math.max(clusterEnd, a.end);
  }
  if (cluster.length) flush();
  const L = 54, R = 6;
  for (const { a, col, n } of placed) {
    const st = dayStatus(a, date);
    const past = date < todayKey() || (date === todayKey() && a.end <= nowMin());
    const top = (a.start - lo) * PPM + 1, ht = Math.max((a.end - a.start) * PPM - 3, 22);
    const w = `calc((100% - ${L + R}px) / ${n})`;
    const sl = a.subtasks || [];
    const subs = sl.length ? ` · ${sl.filter(s => s.isCompleted).length}/${sl.length}` : '';
    const showMeta = ht >= 40;
    const fit = sl.length && showMeta ? Math.max(0, Math.floor((ht - 46) / 24)) : 0;
    let body = '';
    const tag = st === 'over' && showMeta ? '<span class="tag">Overdue</span>' : '';
    const pri = a.priority === 'high' ? '<span style="color:var(--red)">! </span>' : '';
    const icons = `${a.seriesId ? ' · ↻' : ''}${a.reminder != null ? ' · ⏰' : ''}`;
    if (sl.length && showMeta && fit === 0) {
      // short block: time beside the title, subtasks as a tappable preview line
      body = `<div class="t">${pri}${esc(a.title || 'Untitled')}<span class="tm">${fmtT(a.start)}–${fmtT(a.end)}</span>${tag}</div><button class="sp" data-a="subs" data-id="${a.id}"><b>${sl.filter(s => s.isCompleted).length}/${sl.length}</b> ${sl.map(s => `${s.isCompleted ? '✓' : '○'} ${esc(s.title)}`).join('  ')}</button>`;
    } else {
      body = `<div class="t">${pri}${esc(a.title || 'Untitled')}${tag}</div>${showMeta ? `<div class="m">${fmtT(a.start)}–${fmtT(a.end)}${subs}${icons}</div>` : ''}`;
      if (fit > 0) {
        const show = sl.length <= fit ? sl : sl.slice(0, fit - 1);
        body += `<div class="sl">${show.map((x, i) => `<button class="sb ${x.isCompleted ? 'on' : ''}" data-a="toggleSub" data-id="${a.id}" data-i="${i}" aria-label="Subtask ${esc(x.title)}"><i>${IC.check}</i><span>${esc(x.title)}</span></button>`).join('')}${show.length < sl.length ? `<button class="sb more" data-a="subs" data-id="${a.id}">+${sl.length - show.length} more</button>` : ''}</div>`;
      }
    }
    h += `<div class="act ${st === 'done' ? 'done' : ''} ${st === 'cur' ? 'cur' : ''} ${st === 'over' ? 'over' : ''} ${past ? 'past' : ''} ${state.selecting && state.sel.has(a.id) ? 'sel' : ''}" data-a="act" data-id="${a.id}" style="--c:${esc(colorOf(a))};top:${top}px;height:${ht}px;left:calc(${L}px + ${w} * ${col});width:calc(${w} - 3px);${ht < 34 ? 'padding-top:2px;padding-bottom:0' : ''}">
      ${body}
      ${state.selecting ? '' : `<button class="chk" data-a="toggleAct" data-id="${a.id}" aria-label="Complete"><i>${IC.check}</i></button><div class="rz" aria-hidden="true"></div>`}</div>`;
  }
  if (date === todayKey()) { const n = nowMin(); if (n >= lo && n <= hi) h += `<div class="now" id="nowline" style="top:${(n - lo) * PPM}px"></div>`; }
  h += '</div>';
  if (!acts.length) h += `<p class="note" style="text-align:center">Tap any time slot to add an activity. Long-press an activity to drag it; drag its bottom edge to change the duration.</p>`;
  return h;
}

/* ---------- Inbox ---------- */
function viewInbox() {
  const n = [...S.inbox.values()].filter(i => !i.isCompleted && !i.isArchived).length;
  const f = state.inbox;
  return header('Inbox', n ? `${n} open item${n > 1 ? 's' : ''}` : 'Capture now, plan later') +
    `<form class="card qa" id="qaForm"><input id="qaIn" placeholder="Add to Inbox…" enterkeyhint="done" autocomplete="off" aria-label="Quick add to inbox"><button class="btn ac" type="submit">Add</button></form>
    <div class="srch">${IC.search}<input id="ibq" type="search" placeholder="Search inbox" value="${esc(f.q)}"></div>
    <div class="seg" style="margin-top:10px" id="ibst">${[['active', 'Open'], ['planned', 'Dated'], ['done', 'Completed'], ['archived', 'Archived']].map(([k, l]) => `<button data-a="ibStatus" data-v="${k}" class="${f.status === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="filters"><select id="ibcat" aria-label="Category"><option value="">All categories</option>${cats().map(c => `<option value="${c.id}" ${f.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select><select id="ibpri" aria-label="Priority"><option value="">Any priority</option>${Object.entries(PRI).map(([k, l]) => `<option value="${k}" ${f.pri === k ? 'selected' : ''}>${l}</option>`).join('')}</select><select id="ibsort" aria-label="Sort"><option value="created" ${f.sort === 'created' ? 'selected' : ''}>Newest first</option><option value="oldest" ${f.sort === 'oldest' ? 'selected' : ''}>Oldest first</option><option value="due" ${f.sort === 'due' ? 'selected' : ''}>Due date</option><option value="priority" ${f.sort === 'priority' ? 'selected' : ''}>Priority</option></select></div>
    <div id="iblist"></div>`;
}
function inboxRow(i, compact) {
  const t = todayKey(); const over = i.dueDate && i.dueDate < t && !i.isCompleted; const c = catOf(i.categoryId);
  return `<div class="row ${i.isCompleted ? 'done' : ''}" data-a="openInbox" data-id="${i.id}"><button class="cbw" data-a="toggleInbox" data-id="${i.id}" aria-label="Complete"><span class="cb ${i.isCompleted ? 'on' : ''}">${IC.check}</span></button><div class="grow"><div class="t">${i.priority === 'high' ? '<span style="color:var(--red)">! </span>' : ''}${esc(i.title)}</div><div class="m">${c ? `<span><span class="dot" style="background:${esc(c.color)}"></span> ${esc(c.name)}</span>` : ''}${i.dueDate ? `<span class="${over ? 'red' : ''}">${over ? 'Overdue · ' : 'Due '}${relDay(i.dueDate)}</span>` : ''}${!compact && i.assignedDate ? `<span>Planned ${relDay(i.assignedDate)}</span>` : ''}${i.subtasks?.length ? `<span>${i.subtasks.filter(s => s.isCompleted).length}/${i.subtasks.length}</span>` : ''}${i.reminderAt ? '<span>⏰</span>' : ''}</div></div>${compact ? `<button class="btn sm" data-a="schedInbox" data-id="${i.id}">Schedule</button>` : ''}</div>`;
}
function renderInboxList() {
  const el = $('#iblist'); if (!el) return;
  const f = state.inbox, q = f.q.trim().toLowerCase();
  let l = [...S.inbox.values()].filter(i => {
    if (f.status === 'active' && (i.isCompleted || i.isArchived || i.assignedDate)) return false;
    if (f.status === 'planned' && (i.isCompleted || i.isArchived || !i.assignedDate)) return false;
    if (f.status === 'done' && (!i.isCompleted || i.isArchived)) return false;
    if (f.status === 'archived' && !i.isArchived) return false;
    if (f.cat && i.categoryId !== f.cat) return false;
    if (f.pri && i.priority !== f.pri) return false;
    if (q && ![i.title, i.description, i.notes, ...(i.subtasks || []).map(s => s.title)].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  const pr = { high: 0, medium: 1, low: 2 };
  l.sort(f.sort === 'oldest' ? (a, b) => a.createdAt - b.createdAt : f.sort === 'due' ? (a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || b.createdAt - a.createdAt : f.sort === 'priority' ? (a, b) => pr[a.priority] - pr[b.priority] || b.createdAt - a.createdAt : (a, b) => b.createdAt - a.createdAt);
  const overdue = f.status === 'active' ? l.filter(i => i.dueDate && i.dueDate < todayKey()) : [];
  if (!l.length) { el.innerHTML = `<div class="card empty" style="margin-top:6px"><b>${q || f.cat || f.pri ? 'No matches' : f.status === 'active' ? 'Inbox is clear' : 'Nothing here'}</b>${f.status === 'active' && !q ? 'Things to remember without a date or time go here — research shoes, call someone, an idea.' : ''}</div>`; return; }
  el.innerHTML = (overdue.length ? `<p class="note red" style="margin-top:2px">${overdue.length} overdue</p>` : '') + `<div class="card list">${l.map(i => inboxRow(i)).join('')}</div>`;
}

/* ---------- Calendar ---------- */
function viewCalendar() {
  const d = state.calDate, mode = state.calMode;
  let label = mode === 'day' ? relDay(d) === fmtMed(d) ? fmtLong(d) : `${relDay(d)} · ${fmtShort(d)}` : mode === 'week' ? weekLabel(d) : parseKey(d).toLocaleDateString(LOC, { month: 'long', year: 'numeric' });
  let h = header('Calendar', d === todayKey() ? 'Today' : fmtMed(d));
  h += `<div class="seg">${['day', 'week', 'month'].map(m => `<button data-a="calMode" data-v="${m}" class="${mode === m ? 'on' : ''}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div>`;
  h += `<div class="calnav"><button class="ib" data-a="calStep" data-v="-1" aria-label="Previous">${IC.l}</button><div class="lbl">${esc(label)}<input type="date" id="calpick" value="${d}" aria-label="Pick a date"></div><button class="ib" data-a="calStep" data-v="1" aria-label="Next">${IC.r}</button></div>`;
  h += `<div class="chips"><button class="chip" data-a="calGo" data-v="${addDays(todayKey(), -1)}">Yesterday</button><button class="chip ${d === todayKey() ? 'on' : ''}" data-a="calGo" data-v="${todayKey()}">Today</button><button class="chip" data-a="calGo" data-v="${addDays(todayKey(), 1)}">Tomorrow</button></div>`;
  if (mode === 'day') h += dayBody(d, false);
  else if (mode === 'week') h += weekView(d);
  else h += monthView(d);
  return h;
}
const weekStart = k => addDays(k, -((dow(k) + 6) % 7));
function weekLabel(k) { const s = weekStart(k), e = addDays(s, 6); return `${fmtShort(s)} – ${fmtShort(e)}`; }
function weekView(k) {
  const s = weekStart(k); let h = '<div class="card list">';
  for (let i = 0; i < 7; i++) {
    const d = addDays(s, i); ensureRecurring(d); const l = actsOn(d); const p = progressFor(d);
    h += `<button class="wrow ${d === todayKey() ? 'td' : ''}" data-a="calGoDay" data-v="${d}"><div class="d"><small>${WD[dow(d)]}</small><b>${parseKey(d).getDate()}</b></div><ul>${l.length ? l.slice(0, 5).map(a => `<li class="${a.isCompleted ? 'done' : ''}"><span class="dot" style="background:${esc(colorOf(a))}"></span><time>${fmtT(a.start)}</time><span>${esc(a.title || 'Untitled')}</span></li>`).join('') + (l.length > 5 ? `<li class="sub">+${l.length - 5} more</li>` : '') : '<li class="sub">Nothing planned</li>'}</ul>${l.length ? `<span class="pill">${p.done}/${p.total}</span>` : ''}</button>`;
  }
  return h + '</div>';
}
function monthView(k) {
  const first = parseKey(k); first.setDate(1); const fk = dkey(first); const start = weekStart(fk);
  const have = new Set([...S.activities.values()].filter(a => a.seriesId).map(a => a.seriesId + '|' + a.seriesDate));
  let h = '<div class="card mgrid">' + ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(w => `<div class="wh">${w}</div>`).join('');
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i); const out = parseKey(d).getMonth() !== first.getMonth();
    if (i === 35 && out) break;
    const l = actsOn(d); const n = virtualCount(d, have);
    const dots = l.slice(0, 3).map(a => `<i style="background:${esc(colorOf(a))}"></i>`).join('') + (n > l.length && l.length < 3 ? '<i style="background:var(--mut)"></i>' : '');
    h += `<button class="mday ${out ? 'out' : ''} ${d === todayKey() ? 'td' : ''} ${d === k ? 'sl' : ''}" data-a="calGoDay" data-v="${d}" aria-label="${fmtLong(d)}${n ? `, ${n} activities` : ''}"><span>${parseKey(d).getDate()}</span><span class="ds">${dots}</span></button>`;
  }
  h += '</div>';
  const p = progressFor(k);
  h += `<p class="note">${fmtLong(k)}: ${p.total ? `${p.total} planned, ${p.done} done` : 'nothing planned'}. Tap a day to open it.</p>`;
  return h;
}

/* ---------- Library ---------- */
function viewLibrary() {
  const t = state.libTab;
  let h = header('Library', 'Reusable activities, templates & routines');
  h += `<div class="seg">${[['activities', 'Activities'], ['templates', 'Templates'], ['routines', 'Routines'], ['categories', 'Categories']].map(([k, l]) => `<button data-a="libTab" data-v="${k}" class="${t === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (t === 'activities') {
    const l = [...S.library.values()].sort((a, b) => a.name.localeCompare(b.name));
    h += `<h2 class="sec">Saved activities<button class="lnk" data-a="libEdit">+ New</button></h2>`;
    h += l.length ? `<div class="card list">${l.map(e => `<div class="row" data-a="libEdit" data-id="${e.id}"><span class="dot" style="background:${esc(e.color || catOf(e.categoryId)?.color || '#7b8794')}"></span><div class="grow"><div class="t">${esc(e.name)}</div><div class="m"><span>${fmtDur(e.duration || 30)}</span>${catOf(e.categoryId) ? `<span>${esc(catOf(e.categoryId).name)}</span>` : ''}${e.subtasks?.length ? `<span>${e.subtasks.length} subtasks</span>` : ''}</div></div><button class="btn sm" data-a="libUse" data-id="${e.id}">Add</button></div>`).join('')}</div>` : `<div class="card empty"><b>No saved activities</b>Save activities you repeat often so you can add them in one tap.</div>`;
  } else if (t === 'templates') {
    const l = [...S.templates.values()].sort((a, b) => a.name.localeCompare(b.name));
    h += `<h2 class="sec">Day templates<button class="lnk" data-a="tplEdit">+ New</button></h2>`;
    h += l.length ? `<div class="card list">${l.map(e => `<div class="row" data-a="tplEdit" data-id="${e.id}"><div class="grow"><div class="t">${esc(e.name)}</div><div class="m"><span>${e.activities.length} activities</span>${e.description ? `<span>${esc(e.description)}</span>` : ''}</div></div><button class="btn sm" data-a="tplApply" data-id="${e.id}">Apply</button></div>`).join('')}</div>` : `<div class="card empty"><b>No templates yet</b>Open any day, tap More → Save day as template. Good starters: standard weekday, cleaning day, weekend routine.</div>`;
  } else if (t === 'routines') {
    const l = [...S.recurring.values()].filter(r => !r.endDate || r.endDate >= todayKey()).sort((a, b) => a.activityTemplate.start - b.activityTemplate.start);
    h += `<h2 class="sec">Recurring activities<button class="lnk" data-a="routineNew">+ New</button></h2>`;
    h += l.length ? `<div class="card list">${l.map(r => `<div class="row" data-a="routineEdit" data-id="${r.id}"><span class="dot" style="background:${esc(r.activityTemplate.color || catOf(r.activityTemplate.categoryId)?.color || '#7b8794')}"></span><div class="grow"><div class="t">${esc(r.activityTemplate.title)}</div><div class="m"><span>${fmtT(r.activityTemplate.start)}–${fmtT(r.activityTemplate.end)}</span><span>${esc(ruleText(r))}</span></div></div></div>`).join('')}</div>` : `<div class="card empty"><b>No routines</b>Set “Repeat” when editing an activity, or create one here.</div>`;
  } else {
    h += `<h2 class="sec">Categories<button class="lnk" data-a="catAdd">+ New</button></h2><div class="card list">${cats().map(c => `<div class="row"><input type="color" value="${esc(c.color)}" data-cat-color="${c.id}" aria-label="Color" style="width:32px;height:32px;border:0;padding:0;background:none;flex:none"><input value="${esc(c.name)}" data-cat-name="${c.id}" aria-label="Category name" style="flex:1;border:0;background:transparent;font-size:16px;outline:0;padding:8px 0"><button class="mini" data-a="catDel" data-id="${c.id}" aria-label="Delete">${IC.trash}</button></div>`).join('')}</div><p class="note">Colours are used sparingly: a thin edge and a light tint on each block.</p>`;
  }
  return h;
}

/* ================= sheets ================= */
const sheets = [];
function openSheet({ title, body, foot = '', full = false, onMount, onClose, refresh }) {
  const layer = document.createElement('div'); layer.className = 'layer';
  layer.innerHTML = `<div class="bk"></div><div class="sheet ${full ? 'full' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sh-h"><h3>${esc(title)}</h3><button class="ib" data-close aria-label="Close">${IC.x}</button></div><div class="sh-b">${body}</div>${foot ? `<div class="sh-f">${foot}</div>` : ''}</div>`;
  $('#layers').appendChild(layer); $('#toast').innerHTML = '';
  const s = { el: layer, close, refresh, onClose };
  function close() { const i = sheets.indexOf(s); if (i >= 0) sheets.splice(i, 1); layer.remove(); onClose?.(); document.body.style.overflow = sheets.length ? 'hidden' : ''; }
  layer.querySelector('.bk').onclick = close;
  layer.querySelector('[data-close]').onclick = close;
  sheets.push(s); document.body.style.overflow = 'hidden';
  onMount?.(layer.querySelector('.sheet'), s);
  return s;
}
const closeAll = () => [...sheets].reverse().forEach(s => s.close());
function refreshSheets() { sheets.forEach(s => s.refresh?.()); }
function confirmDlg(title, msg, ok = 'OK', danger = false, typeWord = null) {
  return new Promise(res => {
    let done = false;
    const s = openSheet({
      title, body: `<p style="margin:4px 2px 12px;color:var(--mut)">${esc(msg)}</p>${typeWord ? `<div class="grp"><div class="fld"><input id="cfw" placeholder="Type ${esc(typeWord)} to confirm" autocomplete="off"></div></div>` : ''}`,
      foot: `<button class="btn" data-x="0">Cancel</button><button class="btn ${danger ? 'dan' : 'pri'}" data-x="1" ${typeWord ? 'disabled' : ''}>${esc(ok)}</button>`,
      onClose: () => { if (!done) res(false); },
      onMount(el) {
        el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { done = true; res(b.dataset.x === '1'); s.close(); });
        if (typeWord) { const i = el.querySelector('#cfw'); i.oninput = () => el.querySelector('[data-x="1"]').disabled = i.value.trim().toUpperCase() !== typeWord; }
      }
    });
  });
}
function choiceDlg(title, msg, options) { // options: [{v,label,cls}]
  return new Promise(res => {
    let done = false;
    const s = openSheet({
      title, body: `${msg ? `<p style="margin:4px 2px 8px;color:var(--mut)">${esc(msg)}</p>` : ''}<div class="acts">${options.map(o => `<button class="btn ${o.cls || ''}" data-v="${esc(o.v)}">${o.icon || ''}${esc(o.label)}</button>`).join('')}</div>`,
      onClose: () => { if (!done) res(null); },
      onMount(el) { el.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { done = true; res(b.dataset.v); s.close(); }); }
    });
  });
}
function dateDlg(title, value, extra = '') {
  return new Promise(res => {
    let done = false;
    const s = openSheet({
      title, body: `<div class="grp"><div class="fld"><label>Date</label><input type="date" id="dd" value="${value}"></div>${extra}</div>`,
      foot: `<button class="btn" data-x="0">Cancel</button><button class="btn pri" data-x="1">Continue</button>`,
      onClose: () => { if (!done) res(null); },
      onMount(el) { el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { const v = el.querySelector('#dd').value; if (b.dataset.x === '1' && !isKey(v)) { toast('Pick a date'); return; } done = true; res(b.dataset.x === '1' ? { date: v, el } : null); s.close(); }); }
    });
  });
}

/* ================= conflict resolution ================= */
/* resolveAndCommit: n = activity in its new state. prev = stored version or null.
   Detects overlaps on n.date; never silently overwrites. */
function resolveAndCommit(n, label, opt = {}) {
  const prev = S.activities.get(n.id);
  const ignore = opt.ignore || [];
  const timeChanged = !prev || prev.date !== n.date || prev.start !== n.start || prev.end !== n.end;
  const conf = timeChanged ? conflictsFor(n.date, n.start, n.end, [n.id, ...ignore]) : [];
  const commit = (shifts = [], replace = [], toInbox = []) => mutate(label, api => {
    if (prev && timeChanged) { const o = clone(prev); Object.assign(o, n, { date: prev.date, start: prev.start, end: prev.end, history: n.history || prev.history }); pushMove(o, n.date, n.start, n.end); api.put('activities', o); }
    else api.put('activities', n);
    shifts.forEach(s => api.edit('activities', s.id, o => pushMove(o, o.date, s.start, s.end)));
    replace.forEach(id => api.del('activities', id));
    toInbox.forEach(id => { const a = api.get('activities', id); if (a) { api.put('inbox', inboxFromActivity(a)); api.del('activities', id); } });
    opt.extra?.(api);
  });
  if (!conf.length) { commit(); opt.done?.(); return; }
  if (settings.dragMode === 'push' && !opt.forceAsk) {
    const p = planPush(n.date, n.id, n.start, n.end, ignore);
    if (p.ok) { commit(p.shifts); opt.done?.(); toast(`${label} · pushed ${p.shifts.length} later`, doUndo); return; }
  }
  showConflict(n, conf, commit, opt);
}
function showConflict(n, conf, commit, opt) {
  const p = planPush(n.date, n.id, n.start, n.end, opt.ignore || []);
  const free = freeSlots(n.date, n.end - n.start, n.start, [n.id, ...(opt.ignore || [])]);
  let chosen = false;
  const s = openSheet({
    title: 'Time conflict',
    body: `<p style="margin:4px 2px 10px;color:var(--mut)"><b style="color:var(--ink)">${esc(n.title || 'Untitled')}</b> (${fmtT(n.start)}–${fmtT(n.end)}, ${relDay(n.date)}) overlaps with:</p>
      <div class="grp">${conf.map(c => `<div class="fld"><span class="dot" style="background:${esc(colorOf(c))}"></span><span style="flex:1">${esc(c.title || 'Untitled')}</span><span class="sub">${fmtT(c.start)}–${fmtT(c.end)}</span></div>`).join('')}</div>
      ${free.length ? `<h2 class="sec">Free times nearby</h2><div class="durs">${free.map(f => `<button data-free="${f}">${fmtT(f)}–${fmtT(f + n.end - n.start)}</button>`).join('')}</div>` : ''}
      <div class="acts">
        <button class="btn" data-o="both">${IC.copy}Keep both (overlap)</button>
        ${p.ok ? `<button class="btn" data-o="push">${IC.move}Push ${p.shifts.length} later</button>` : `<button class="btn" disabled>${IC.move}Push later — not enough room before midnight</button>`}
        <button class="btn" data-o="inbox">${IC.inbox}Move the other ${conf.length > 1 ? 'activities' : 'activity'} to Inbox</button>
        <button class="btn dan" data-o="replace">${IC.trash}Replace (delete the other${conf.length > 1 ? 's' : ''})</button>
        <button class="btn" data-o="other">${IC.today}Choose another time</button>
        <button class="btn" data-o="cancel">${IC.x}Cancel</button>
      </div>`,
    onClose: () => { if (!chosen) { render(); opt.cancel?.(); } },
    onMount(el) {
      el.querySelectorAll('[data-free]').forEach(b => b.onclick = () => { chosen = true; s.close(); const st = +b.dataset.free; const m = clone(n); m.end = st + (n.end - n.start); m.start = st; resolveAndCommit(m, opt.label || 'Saved', opt); });
      el.querySelectorAll('[data-o]').forEach(b => b.onclick = () => {
        const o = b.dataset.o; chosen = true; s.close();
        if (o === 'both') { commit(); opt.done?.(); }
        else if (o === 'push') { commit(p.shifts); opt.done?.(); }
        else if (o === 'replace') { commit([], conf.map(c => c.id)); opt.done?.(); }
        else if (o === 'inbox') { commit([], [], conf.map(c => c.id)); opt.done?.(); }
        else if (o === 'other') { render(); openEditor({ draft: n }); }
        else { render(); opt.cancel?.(); }
      });
    }
  });
}
function inboxFromActivity(a) {
  return { id: uid(), title: a.title || 'Untitled', description: a.description || '', notes: a.notes || '', categoryId: a.categoryId, priority: a.priority || 'medium', dueDate: null, reminderAt: null, assignedDate: null, subtasks: clone(a.subtasks || []), isCompleted: false, isArchived: false, fromActivity: { date: a.date, start: a.start, end: a.end, originalDate: a.originalDate }, createdAt: Date.now(), updatedAt: Date.now() };
}

/* ================= activity editor ================= */
function suggestions(q, cur) {
  q = q.trim().toLowerCase();
  const lib = [...S.library.values()].filter(e => !q || e.name.toLowerCase().includes(q)).slice(0, 8).map(e => ({ k: 'lib', id: e.id, name: e.name }));
  const seen = new Set(lib.map(l => l.name.toLowerCase()));
  const recent = [];
  for (const a of [...S.activities.values()].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const n = (a.title || '').trim(); if (!n || seen.has(n.toLowerCase()) || n.toLowerCase() === cur.toLowerCase()) continue;
    if (q && !n.toLowerCase().includes(q)) continue;
    seen.add(n.toLowerCase()); recent.push({ k: 'act', id: a.id, name: n }); if (recent.length >= 6) break;
  }
  return [...lib, ...recent].slice(0, 10);
}
function nextSlot(date) {
  const iv = settings.interval;
  if (date === todayKey()) { const n = Math.ceil((nowMin() + 1) / iv) * iv; if (n + iv <= 1440) return clamp(n, 0, 1440 - iv); }
  return clamp(settings.scheduleStart + 120, 0, 1440 - iv);
}
function openEditor({ id, date, start, end, draft, lib }) {
  const prev = id ? S.activities.get(id) : null;
  if (id && !prev) { toast('That activity no longer exists'); return; }
  let f;
  if (draft) f = clone(draft);
  else if (prev) f = clone(prev);
  else { const d = date || viewDate(); const st = start ?? nextSlot(d); f = newActivity({ date: d, start: st, end: Math.min(end ?? st + settings.interval, 1440) }); }
  if (lib) applyLib(f, S.library.get(lib));
  const stored = S.activities.get(f.id);
  const isNew = !stored;
  const rule = f.seriesId ? S.recurring.get(f.seriesId) : null;
  let rep = rule ? { frequency: rule.frequency, weekdays: [...(rule.weekdays || [])], interval: rule.interval || 1, endDate: rule.endDate || '' } : { frequency: '', weekdays: [1, 2, 3, 4, 5], interval: 1, endDate: '' };
  const repOrig = JSON.stringify(rep);
  let saveLib = isNew && settings.saveToLibraryDefault;
  let colorTouched = !!f.color;

  const body = `
    <div class="grp"><div class="fld col"><input class="ttl" id="e_title" placeholder="Activity name" value="${esc(f.title)}" autocomplete="off" enterkeyhint="done"><div class="sug" id="e_sug"></div></div></div>
    <div class="grp">
      <div class="fld"><label for="e_date">Date</label><input type="date" id="e_date" value="${f.date}"></div>
      <div class="fld"><label for="e_start">Start</label><input type="time" id="e_start" step="300" value="${inT(f.start)}"></div>
      <div class="fld"><label for="e_end">End</label><input type="time" id="e_end" step="300" value="${inT(f.end)}"></div>
      <div class="fld col"><label>Duration · <span id="e_durl"></span></label><div class="durs" id="e_durs">${[15, 30, 45, 60, 90, 120].map(m => `<button data-dur="${m}">${m < 60 ? m + 'm' : m / 60 + 'h'}${m === 90 ? '' : ''}</button>`).join('').replace('>1.5h<', '>90m<')}<button data-dur="custom">Custom</button></div></div>
    </div>
    <div class="grp">
      <div class="fld"><label for="e_cat">Category</label><select id="e_cat"><option value="">None</option>${cats().map(c => `<option value="${c.id}" ${f.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      <div class="fld col"><label>Colour</label><div class="sw" id="e_sw"></div></div>
      <div class="fld col"><label>Priority</label><div class="seg" id="e_pri" style="margin:6px 0 4px">${Object.entries(PRI).map(([k, l]) => `<button data-p="${k}" class="${f.priority === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    </div>
    <h2 class="sec">Subtasks <span id="e_subc"></span></h2>
    <div class="grp" style="padding:0 6px 0 4px"><div id="e_subs"></div><div class="sub-row" style="border-bottom:0"><span class="mini">${IC.plus}</span><input type="text" id="e_newsub" placeholder="Add subtask" enterkeyhint="enter" autocomplete="off"></div></div>
    <div class="grp">
      <div class="fld col"><label for="e_desc">Description</label><textarea id="e_desc" rows="2" placeholder="What is this about?">${esc(f.description)}</textarea></div>
      <div class="fld col"><label for="e_notes">Notes</label><textarea id="e_notes" rows="3" placeholder="e.g. Start with white laundry">${esc(f.notes)}</textarea></div>
    </div>
    <div class="grp">
      <div class="fld"><label for="e_rem">Reminder</label><select id="e_rem"><option value="">None</option><option value="0">At start time</option><option value="5">5 min before</option><option value="10">10 min before</option><option value="15">15 min before</option><option value="30">30 min before</option><option value="60">1 hour before</option><option value="custom">Custom…</option></select></div>
      <div class="fld" id="e_remc" hidden><label for="e_remm">Minutes before</label><input type="number" id="e_remm" min="0" max="1440" inputmode="numeric"></div>
      <div class="fld"><label for="e_rep">Repeat</label><select id="e_rep"><option value="">Does not repeat</option><option value="daily">Every day</option><option value="weekdays">Selected weekdays</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="custom">Every N days</option></select></div>
      <div class="fld col" id="e_repx" hidden></div>
    </div>
    <div class="grp">
      <div class="fld"><span class="l">Completed</span><span id="e_doneat" class="sub" style="flex:1"></span><input type="checkbox" class="toggle" id="e_done" ${f.isCompleted ? 'checked' : ''}></div>
      <div class="fld"><span class="l" style="width:auto;flex:1">Save to Library</span><input type="checkbox" class="toggle" id="e_lib" ${saveLib ? 'checked' : ''}></div>
    </div>
    ${isNew ? '' : `<div class="acts">
      <button class="btn" data-e="dup">${IC.dup}Duplicate</button>
      <button class="btn" data-e="inbox">${IC.inbox}Move to Inbox</button>
      <button class="btn" data-e="tomorrow">${IC.r}Move to next day</button>
      <button class="btn" data-e="archive">${IC.arch}Archive</button>
      <button class="btn dan" data-e="del">${IC.trash}Delete</button>
    </div>
    <p class="note">Created ${new Date(f.createdAt).toLocaleString(LOC)}${f.originalDate && (f.originalDate !== f.date || f.originalStart !== f.start) ? ` · originally ${fmtMed(f.originalDate)} ${fmtT(f.originalStart ?? f.start)}` : ''}${(f.history || []).filter(h => h.t === 'moved').length ? ` · moved ${(f.history || []).filter(h => h.t === 'moved').length}×` : ''}</p>`}`;
  const s = openSheet({
    title: isNew ? 'New activity' : 'Activity', body, full: true,
    foot: `<button class="btn" data-close2>Cancel</button><button class="btn pri" id="e_save">Save</button>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      const title = g('e_title');
      if (isNew && !draft) setTimeout(() => title.focus(), 60);
      el.querySelector('[data-close2]').onclick = () => sh.close();
      // suggestions
      const drawSug = () => { const l = suggestions(title.value, title.value); g('e_sug').innerHTML = l.map(x => `<button data-k="${x.k}" data-id="${x.id}">${x.k === 'lib' ? '★ ' : ''}${esc(x.name)}</button>`).join(''); };
      title.oninput = drawSug; drawSug();
      g('e_sug').onclick = e => {
        const b = e.target.closest('button'); if (!b) return;
        readForm();
        if (b.dataset.k === 'lib') applyLib(f, S.library.get(b.dataset.id));
        else { const a = S.activities.get(b.dataset.id); if (a) { f.title = a.title; f.categoryId = a.categoryId; f.color = a.color; if (!f.subtasks.length && a.subtasks?.length) f.subtasks = mkSubs(a.subtasks.map(x => x.title)); if (!f.notes) f.notes = a.notes || ''; if (!f.description) f.description = a.description || ''; } }
        colorTouched = !!f.color; fill(); drawSug();
      };
      // times
      const durl = () => { g('e_durl').textContent = f.end > f.start ? fmtDur(f.end - f.start) : 'end must be after start'; $$('#e_durs [data-dur]', el).forEach(b => b.classList.toggle('on', +b.dataset.dur === f.end - f.start)); };
      g('e_start').onchange = () => { const v = parseT(g('e_start').value); if (v == null) return; const d = f.end - f.start; f.start = v; f.end = Math.min(v + Math.max(d, 5), 1440); g('e_end').value = inT(f.end); durl(); };
      g('e_end').onchange = () => { const v = parseEnd(g('e_end').value, f.start); if (v == null) return; f.end = v; durl(); };
      g('e_durs').onclick = async e => {
        const b = e.target.closest('[data-dur]'); if (!b) return;
        let m = b.dataset.dur;
        if (m === 'custom') { const r = await numberDlg('Custom duration', 'Minutes', f.end - f.start, 5, 1440); if (r == null) return; m = r; }
        f.end = Math.min(f.start + +m, 1440); g('e_end').value = inT(f.end); durl();
        if (f.start + +m > 1440) toast('Trimmed to end at midnight');
      };
      // category & colour
      const drawSw = () => { const cur = f.color || catOf(f.categoryId)?.color || ''; g('e_sw').innerHTML = PALETTE.map(c => `<button data-c="${c}" style="background:${c}" class="${cur === c ? 'on' : ''}" aria-label="Colour ${c}"></button>`).join('') + `<input type="color" id="e_cc" value="${/^#[0-9a-f]{6}$/i.test(cur) ? cur : '#4f6bed'}" aria-label="Custom colour">`; };
      g('e_sw').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; f.color = b.dataset.c; colorTouched = true; drawSw(); };
      g('e_sw').oninput = e => { if (e.target.id === 'e_cc') { f.color = e.target.value; colorTouched = true; } };
      g('e_cat').onchange = () => { f.categoryId = g('e_cat').value || null; if (!colorTouched) f.color = null; drawSw(); };
      g('e_pri').onclick = e => { const b = e.target.closest('[data-p]'); if (!b) return; f.priority = b.dataset.p; $$('#e_pri button', el).forEach(x => x.classList.toggle('on', x === b)); };
      // subtasks
      const drawSubs = () => {
        g('e_subs').innerHTML = f.subtasks.map((st, i) => `<div class="sub-row ${st.isCompleted ? 'done' : ''}" data-i="${i}"><button class="cbw" data-s="tog" style="margin:0" aria-label="Toggle subtask"><span class="cb ${st.isCompleted ? 'on' : ''}">${IC.check}</span></button><input type="text" value="${esc(st.title)}" data-s="txt" aria-label="Subtask"><button class="mini" data-s="dup" aria-label="Duplicate subtask">${IC.dup}</button><button class="mini" data-s="del" aria-label="Delete subtask">${IC.x}</button></div>`).join('');
        g('e_subc').textContent = f.subtasks.length ? `${f.subtasks.filter(x => x.isCompleted).length}/${f.subtasks.length}` : '';
      };
      g('e_subs').onclick = e => {
        const b = e.target.closest('[data-s]'); if (!b || b.dataset.s === 'txt') return;
        const i = +b.closest('[data-i]').dataset.i; syncSubText();
        if (b.dataset.s === 'tog') {
          const st = f.subtasks[i]; st.isCompleted = !st.isCompleted; st.completedAt = st.isCompleted ? Date.now() : null;
          if (settings.autoCompleteParent && f.subtasks.length && f.subtasks.every(x => x.isCompleted) && !f.isCompleted) { setDone(f, true); g('e_done').checked = true; doneAt(); }
          if (!isNew) { // checking a subtask saves immediately
            mutate('', api => api.edit('activities', f.id, o => { o.subtasks = clone(f.subtasks); if (f.isCompleted && !o.isCompleted) setDone(o, true); }), { toast: false });
          }
        } else if (b.dataset.s === 'dup') f.subtasks.splice(i + 1, 0, { ...clone(f.subtasks[i]), id: uid(), isCompleted: false, completedAt: null });
        else f.subtasks.splice(i, 1);
        f.subtasks.forEach((x, j) => x.order = j); drawSubs();
      };
      const syncSubText = () => $$('#e_subs [data-s=txt]', el).forEach((inp, i) => { if (f.subtasks[i]) f.subtasks[i].title = inp.value; });
      g('e_newsub').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const v = e.target.value.trim(); if (!v) return; syncSubText(); f.subtasks.push({ id: uid(), title: v, isCompleted: false, completedAt: null, order: f.subtasks.length }); e.target.value = ''; drawSubs(); } };
      // reminder & repeat
      const remSel = g('e_rem');
      const setRem = () => { const r = f.reminder; if (r == null) remSel.value = ''; else if (['0', '5', '10', '15', '30', '60'].includes(String(r))) remSel.value = String(r); else { remSel.value = 'custom'; g('e_remm').value = r; } g('e_remc').hidden = remSel.value !== 'custom'; };
      remSel.onchange = () => { g('e_remc').hidden = remSel.value !== 'custom'; if (remSel.value === 'custom' && !g('e_remm').value) g('e_remm').value = 20; if (remSel.value !== '') maybeAskNotif(); };
      const repSel = g('e_rep');
      const drawRep = () => {
        const x = g('e_repx'); x.hidden = !rep.frequency;
        if (!rep.frequency) { x.innerHTML = ''; return; }
        let h = '';
        if (rep.frequency === 'weekdays') h += `<label>On</label><div class="wd">${[1, 2, 3, 4, 5, 6, 0].map(d => `<button data-wd="${d}" class="${rep.weekdays.includes(d) ? 'on' : ''}">${WD[d].slice(0, 2)}</button>`).join('')}</div>`;
        if (['daily', 'weekly', 'monthly', 'custom'].includes(rep.frequency)) h += `<label>Every</label><div style="display:flex;align-items:center;gap:8px;padding:4px 0 8px"><input type="number" id="e_iv" min="1" max="365" value="${rep.interval}" style="width:80px;background:var(--sf2);border-radius:8px;padding:8px;border:0"><span class="sub">${{ daily: 'day(s)', weekly: 'week(s)', monthly: 'month(s)', custom: 'day(s)' }[rep.frequency]}</span></div>`;
        h += `<label>Ends (optional)</label><input type="date" id="e_until" value="${rep.endDate}" style="padding:6px 0 10px">`;
        x.innerHTML = h;
      };
      repSel.onchange = () => { rep.frequency = repSel.value; if (rep.frequency === 'weekdays' && !rep.weekdays.length) rep.weekdays = [1, 2, 3, 4, 5]; drawRep(); };
      g('e_repx').onclick = e => { const b = e.target.closest('[data-wd]'); if (!b) return; const d = +b.dataset.wd; rep.weekdays = rep.weekdays.includes(d) ? rep.weekdays.filter(x => x !== d) : [...rep.weekdays, d]; b.classList.toggle('on'); };
      g('e_repx').oninput = e => { if (e.target.id === 'e_iv') rep.interval = Math.max(1, +e.target.value || 1); if (e.target.id === 'e_until') rep.endDate = e.target.value; };
      // completion
      const doneAt = () => g('e_doneat').textContent = f.isCompleted && f.completedAt ? 'at ' + new Date(f.completedAt).toLocaleString(LOC, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      g('e_done').onchange = () => { setDone(f, g('e_done').checked); doneAt(); if (!isNew) mutate(f.isCompleted ? 'Completed' : 'Marked not done', api => api.edit('activities', f.id, o => setDone(o, f.isCompleted))); };
      g('e_lib').onchange = () => saveLib = g('e_lib').checked;

      function readForm() {
        f.title = title.value.trim(); f.date = g('e_date').value || f.date;
        f.description = g('e_desc').value; f.notes = g('e_notes').value; syncSubText();
        f.subtasks = f.subtasks.filter(x => x.title.trim());
        const rv = remSel.value; f.reminder = rv === '' ? null : rv === 'custom' ? clamp(+g('e_remm').value || 0, 0, 1440) : +rv;
      }
      function fill() {
        title.value = f.title; g('e_start').value = inT(f.start); g('e_end').value = inT(f.end);
        g('e_cat').value = f.categoryId || ''; g('e_desc').value = f.description || ''; g('e_notes').value = f.notes || '';
        $$('#e_pri button', el).forEach(x => x.classList.toggle('on', x.dataset.p === f.priority));
        drawSw(); drawSubs(); durl(); setRem();
      }
      fill(); repSel.value = rep.frequency; drawRep(); doneAt();

      el.querySelectorAll('[data-e]').forEach(b => b.onclick = async () => {
        const k = b.dataset.e;
        if (k === 'dup') { sh.close(); duplicateActivity(f.id); }
        else if (k === 'inbox') { sh.close(); mutate('Moved to Inbox', api => { const a = api.get('activities', f.id); api.put('inbox', inboxFromActivity(a)); api.del('activities', f.id); }); }
        else if (k === 'tomorrow') { sh.close(); const a = clone(S.activities.get(f.id)); a.date = addDays(a.date, 1); resolveAndCommit(a, 'Moved to ' + relDay(a.date), { label: 'Moved' }); }
        else if (k === 'archive') { sh.close(); mutate('Archived', api => api.edit('activities', f.id, o => o.archived = true)); }
        else if (k === 'del') { if (await deleteActivity(f.id)) sh.close(); }
      });
      g('e_save').onclick = async () => {
        readForm();
        if (!f.title) { title.focus(); toast('Give the activity a name'); return; }
        if (!isKey(f.date)) { toast('Pick a valid date'); return; }
        if (!(f.end > f.start)) { toast('End time must be after start time'); return; }
        const repNow = JSON.stringify(rep);
        const repChanged = repNow !== repOrig;
        if (rep.frequency === 'weekdays' && !rep.weekdays.length) { toast('Pick at least one weekday'); return; }
        // recurring scope
        let scope = 'one';
        if (!isNew && stored.seriesId && S.recurring.has(stored.seriesId)) {
          const changed = repChanged || ['title', 'description', 'notes', 'categoryId', 'color', 'priority', 'start', 'end', 'reminder'].some(k => stored[k] !== f[k]) || JSON.stringify((stored.subtasks || []).map(x => x.title)) !== JSON.stringify(f.subtasks.map(x => x.title));
          if (changed) {
            scope = await choiceDlg('Recurring activity', 'Apply your changes to:', [{ v: 'one', label: 'Only this occurrence' }, { v: 'future', label: 'This and all future occurrences' }]);
            if (!scope) return;
          }
        }
        const libEntry = saveLib ? libFromActivity(f) : null;
        sh.close();
        const extra = api => {
          if (libEntry) { const ex = [...S.library.values()].find(e => e.name.toLowerCase() === libEntry.name.toLowerCase()); if (ex) libEntry.id = ex.id; api.put('library', libEntry); }
          applyRecurrence(api, f, rep, isNew ? null : stored, scope, repChanged);
        };
        resolveAndCommit(f, isNew ? 'Added' : 'Saved', { extra, label: isNew ? 'Added' : 'Saved' });
      };
    }
  });
  return s;
}
function applyLib(f, e) {
  if (!e) return;
  f.title = e.name; f.categoryId = e.categoryId || null; f.color = e.color || null;
  f.end = Math.min(f.start + (e.duration || 30), 1440);
  if (e.subtasks?.length) f.subtasks = mkSubs(e.subtasks);
  if (e.notes) f.notes = e.notes; if (e.description) f.description = e.description;
}
const libFromActivity = a => ({ id: uid(), name: a.title, categoryId: a.categoryId, color: a.color, duration: a.end - a.start, subtasks: a.subtasks.map(s => s.title), notes: a.notes || '', description: a.description || '' });
function tplFromActivity(a) { return { title: a.title, description: a.description || '', notes: a.notes || '', start: a.start, end: a.end, categoryId: a.categoryId, color: a.color, priority: a.priority, subtasks: (a.subtasks || []).map(s => s.title), reminder: a.reminder ?? null }; }
/* Recurrence: rules hold an activityTemplate; instances are materialised per date with seriesId + seriesDate */
function applyRecurrence(api, f, rep, stored, scope, repChanged) {
  const cur = api.get('activities', f.id); if (!cur) return;
  if (!stored || !stored.seriesId) { // not yet recurring
    if (!rep.frequency) return;
    const r = { id: uid(), activityTemplate: tplFromActivity(cur), frequency: rep.frequency, weekdays: rep.weekdays, interval: rep.interval, startDate: cur.date, endDate: rep.endDate || null, exceptions: [] };
    api.put('recurring', r);
    api.edit('activities', cur.id, o => { o.seriesId = r.id; o.seriesDate = cur.date; });
    return;
  }
  if (scope !== 'future') return;
  const rule = api.get('recurring', stored.seriesId); if (!rule) return;
  const from = stored.seriesDate || stored.date;
  if (!rep.frequency) { // stop repeating from here on
    api.edit('recurring', rule.id, r => r.endDate = addDays(from, -1));
    for (const a of [...S.activities.values()]) if (a.seriesId === rule.id && (a.seriesDate || a.date) > from && !a.isCompleted) api.del('activities', a.id);
    api.edit('activities', cur.id, o => { o.seriesId = null; o.seriesDate = null; });
    return;
  }
  const tpl = tplFromActivity(cur);
  if (repChanged || from > rule.startDate) {
    // split: old rule ends before this occurrence, new rule starts here
    if (from > rule.startDate) {
      api.edit('recurring', rule.id, r => r.endDate = addDays(from, -1));
      const nr = { id: uid(), activityTemplate: tpl, frequency: rep.frequency, weekdays: rep.weekdays, interval: rep.interval, startDate: from, endDate: rep.endDate || null, exceptions: (rule.exceptions || []).filter(d => d >= from) };
      api.put('recurring', nr);
      for (const a of [...S.activities.values()]) if (a.seriesId === rule.id && (a.seriesDate || a.date) >= from) {
        if (a.id === cur.id) api.edit('activities', a.id, o => o.seriesId = nr.id);
        else if (!a.isCompleted) api.del('activities', a.id); // re-materialised from the new rule
        else api.edit('activities', a.id, o => o.seriesId = nr.id);
      }
      return;
    }
    api.edit('recurring', rule.id, r => Object.assign(r, { activityTemplate: tpl, frequency: rep.frequency, weekdays: rep.weekdays, interval: rep.interval, endDate: rep.endDate || null }));
  } else api.edit('recurring', rule.id, r => r.activityTemplate = tpl);
  for (const a of [...S.activities.values()]) if (a.seriesId === rule.id && a.id !== cur.id && (a.seriesDate || a.date) > from && !a.isCompleted) api.del('activities', a.id);
}
async function deleteActivity(id) {
  const a = S.activities.get(id); if (!a) return false;
  if (a.seriesId && S.recurring.has(a.seriesId)) {
    const c = await choiceDlg('Delete recurring activity', `“${a.title}” repeats.`, [{ v: 'one', label: 'Delete only this occurrence', cls: 'dan' }, { v: 'future', label: 'Delete this and all future occurrences', cls: 'dan' }]);
    if (!c) return false;
    mutate(c === 'one' ? 'Deleted occurrence' : 'Deleted series from here', api => {
      const from = a.seriesDate || a.date;
      if (c === 'one') { api.edit('recurring', a.seriesId, r => (r.exceptions ||= []).push(from)); api.del('activities', id); }
      else {
        api.edit('recurring', a.seriesId, r => r.endDate = addDays(from, -1));
        for (const b of [...S.activities.values()]) if (b.seriesId === a.seriesId && (b.seriesDate || b.date) >= from && (!b.isCompleted || b.id === id)) api.del('activities', b.id);
        const r = api.get('recurring', a.seriesId); if (r && r.endDate < r.startDate) api.del('recurring', r.id);
      }
    });
    return true;
  }
  if (!await confirmDlg('Delete activity?', `“${a.title || 'Untitled'}” and its subtasks and notes will be removed. You can undo right after.`, 'Delete', true)) return false;
  mutate('Deleted', api => api.del('activities', id));
  return true;
}
function duplicateActivity(id) {
  const a = S.activities.get(id); if (!a) return;
  const d = a.end - a.start; const free = freeSlots(a.date, d, a.end, [], 1);
  const st = free.length && free[0] >= a.start ? free[0] : a.start;
  const n = newActivity({ ...clone(a), id: uid(), start: st, end: st + d, isCompleted: false, completedAt: null, subtasks: mkSubs(a.subtasks), seriesId: null, seriesDate: null, history: [{ t: 'created', at: Date.now() }], createdAt: 0, originalDate: null, originalStart: null, date: a.date });
  mutate('Duplicated', api => api.put('activities', n));
}
function numberDlg(title, label, value, min, max) {
  return new Promise(res => {
    let done = false;
    const s = openSheet({
      title, body: `<div class="grp"><div class="fld"><label>${esc(label)}</label><input type="number" id="nd" inputmode="numeric" min="${min}" max="${max}" value="${value}"></div></div>`,
      foot: `<button class="btn" data-x="0">Cancel</button><button class="btn pri" data-x="1">OK</button>`,
      onClose: () => { if (!done) res(null); },
      onMount(el) { const i = el.querySelector('#nd'); setTimeout(() => i.focus(), 50); el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { done = true; res(b.dataset.x === '1' ? clamp(Math.round(+i.value || min), min, max) : null); s.close(); }); }
    });
  });
}

/* ================= inbox item sheet & scheduling ================= */
function openInbox(id) {
  const prev = S.inbox.get(id); if (!prev) return;
  const f = clone(prev); f.subtasks ||= [];
  const s = openSheet({
    title: 'Inbox item', full: true,
    body: `<div class="grp"><div class="fld col"><input class="ttl" id="i_title" value="${esc(f.title)}" placeholder="Title"></div></div>
      <div class="grp"><div class="fld col"><label>Description</label><textarea id="i_desc" rows="2">${esc(f.description)}</textarea></div><div class="fld col"><label>Notes</label><textarea id="i_notes" rows="3">${esc(f.notes)}</textarea></div></div>
      <div class="grp">
        <div class="fld"><label>Category</label><select id="i_cat"><option value="">None</option>${cats().map(c => `<option value="${c.id}" ${f.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
        <div class="fld"><label>Priority</label><select id="i_pri">${Object.entries(PRI).map(([k, l]) => `<option value="${k}" ${f.priority === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="fld"><label>Due date</label><input type="date" id="i_due" value="${f.dueDate || ''}"></div>
        <div class="fld"><label>Reminder</label><input type="datetime-local" id="i_rem" value="${f.reminderAt || ''}"></div>
        <div class="fld"><span class="l">Completed</span><span style="flex:1"></span><input type="checkbox" class="toggle" id="i_done" ${f.isCompleted ? 'checked' : ''}></div>
      </div>
      <h2 class="sec">Subtasks</h2><div class="grp" style="padding:0 6px 0 4px"><div id="i_subs"></div><div class="sub-row" style="border-bottom:0"><span class="mini">${IC.plus}</span><input type="text" id="i_newsub" placeholder="Add subtask" autocomplete="off"></div></div>
      <p class="note">Created ${new Date(f.createdAt).toLocaleString(LOC)}${f.assignedDate ? ` · planned for ${fmtLong(f.assignedDate)} (no set time)` : ''}${f.fromActivity ? ` · came from ${fmtMed(f.fromActivity.date)} ${fmtT(f.fromActivity.start)}` : ''}. A due date never schedules the item by itself.</p>
      <div class="acts">
        <button class="btn" data-i="keep">${IC.inbox}Keep in Inbox${f.assignedDate ? ' (remove date)' : ''}</button>
        <button class="btn" data-i="assign">${IC.cal}Assign to a date…</button>
        <button class="btn ac" data-i="sched" style="justify-content:flex-start">${IC.today}Add to schedule…</button>
        <button class="btn" data-i="arch">${IC.arch}${f.isArchived ? 'Unarchive' : 'Archive'}</button>
        <button class="btn dan" data-i="del">${IC.trash}Delete</button>
      </div>`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="i_save">Save</button>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      const drawSubs = () => g('i_subs').innerHTML = f.subtasks.map((st, i) => `<div class="sub-row ${st.isCompleted ? 'done' : ''}" data-i2="${i}"><button class="cbw" data-s="tog" style="margin:0"><span class="cb ${st.isCompleted ? 'on' : ''}">${IC.check}</span></button><input type="text" value="${esc(st.title)}" data-s="txt"><button class="mini" data-s="del">${IC.x}</button></div>`).join('');
      const sync = () => $$('#i_subs [data-s=txt]', el).forEach((inp, i) => f.subtasks[i] && (f.subtasks[i].title = inp.value));
      drawSubs();
      g('i_subs').onclick = e => { const b = e.target.closest('[data-s]'); if (!b || b.dataset.s === 'txt') return; sync(); const i = +b.closest('[data-i2]').dataset.i2; if (b.dataset.s === 'tog') { f.subtasks[i].isCompleted = !f.subtasks[i].isCompleted; f.subtasks[i].completedAt = f.subtasks[i].isCompleted ? Date.now() : null; } else f.subtasks.splice(i, 1); drawSubs(); };
      g('i_newsub').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const v = e.target.value.trim(); if (!v) return; sync(); f.subtasks.push({ id: uid(), title: v, isCompleted: false, completedAt: null, order: f.subtasks.length }); e.target.value = ''; drawSubs(); } };
      g('i_rem').onchange = () => { if (g('i_rem').value) maybeAskNotif(); };
      const read = () => { sync(); Object.assign(f, { title: g('i_title').value.trim() || 'Untitled', description: g('i_desc').value, notes: g('i_notes').value, categoryId: g('i_cat').value || null, priority: g('i_pri').value, dueDate: g('i_due').value || null, reminderAt: g('i_rem').value || null }); const d = g('i_done').checked; if (d !== !!f.isCompleted) { f.isCompleted = d; f.completedAt = d ? Date.now() : null; } f.subtasks = f.subtasks.filter(x => x.title.trim()); };
      el.querySelector('[data-x]').onclick = () => sh.close();
      g('i_save').onclick = () => { read(); sh.close(); mutate('Saved', api => api.put('inbox', f)); };
      el.querySelectorAll('[data-i]').forEach(b => b.onclick = async () => {
        const k = b.dataset.i; read();
        if (k === 'keep') { f.assignedDate = null; sh.close(); mutate('Kept in Inbox', api => api.put('inbox', f)); }
        else if (k === 'assign') { const r = await dateDlg('Assign to date', f.assignedDate || todayKey()); if (!r) return; f.assignedDate = r.date; sh.close(); mutate('Planned for ' + relDay(r.date), api => api.put('inbox', f)); }
        else if (k === 'sched') { sh.close(); quietPut('inbox', f); openSchedule({ inboxId: f.id }); }
        else if (k === 'arch') { f.isArchived = !f.isArchived; sh.close(); mutate(f.isArchived ? 'Archived' : 'Unarchived', api => api.put('inbox', f)); }
        else if (k === 'del') { if (!await confirmDlg('Delete item?', `“${f.title}” will be removed.`, 'Delete', true)) return; sh.close(); mutate('Deleted', api => api.del('inbox', f.id)); }
      });
    }
  });
}
/* Schedule an inbox item or reschedule an activity to a date + time */
function openSchedule({ inboxId, activityId }) {
  const it = inboxId ? S.inbox.get(inboxId) : null; const a = activityId ? S.activities.get(activityId) : null;
  if (!it && !a) return;
  const date0 = a ? (a.date < todayKey() ? todayKey() : a.date) : (it.assignedDate || viewDate());
  let dur = a ? a.end - a.start : 30;
  const st0 = a ? a.start : nextSlot(date0);
  const s = openSheet({
    title: a ? 'Reschedule' : 'Add to schedule',
    body: `<p class="note" style="font-size:15px;color:var(--ink)"><b>${esc((a || it).title)}</b></p>
      <div class="grp"><div class="fld"><label>Date</label><input type="date" id="s_date" value="${date0}"></div><div class="fld"><label>Start</label><input type="time" id="s_start" step="300" value="${inT(st0)}"></div><div class="fld col"><label>Duration</label><div class="durs" id="s_durs">${[15, 30, 45, 60, 90, 120].map(m => `<button data-d="${m}" class="${m === dur ? 'on' : ''}">${m < 60 || m === 90 ? m + 'm' : m / 60 + 'h'}</button>`).join('')}</div></div></div>
      <div class="durs" id="s_free"></div><p class="note">Notes and subtasks come along.</p>`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="s_ok">${a ? 'Move' : 'Schedule'}</button>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      const drawFree = () => { const d = g('s_date').value; if (!isKey(d)) return; const st = parseT(g('s_start').value) ?? 540; const fr = freeSlots(d, dur, st, a ? [a.id] : []); g('s_free').innerHTML = fr.length ? '<span class="sub" style="align-self:center">Free:</span>' + fr.map(x => `<button data-f="${x}">${fmtT(x)}</button>`).join('') : ''; };
      g('s_durs').onclick = e => { const b = e.target.closest('[data-d]'); if (!b) return; dur = +b.dataset.d; $$('#s_durs button', el).forEach(x => x.classList.toggle('on', x === b)); drawFree(); };
      g('s_free').onclick = e => { const b = e.target.closest('[data-f]'); if (b) { g('s_start').value = inT(+b.dataset.f); drawFree(); } };
      g('s_date').onchange = drawFree; g('s_start').onchange = drawFree; drawFree();
      el.querySelector('[data-x]').onclick = () => sh.close();
      g('s_ok').onclick = () => {
        const d = g('s_date').value, st = parseT(g('s_start').value);
        if (!isKey(d) || st == null) { toast('Pick a date and time'); return; }
        const end = Math.min(st + dur, 1440); if (end <= st) { toast('Too late in the day for that duration'); return; }
        sh.close();
        if (a) { const n = clone(a); n.date = d; n.start = st; n.end = end; resolveAndCommit(n, 'Rescheduled to ' + relDay(d), { label: 'Rescheduled' }); }
        else {
          const n = newActivity({ date: d, start: st, end, title: it.title, description: it.description || '', notes: it.notes || '', categoryId: it.categoryId, priority: it.priority || 'medium', subtasks: clone(it.subtasks || []), fromInboxId: it.id });
          resolveAndCommit(n, 'Scheduled ' + relDay(d) + ' ' + fmtT(st), { label: 'Scheduled', extra: api => api.del('inbox', it.id) });
        }
      };
    }
  });
}

/* ================= unfinished actions ================= */
async function unfinishedActions(id) {
  const a = S.activities.get(id); if (!a) return;
  const t = todayKey();
  const c = await choiceDlg(a.title || 'Untitled', `Planned ${fmtLong(a.date)}, ${fmtT(a.start)}–${fmtT(a.end)}`, [
    { v: 'today', label: a.date < t ? 'Move to today (same time)' : 'Move to tomorrow', icon: IC.today },
    { v: 'tomorrow', label: 'Move to tomorrow', icon: IC.r },
    { v: 'date', label: 'Select another date…', icon: IC.cal },
    { v: 'slot', label: 'Reschedule to a time slot…', icon: IC.move },
    { v: 'inbox', label: 'Move to Inbox', icon: IC.inbox },
    { v: 'done', label: 'Mark completed', icon: IC.check },
    { v: 'open', label: 'Open details', icon: IC.more },
    { v: 'arch', label: 'Archive', icon: IC.arch },
    { v: 'del', label: 'Delete', cls: 'dan', icon: IC.trash },
  ].filter(o => !(o.v === 'tomorrow' && a.date >= t)));
  if (!c) return;
  const mv = d => { const n = clone(a); n.date = d; resolveAndCommit(n, 'Moved to ' + relDay(d), { label: 'Moved' }); };
  if (c === 'today') mv(a.date < t ? t : addDays(t, 1));
  else if (c === 'tomorrow') mv(addDays(t, 1));
  else if (c === 'date') { const r = await dateDlg('Move to date', addDays(t, 1)); if (r) mv(r.date); }
  else if (c === 'slot') openSchedule({ activityId: id });
  else if (c === 'inbox') mutate('Moved to Inbox', api => { api.put('inbox', inboxFromActivity(a)); api.del('activities', id); });
  else if (c === 'done') mutate('Completed', api => api.edit('activities', id, o => setDone(o, true)));
  else if (c === 'open') openEditor({ id });
  else if (c === 'arch') mutate('Archived', api => api.edit('activities', id, o => o.archived = true));
  else if (c === 'del') deleteActivity(id);
}

/* ================= copy / templates ================= */
async function openCopy(target, src) {
  let source = null, srcLabel = '';
  if (!src) {
    src = await choiceDlg('Copy a plan into ' + relDay(target), 'Choose where to copy from. The source is never changed.', [
      { v: 'yesterday', label: `Previous day (${fmtMed(addDays(target, -1))})`, icon: IC.copy },
      { v: 'lastweek', label: `Same weekday last week (${fmtMed(addDays(target, -7))})`, icon: IC.cal },
      { v: 'date', label: 'Any date…', icon: IC.today },
      { v: 'template', label: 'A saved template…', icon: IC.lib }]);
    if (!src) return;
  }
  let items = [];
  if (src === 'yesterday' || src === 'lastweek' || src === 'date') {
    let d = src === 'yesterday' ? addDays(target, -1) : src === 'lastweek' ? addDays(target, -7) : null;
    if (!d) { const r = await dateDlg('Copy from date', addDays(target, -1)); if (!r) return; d = r.date; }
    if (d === target) { toast('Pick a different day'); return; }
    ensureRecurring(d);
    items = actsOn(d).map(a => ({ ...tplFromActivity(a), subtasks: a.subtasks.map(s => s.title), seriesId: a.seriesId }));
    srcLabel = fmtLong(d); source = d;
  } else if (src === 'template') {
    const l = [...S.templates.values()];
    if (!l.length) { toast('No templates yet — save a day as a template first'); return; }
    const id = l.length === 1 ? l[0].id : await choiceDlg('Choose template', '', l.map(t => ({ v: t.id, label: `${t.name} · ${t.activities.length}` })));
    if (!id) return; const t = S.templates.get(id); items = clone(t.activities); srcLabel = 'template “' + t.name + '”';
  } else if (src.startsWith('tpl:')) { const t = S.templates.get(src.slice(4)); if (!t) return; items = clone(t.activities); srcLabel = 'template “' + t.name + '”'; }
  if (!items.length) { toast(`Nothing planned on ${srcLabel}`); return; }
  // skip recurring instances that will appear on the target anyway
  const sel = new Set(items.map((_, i) => i));
  let mode = 'full', onConflict = 'skip';
  const s = openSheet({
    title: 'Copy to ' + relDay(target), full: true,
    body: `<p class="note">From ${esc(srcLabel)}. Completion is reset; the source stays untouched.</p>
      <div class="seg" id="c_mode"><button data-m="full" class="on">With subtasks & notes</button><button data-m="slots">Activities & times only</button></div>
      <h2 class="sec">Activities <button class="lnk" id="c_all">Select none</button></h2>
      <div class="grp" id="c_list"></div>
      <div class="grp"><div class="fld"><label style="width:auto;flex:1">If a time is already taken</label><select id="c_conf" style="flex:none;width:auto"><option value="skip">Skip it</option><option value="both">Add anyway</option></select></div></div>
      <p class="note" id="c_info"></p>`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="c_ok">Copy</button>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      const tgt = actsOn(target);
      const clash = it => tgt.some(b => b.start < it.end && it.start < b.end);
      const draw = () => {
        g('c_list').innerHTML = items.map((it, i) => `<div class="fld" data-ci="${i}" style="cursor:pointer"><span class="cb ${sel.has(i) ? 'on' : ''}" style="width:24px;height:24px">${IC.check}</span><span class="dot" style="background:${esc(it.color || catOf(it.categoryId)?.color || '#7b8794')}"></span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(it.title)}</span><span class="sub ${clash(it) ? 'red' : ''}">${fmtT(it.start)}–${fmtT(it.end)}</span></div>`).join('');
        const n = [...sel].filter(i => !(onConflict === 'skip' && clash(items[i]))).length;
        const nc = [...sel].filter(i => clash(items[i])).length;
        g('c_ok').textContent = `Copy ${n}`; g('c_ok').disabled = !n;
        g('c_info').textContent = nc ? `${nc} selected overlap${nc > 1 ? '' : 's'} with what is already planned (shown in red).` : '';
        g('c_all').textContent = sel.size ? 'Select none' : 'Select all';
      };
      draw();
      g('c_list').onclick = e => { const r = e.target.closest('[data-ci]'); if (!r) return; const i = +r.dataset.ci; sel.has(i) ? sel.delete(i) : sel.add(i); draw(); };
      g('c_all').onclick = () => { if (sel.size) sel.clear(); else items.forEach((_, i) => sel.add(i)); draw(); };
      g('c_mode').onclick = e => { const b = e.target.closest('[data-m]'); if (!b) return; mode = b.dataset.m; $$('#c_mode button', el).forEach(x => x.classList.toggle('on', x === b)); };
      g('c_conf').onchange = () => { onConflict = g('c_conf').value; draw(); };
      el.querySelector('[data-x]').onclick = () => sh.close();
      g('c_ok').onclick = () => {
        const picks = [...sel].sort((a, b) => a - b).map(i => items[i]).filter(it => !(onConflict === 'skip' && clash(it)));
        sh.close();
        mutate(`Copied ${picks.length} activit${picks.length === 1 ? 'y' : 'ies'}`, api => {
          for (const it of picks) api.put('activities', newActivity({ date: target, title: it.title, start: it.start, end: it.end, categoryId: it.categoryId || null, color: it.color || null, priority: it.priority || 'medium', description: mode === 'full' ? it.description || '' : '', notes: mode === 'full' ? it.notes || '' : '', subtasks: mode === 'full' ? mkSubs(it.subtasks) : [], reminder: it.reminder ?? null, copiedFrom: source || 'template' }));
        });
      };
    }
  });
}
async function saveAsTemplate(date) {
  const l = actsOn(date); if (!l.length) { toast('Nothing to save on this day'); return; }
  const s = openSheet({
    title: 'Save day as template',
    body: `<div class="grp"><div class="fld"><label>Name</label><input id="t_name" placeholder="e.g. Standard weekday" value="${WD[dow(date)] === 'Sat' || WD[dow(date)] === 'Sun' ? 'Weekend routine' : 'Standard weekday'}"></div><div class="fld"><label>Description</label><input id="t_desc" placeholder="Optional"></div></div><p class="note">${l.length} activities with their times, categories, colours, subtasks and notes.</p>`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="t_ok">Save template</button>`,
    onMount(el, sh) {
      el.querySelector('[data-x]').onclick = () => sh.close();
      el.querySelector('#t_ok').onclick = () => { const name = el.querySelector('#t_name').value.trim() || 'Template'; sh.close(); mutate('Template saved', api => api.put('templates', { id: uid(), name, description: el.querySelector('#t_desc').value.trim(), activities: l.map(tplFromActivity) })); };
    }
  });
}
function simpleActForm(a) {
  return `<div class="grp"><div class="fld col"><input class="ttl" id="x_title" value="${esc(a.title || '')}" placeholder="Activity name"></div></div>
  <div class="grp"><div class="fld"><label>Start</label><input type="time" id="x_start" step="300" value="${inT(a.start ?? 540)}"></div><div class="fld"><label>End</label><input type="time" id="x_end" step="300" value="${inT(a.end ?? 570)}"></div>
  <div class="fld"><label>Category</label><select id="x_cat"><option value="">None</option>${cats().map(c => `<option value="${c.id}" ${a.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
  <div class="fld"><label>Colour</label><input type="color" id="x_color" value="${esc(a.color || catOf(a.categoryId)?.color || '#4f6bed')}" style="flex:none;width:44px;padding:0"><label style="width:auto;font-size:13px"><input type="checkbox" id="x_usecat" ${a.color ? '' : 'checked'} style="width:auto;flex:none"> use category colour</label></div>
  <div class="fld"><label>Priority</label><select id="x_pri">${Object.entries(PRI).map(([k, l]) => `<option value="${k}" ${(a.priority || 'medium') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
  <div class="grp"><div class="fld col"><label>Subtasks (one per line)</label><textarea id="x_subs" rows="3">${esc((a.subtasks || []).join('\n'))}</textarea></div><div class="fld col"><label>Description</label><textarea id="x_desc" rows="2">${esc(a.description || '')}</textarea></div><div class="fld col"><label>Notes</label><textarea id="x_notes" rows="2">${esc(a.notes || '')}</textarea></div></div>`;
}
function readSimpleAct(el) {
  const g = i => el.querySelector('#' + i);
  const start = parseT(g('x_start').value), end = parseEnd(g('x_end').value, start);
  if (start == null || end == null || end <= start) { toast('End time must be after start time'); return null; }
  const title = g('x_title').value.trim(); if (!title) { toast('Give it a name'); return null; }
  return { title, start, end, categoryId: g('x_cat').value || null, color: g('x_usecat').checked ? null : g('x_color').value, priority: g('x_pri').value, subtasks: g('x_subs').value.split('\n').map(s => s.trim()).filter(Boolean), description: g('x_desc').value, notes: g('x_notes').value, reminder: null };
}
function openTemplate(id) {
  const t = id ? clone(S.templates.get(id)) : { id: uid(), name: 'New template', description: '', activities: [] };
  if (!t) return;
  const s = openSheet({
    title: id ? 'Template' : 'New template', full: true,
    body: `<div class="grp"><div class="fld"><label>Name</label><input id="tp_name" value="${esc(t.name)}"></div><div class="fld"><label>Description</label><input id="tp_desc" value="${esc(t.description || '')}" placeholder="Optional"></div></div>
      <h2 class="sec">Activities<button class="lnk" id="tp_add">+ Add</button></h2><div class="grp" id="tp_list"></div>
      ${id ? `<div class="acts"><button class="btn" data-t="apply">${IC.copy}Apply to a date…</button><button class="btn" data-t="dup">${IC.dup}Duplicate</button><button class="btn dan" data-t="del">${IC.trash}Delete template</button></div>` : ''}`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="tp_ok">Save</button>`,
    refresh() { },
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      const draw = () => { t.activities.sort((a, b) => a.start - b.start); g('tp_list').innerHTML = t.activities.length ? t.activities.map((a, i) => `<div class="fld" data-ti="${i}" style="cursor:pointer"><span class="dot" style="background:${esc(a.color || catOf(a.categoryId)?.color || '#7b8794')}"></span><span style="flex:1">${esc(a.title)}</span><span class="sub">${fmtT(a.start)}–${fmtT(a.end)}</span></div>`).join('') : '<div class="empty">No activities yet</div>'; };
      draw();
      const editAct = i => {
        const a = i == null ? { title: '', start: 540, end: 570 } : t.activities[i];
        const s2 = openSheet({ title: i == null ? 'Add activity' : 'Edit activity', full: true, body: simpleActForm(a) + (i == null ? '' : `<div class="acts"><button class="btn dan" id="x_del">${IC.trash}Remove from template</button></div>`), foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="x_ok">Done</button>`, onMount(e2, sh2) {
          e2.querySelector('[data-x]').onclick = () => sh2.close();
          e2.querySelector('#x_ok').onclick = () => { const v = readSimpleAct(e2); if (!v) return; if (i == null) t.activities.push(v); else t.activities[i] = v; sh2.close(); draw(); };
          const d = e2.querySelector('#x_del'); if (d) d.onclick = () => { t.activities.splice(i, 1); sh2.close(); draw(); };
        } });
      };
      g('tp_add').onclick = () => editAct(null);
      g('tp_list').onclick = e => { const r = e.target.closest('[data-ti]'); if (r) editAct(+r.dataset.ti); };
      el.querySelector('[data-x]').onclick = () => sh.close();
      const read = () => { t.name = g('tp_name').value.trim() || 'Template'; t.description = g('tp_desc').value.trim(); };
      g('tp_ok').onclick = () => { read(); sh.close(); mutate('Template saved', api => api.put('templates', t)); };
      el.querySelectorAll('[data-t]').forEach(b => b.onclick = async () => {
        const k = b.dataset.t;
        if (k === 'apply') { sh.close(); const r = await dateDlg('Apply template to', viewDate()); if (r) openCopy(r.date, 'tpl:' + t.id); }
        else if (k === 'dup') { sh.close(); mutate('Template duplicated', api => api.put('templates', { ...clone(S.templates.get(t.id)), id: uid(), name: t.name + ' copy', createdAt: 0 })); }
        else if (k === 'del') { if (!await confirmDlg('Delete template?', `“${t.name}” will be removed. Days planned from it are not affected.`, 'Delete', true)) return; sh.close(); mutate('Template deleted', api => api.del('templates', t.id)); }
      });
    }
  });
}
function openLibEntry(id) {
  const e = id ? clone(S.library.get(id)) : { id: uid(), name: '', categoryId: null, color: null, duration: 30, subtasks: [], notes: '', description: '' };
  if (!e) return;
  const s = openSheet({
    title: id ? 'Saved activity' : 'New saved activity', full: true,
    body: `<div class="grp"><div class="fld col"><input class="ttl" id="l_name" value="${esc(e.name)}" placeholder="Name"></div></div>
      <div class="grp"><div class="fld"><label>Category</label><select id="l_cat"><option value="">None</option>${cats().map(c => `<option value="${c.id}" ${e.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      <div class="fld"><label>Colour</label><input type="color" id="l_color" value="${esc(e.color || catOf(e.categoryId)?.color || '#4f6bed')}" style="flex:none;width:44px;padding:0"><label style="width:auto;font-size:13px"><input type="checkbox" id="l_usecat" ${e.color ? '' : 'checked'} style="width:auto;flex:none"> use category colour</label></div>
      <div class="fld"><label>Duration</label><input type="number" id="l_dur" min="5" max="1440" value="${e.duration || 30}" inputmode="numeric"><span class="sub">min</span></div></div>
      <div class="grp"><div class="fld col"><label>Default subtasks (one per line)</label><textarea id="l_subs" rows="3">${esc((e.subtasks || []).join('\n'))}</textarea></div><div class="fld col"><label>Notes template</label><textarea id="l_notes" rows="2">${esc(e.notes || '')}</textarea></div><div class="fld col"><label>Description</label><textarea id="l_desc" rows="2">${esc(e.description || '')}</textarea></div></div>
      ${id ? `<div class="acts"><button class="btn ac" data-l="use" style="justify-content:flex-start">${IC.plus}Add to schedule</button><button class="btn dan" data-l="del">${IC.trash}Delete</button></div>` : ''}`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="l_ok">Save</button>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      el.querySelector('[data-x]').onclick = () => sh.close();
      const read = () => { e.name = g('l_name').value.trim(); e.categoryId = g('l_cat').value || null; e.color = g('l_usecat').checked ? null : g('l_color').value; e.duration = clamp(+g('l_dur').value || 30, 5, 1440); e.subtasks = g('l_subs').value.split('\n').map(x => x.trim()).filter(Boolean); e.notes = g('l_notes').value; e.description = g('l_desc').value; return !!e.name; };
      g('l_ok').onclick = () => { if (!read()) { toast('Give it a name'); return; } sh.close(); mutate('Saved to Library', api => api.put('library', e)); };
      el.querySelectorAll('[data-l]').forEach(b => b.onclick = async () => {
        if (b.dataset.l === 'use') { if (read()) quietPut('library', e); sh.close(); openEditor({ date: viewDate(), lib: e.id }); }
        else { if (!await confirmDlg('Delete saved activity?', `“${e.name}” will be removed from the Library. Scheduled activities are not affected.`, 'Delete', true)) return; sh.close(); mutate('Deleted', api => api.del('library', e.id)); }
      });
    }
  });
}
function openRoutine(id) {
  const r = id ? clone(S.recurring.get(id)) : { id: uid(), activityTemplate: { title: '', start: 480, end: 510, subtasks: [] }, frequency: 'daily', weekdays: [1, 2, 3, 4, 5], interval: 1, startDate: todayKey(), endDate: null, exceptions: [] };
  if (!r) return;
  const s = openSheet({
    title: id ? 'Routine' : 'New routine', full: true,
    body: simpleActForm(r.activityTemplate) + `<div class="grp"><div class="fld"><label>Repeat</label><select id="r_freq">${[['daily', 'Every day'], ['weekdays', 'Selected weekdays'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['custom', 'Every N days']].map(([k, l]) => `<option value="${k}" ${r.frequency === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="fld col" id="r_wdw"><label>On</label><div class="wd" id="r_wd">${[1, 2, 3, 4, 5, 6, 0].map(d => `<button data-wd="${d}" class="${(r.weekdays || []).includes(d) ? 'on' : ''}">${WD[d].slice(0, 2)}</button>`).join('')}</div></div>
      <div class="fld" id="r_ivw"><label>Interval</label><input type="number" id="r_iv" min="1" max="365" value="${r.interval || 1}"></div>
      <div class="fld"><label>Starts</label><input type="date" id="r_start" value="${r.startDate}"></div>
      <div class="fld"><label>Ends</label><input type="date" id="r_end" value="${r.endDate || ''}"></div></div>
      <p class="note">Changes apply to upcoming occurrences that are not completed. Past and completed ones keep their history.</p>
      ${id ? `<div class="acts"><button class="btn dan" id="r_del">${IC.trash}Delete routine</button></div>` : ''}`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="r_ok">Save</button>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      const vis = () => { g('r_wdw').hidden = g('r_freq').value !== 'weekdays'; g('r_ivw').hidden = g('r_freq').value === 'weekdays'; };
      g('r_freq').onchange = vis; vis();
      g('r_wd').onclick = e => { const b = e.target.closest('[data-wd]'); if (!b) return; const d = +b.dataset.wd; r.weekdays = r.weekdays.includes(d) ? r.weekdays.filter(x => x !== d) : [...r.weekdays, d]; b.classList.toggle('on'); };
      el.querySelector('[data-x]').onclick = () => sh.close();
      g('r_ok').onclick = () => {
        const v = readSimpleAct(el); if (!v) return;
        const sd = g('r_start').value; if (!isKey(sd)) { toast('Pick a start date'); return; }
        r.activityTemplate = v; r.frequency = g('r_freq').value; r.interval = Math.max(1, +g('r_iv').value || 1); r.startDate = sd; r.endDate = g('r_end').value || null;
        if (r.frequency === 'weekdays' && !r.weekdays.length) { toast('Pick at least one weekday'); return; }
        sh.close();
        const t = todayKey();
        mutate(id ? 'Routine updated' : 'Routine created', api => {
          api.put('recurring', r);
          for (const a of [...S.activities.values()]) if (a.seriesId === r.id && (a.seriesDate || a.date) >= t && !a.isCompleted) api.del('activities', a.id);
        });
      };
      const d = g('r_del'); if (d) d.onclick = async () => {
        if (!await confirmDlg('Delete routine?', 'Upcoming, unfinished occurrences are removed. Past and completed ones stay in your history.', 'Delete', true)) return;
        sh.close(); const t = todayKey();
        mutate('Routine deleted', api => { for (const a of [...S.activities.values()]) if (a.seriesId === r.id && (a.seriesDate || a.date) >= t && !a.isCompleted) api.del('activities', a.id); api.del('recurring', r.id); });
      };
    }
  });
}

/* ================= review ================= */
function openReview(date) {
  const l = actsOn(date); const p = progressFor(date);
  const done = l.filter(a => a.isCompleted), open = l.filter(a => !a.isCompleted);
  const moved = [...S.activities.values()].filter(a => (a.history || []).some(h => h.t === 'moved' && (h.from.date === date || h.to.date === date)));
  const li = (a, extra = '') => `<div class="fld"><span class="dot" style="background:${esc(colorOf(a))}"></span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.title || 'Untitled')}</span><span class="sub">${extra || fmtT(a.start)}</span></div>`;
  const notes = S.days.get(date)?.dailyNotes;
  openSheet({
    title: 'Review · ' + relDay(date), full: true,
    body: `<div class="stat4"><div><b>${p.total}</b><small>planned</small></div><div><b>${p.done}</b><small>done</small></div><div><b>${p.left}</b><small>open</small></div><div><b>${moved.length}</b><small>moved</small></div></div>
      <div class="bar"><i style="width:${p.pct}%"></i></div>
      <p class="note">${p.total ? (p.done === p.total ? 'Everything on the plan got done.' : `${p.pct}% of the plan is done. Plans change — moved and open items are just information for tomorrow.`) : 'No activities were planned. Empty time slots are not counted.'}</p>
      ${done.length ? `<h2 class="sec">Completed</h2><div class="grp">${done.map(a => li(a, a.completedAt ? new Date(a.completedAt).toLocaleTimeString(LOC, { hour: '2-digit', minute: '2-digit' }) : '')).join('')}</div>` : ''}
      ${open.length ? `<h2 class="sec">Still open</h2><div class="grp">${open.map(a => li(a)).join('')}</div>` : ''}
      ${moved.length ? `<h2 class="sec">Moved</h2><div class="grp">${moved.map(a => { const h = a.history.filter(h => h.t === 'moved').pop(); return li(a, `${h.from.date === h.to.date ? '' : relDay(h.from.date) + ' '}${fmtT(h.from.start)} → ${h.from.date === h.to.date ? '' : relDay(h.to.date) + ' '}${fmtT(h.to.start)}`); }).join('')}</div>` : ''}
      ${notes ? `<h2 class="sec">Daily notes</h2><div class="grp" style="padding:12px 14px;white-space:pre-wrap">${esc(notes)}</div>` : ''}
      <div class="acts"><button class="btn" data-rv="${addDays(date, -1)}">${IC.l}Previous day</button>${date < todayKey() ? `<button class="btn" data-rv="${addDays(date, 1)}">${IC.r}Next day</button>` : ''}</div>`,
    onMount(el, sh) { el.querySelectorAll('[data-rv]').forEach(b => b.onclick = () => { sh.close(); ensureRecurring(b.dataset.rv); openReview(b.dataset.rv); }); }
  });
}

/* ================= quick subtask checklist ================= */
function toggleSubOn(o, i) {
  const x = o.subtasks[i]; x.isCompleted = !x.isCompleted; x.completedAt = x.isCompleted ? Date.now() : null;
  if (settings.autoCompleteParent && o.subtasks.length && o.subtasks.every(y => y.isCompleted)) setDone(o, true);
}
function openSubs(id) {
  let draw = () => { };
  openSheet({
    title: 'Subtasks', body: '<div id="qs"></div>',
    foot: '<button class="btn" data-open>Open details</button><button class="btn pri" data-done>Done</button>',
    refresh: () => draw(),
    onMount(el, sh) {
      const box = el.querySelector('#qs');
      draw = () => {
        const a = S.activities.get(id); if (!a) { sh.close(); return; }
        const sl = a.subtasks || [];
        box.innerHTML = `<p class="note" style="font-size:15px;color:var(--ink)"><b>${esc(a.title || 'Untitled')}</b> · ${fmtT(a.start)}–${fmtT(a.end)} · ${sl.filter(x => x.isCompleted).length}/${sl.length} done</p>
          <div class="grp" style="padding:0 6px 0 4px">${sl.map((x, i) => `<button class="sub-row ${x.isCompleted ? 'done' : ''}" data-t="${i}" style="width:100%;text-align:left"><span class="cbw" style="margin:0"><span class="cb ${x.isCompleted ? 'on' : ''}">${IC.check}</span></span><span class="tx" style="flex:1;padding:12px 0">${esc(x.title)}</span></button>`).join('')}
          <div class="sub-row" style="border-bottom:0"><span class="mini">${IC.plus}</span><input type="text" id="qs_new" placeholder="Add subtask" autocomplete="off" enterkeyhint="enter"></div></div>`;
      };
      draw();
      box.addEventListener('click', e => {
        const b = e.target.closest('[data-t]'); if (!b) return;
        const i = +b.dataset.t; const was = S.activities.get(id)?.subtasks?.[i]?.isCompleted;
        mutate(was ? 'Subtask reopened' : 'Subtask done ✓', api => api.edit('activities', id, o => toggleSubOn(o, i)));
        draw();
      });
      box.addEventListener('keydown', e => {
        if (e.target.id !== 'qs_new' || e.key !== 'Enter') return;
        e.preventDefault(); const v = e.target.value.trim(); if (!v) return;
        mutate('Subtask added', api => api.edit('activities', id, o => (o.subtasks ||= []).push({ id: uid(), title: v, isCompleted: false, completedAt: null, order: o.subtasks.length })));
        draw(); box.querySelector('#qs_new')?.focus();
      });
      el.querySelector('[data-done]').onclick = () => sh.close();
      el.querySelector('[data-open]').onclick = () => { sh.close(); openEditor({ id }); };
    }
  });
}

/* ================= search ================= */
function openSearch() {
  const s = openSheet({
    title: 'Search', full: true,
    body: `<div class="srch">${IC.search}<input id="q" type="search" placeholder="Activities, subtasks, notes, inbox, templates" autocomplete="off"></div><div id="qr" style="margin-top:12px"></div>`,
    onMount(el, sh) {
      const q = el.querySelector('#q'); setTimeout(() => q.focus(), 60);
      const hl = (t, w) => { const i = t.toLowerCase().indexOf(w); if (i < 0) return esc(t.slice(0, 90)); const st = Math.max(0, i - 30); return (st ? '…' : '') + esc(t.slice(st, i)) + '<mark>' + esc(t.slice(i, i + w.length)) + '</mark>' + esc(t.slice(i + w.length, i + w.length + 50)); };
      const run = () => {
        const w = q.value.trim().toLowerCase(); const out = el.querySelector('#qr');
        if (w.length < 2) { out.innerHTML = '<p class="note">Type at least two letters.</p>'; return; }
        const acts = [], inb = [], tpls = [], libs = [], notes = [];
        for (const a of S.activities.values()) {
          const f = [['title', a.title], ['subtask', (a.subtasks || []).map(x => x.title).join(' · ')], ['notes', a.notes], ['description', a.description]].find(([, v]) => (v || '').toLowerCase().includes(w));
          if (f) acts.push({ a, f });
        }
        acts.sort((x, y) => y.a.date.localeCompare(x.a.date) || x.a.start - y.a.start);
        for (const i of S.inbox.values()) { const t = [i.title, i.description, i.notes, (i.subtasks || []).map(x => x.title).join(' · ')].find(v => (v || '').toLowerCase().includes(w)); if (t) inb.push({ i, t }); }
        for (const t of S.templates.values()) { const hit = t.name.toLowerCase().includes(w) || t.activities.some(a => [a.title, a.notes, a.description, ...(a.subtasks || [])].join(' ').toLowerCase().includes(w)); if (hit) tpls.push(t); }
        for (const e of S.library.values()) if ([e.name, e.notes, ...(e.subtasks || [])].join(' ').toLowerCase().includes(w)) libs.push(e);
        for (const d of S.days.values()) if ((d.dailyNotes || '').toLowerCase().includes(w)) notes.push(d);
        let h = '';
        if (acts.length) h += `<h2 class="sec">Activities · ${acts.length}</h2><div class="card">${acts.slice(0, 80).map(({ a, f }) => `<button class="res" data-ra="${a.id}"><b>${hl(a.title || 'Untitled', w)}</b><small>${fmtMed(a.date)} · ${fmtT(a.start)}–${fmtT(a.end)}${a.isCompleted ? ' · done' : ''}${a.archived ? ' · archived' : ''}</small>${f[0] !== 'title' ? `<small>${f[0]}: ${hl(f[1], w)}</small>` : ''}</button>`).join('')}</div>`;
        if (inb.length) h += `<h2 class="sec">Inbox · ${inb.length}</h2><div class="card">${inb.map(({ i, t }) => `<button class="res" data-ri="${i.id}"><b>${hl(i.title, w)}</b><small>Inbox${i.isArchived ? ' · archived' : i.isCompleted ? ' · completed' : ''}${i.assignedDate ? ' · planned ' + relDay(i.assignedDate) : ''}${t !== i.title ? ' · ' + hl(t, w) : ''}</small></button>`).join('')}</div>`;
        if (notes.length) h += `<h2 class="sec">Daily notes · ${notes.length}</h2><div class="card">${notes.map(d => `<button class="res" data-rd="${d.date}"><b>${fmtLong(d.date)}</b><small>${hl(d.dailyNotes, w)}</small></button>`).join('')}</div>`;
        if (tpls.length) h += `<h2 class="sec">Templates · ${tpls.length}</h2><div class="card">${tpls.map(t => `<button class="res" data-rt="${t.id}"><b>${hl(t.name, w)}</b><small>Template · ${t.activities.length} activities</small></button>`).join('')}</div>`;
        if (libs.length) h += `<h2 class="sec">Library · ${libs.length}</h2><div class="card">${libs.map(e => `<button class="res" data-rl="${e.id}"><b>${hl(e.name, w)}</b><small>Saved activity</small></button>`).join('')}</div>`;
        out.innerHTML = h || '<div class="empty"><b>No results</b>Try another word.</div>';
      };
      q.oninput = run; run();
      el.querySelector('#qr').onclick = e => {
        const b = e.target.closest('.res'); if (!b) return; sh.close();
        if (b.dataset.ra) { const a = S.activities.get(b.dataset.ra); goDay(a.date); setTimeout(() => { scrollToAct(a.id); openEditor({ id: a.id }); }, 50); }
        else if (b.dataset.ri) { const i = S.inbox.get(b.dataset.ri); state.view = 'inbox'; state.inbox.status = i.isArchived ? 'archived' : i.isCompleted ? 'done' : i.assignedDate ? 'planned' : 'active'; render(); openInbox(i.id); }
        else if (b.dataset.rd) { goDay(b.dataset.rd); setTimeout(() => $('#dnotes')?.scrollIntoView({ block: 'center' }), 60); }
        else if (b.dataset.rt) { state.view = 'library'; state.libTab = 'templates'; render(); openTemplate(b.dataset.rt); }
        else if (b.dataset.rl) { state.view = 'library'; state.libTab = 'activities'; render(); openLibEntry(b.dataset.rl); }
      };
    }
  });
}
function goDay(d) { if (d === todayKey()) state.view = 'today'; else { state.view = 'calendar'; state.calMode = 'day'; state.calDate = d; } render(); }
function scrollToAct(id) { const el = $(`.act[data-id="${id}"]`); if (el) el.scrollIntoView({ block: 'center' }); }

/* ================= quick capture ================= */
function openQuick() {
  const date = viewDate();
  let mode = 'inbox', dur = 30;
  const s = openSheet({
    title: 'Quick add',
    body: `<div class="seg" id="q_mode"><button data-m="inbox" class="on">To Inbox</button><button data-m="sched">To schedule</button></div>
      <div class="grp"><div class="fld col"><input class="ttl" id="q_t" placeholder="What do you want to remember?" autocomplete="off" enterkeyhint="done"><div class="sug" id="q_sug" hidden></div></div>
      <div id="q_sched" hidden><div class="fld"><label>Date</label><input type="date" id="q_d" value="${date}"></div><div class="fld"><label>Start</label><input type="time" id="q_s" step="300" value="${inT(nextSlot(date))}"></div><div class="fld col"><label>Duration</label><div class="durs" id="q_durs">${[15, 30, 45, 60, 90].map(m => `<button data-d="${m}" class="${m === 30 ? 'on' : ''}">${m}m</button>`).join('')}</div></div></div></div>
      <p class="note" id="q_note">Saved without a date or time. You can plan it later.</p>`,
    foot: `<button class="btn" data-more>More details</button><button class="btn pri" id="q_ok">Add</button>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i); const t = g('q_t');
      setTimeout(() => t.focus(), 60);
      const drawSug = () => { const l = mode === 'sched' ? suggestions(t.value, t.value).slice(0, 6) : []; g('q_sug').hidden = !l.length; g('q_sug').innerHTML = l.map(x => `<button data-k="${x.k}" data-id="${x.id}">${x.k === 'lib' ? '★ ' : ''}${esc(x.name)}</button>`).join(''); };
      let libPick = null;
      g('q_sug').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.k === 'lib') { const l = S.library.get(b.dataset.id); libPick = l.id; t.value = l.name; dur = l.duration || 30; $$('#q_durs button', el).forEach(x => x.classList.toggle('on', +x.dataset.d === dur)); } else { t.value = b.textContent; libPick = null; } };
      t.oninput = () => { libPick = null; drawSug(); };
      g('q_mode').onclick = e => { const b = e.target.closest('[data-m]'); if (!b) return; mode = b.dataset.m; $$('#q_mode button', el).forEach(x => x.classList.toggle('on', x === b)); g('q_sched').hidden = mode !== 'sched'; g('q_note').textContent = mode === 'sched' ? 'Adds a time block. Conflicts are checked before saving.' : 'Saved without a date or time. You can plan it later.'; drawSug(); t.focus(); };
      g('q_durs').onclick = e => { const b = e.target.closest('[data-d]'); if (!b) return; dur = +b.dataset.d; $$('#q_durs button', el).forEach(x => x.classList.toggle('on', x === b)); };
      const add = () => {
        const v = t.value.trim(); if (!v) { t.focus(); return; }
        if (mode === 'inbox') { sh.close(); mutate('Added to Inbox', api => api.put('inbox', newInbox(v))); }
        else {
          const d = g('q_d').value, st = parseT(g('q_s').value); if (!isKey(d) || st == null) { toast('Pick a date and time'); return; }
          const n = newActivity({ date: d, start: st, end: Math.min(st + dur, 1440), title: v }); if (libPick) { applyLib(n, S.library.get(libPick)); n.end = Math.min(st + dur, 1440); }
          if (n.end <= n.start) { toast('Too late in the day'); return; }
          sh.close(); resolveAndCommit(n, 'Added to ' + relDay(d), { label: 'Added' });
        }
      };
      g('q_ok').onclick = add;
      t.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
      el.querySelector('[data-more]').onclick = () => {
        const v = t.value.trim();
        if (mode === 'inbox') { const it = newInbox(v || 'New item'); sh.close(); mutate('', api => api.put('inbox', it), { toast: false }); openInbox(it.id); }
        else { const d = g('q_d').value || date, st = parseT(g('q_s').value) ?? nextSlot(d); sh.close(); const n = newActivity({ date: d, start: st, end: Math.min(st + dur, 1440), title: v }); if (libPick) applyLib(n, S.library.get(libPick)); openEditor({ draft: n }); }
      };
    }
  });
}
const newInbox = title => ({ id: uid(), title, description: '', notes: '', categoryId: null, priority: 'medium', dueDate: null, reminderAt: null, assignedDate: null, subtasks: [], isCompleted: false, isArchived: false, createdAt: Date.now(), updatedAt: Date.now() });

/* ================= day menu & bulk ================= */
async function dayMenu(date) {
  const c = await choiceDlg(fmtLong(date), '', [
    { v: 'yesterday', label: 'Copy the previous day’s plan', icon: IC.copy },
    { v: 'lastweek', label: 'Copy the same weekday last week', icon: IC.cal },
    { v: 'date', label: 'Copy from another date…', icon: IC.today },
    { v: 'template', label: 'Apply a template…', icon: IC.lib },
    { v: 'save', label: 'Save day as template', icon: IC.dup },
    { v: 'review', label: 'Daily review', icon: IC.check },
    { v: 'archived', label: `Archived activities (${actsOn(date, true).filter(a => a.archived).length})`, icon: IC.arch },
  ]);
  if (!c) return;
  if (['yesterday', 'lastweek', 'date', 'template'].includes(c)) openCopy(date, c);
  else if (c === 'save') saveAsTemplate(date);
  else if (c === 'review') openReview(date);
  else if (c === 'archived') {
    const l = actsOn(date, true).filter(a => a.archived);
    if (!l.length) { toast('No archived activities on this day'); return; }
    const id = await choiceDlg('Archived', 'Tap one to restore it.', l.map(a => ({ v: a.id, label: `${fmtT(a.start)} ${a.title}` })));
    if (id) mutate('Restored', api => api.edit('activities', id, o => o.archived = false));
  }
}
async function bulk(kind) {
  const ids = [...state.sel]; if (!ids.length) { toast('Select activities first'); return; }
  const date = state.selDate;
  if (kind === 'done') { mutate(`Completed ${ids.length}`, api => ids.forEach(id => api.edit('activities', id, o => setDone(o, true)))); endSel(); }
  else if (kind === 'del') { if (!await confirmDlg(`Delete ${ids.length} activities?`, 'You can undo right after.', 'Delete', true)) return; mutate(`Deleted ${ids.length}`, api => ids.forEach(id => api.del('activities', id))); endSel(); }
  else {
    const r = await dateDlg(kind === 'copy' ? 'Copy selected to' : 'Move selected to', addDays(date, 1)); if (!r) return;
    const t = r.date; const clashes = ids.filter(id => { const a = S.activities.get(id); return conflictsFor(t, a.start, a.end, ids).length; }).length;
    if (clashes) { const ok = await confirmDlg('Some times are taken', `${clashes} of ${ids.length} would overlap with activities already on ${relDay(t)}. Nothing gets replaced — they will sit side by side.`, kind === 'copy' ? 'Copy anyway' : 'Move anyway'); if (!ok) return; }
    if (kind === 'copy') mutate(`Copied ${ids.length} to ${relDay(t)}`, api => ids.forEach(id => { const a = S.activities.get(id); api.put('activities', newActivity({ ...clone(a), id: uid(), date: t, isCompleted: false, completedAt: null, subtasks: mkSubs(a.subtasks), seriesId: null, seriesDate: null, history: [{ t: 'created', at: Date.now() }], createdAt: 0, originalDate: null, originalStart: null })); }));
    else mutate(`Moved ${ids.length} to ${relDay(t)}`, api => ids.forEach(id => api.edit('activities', id, o => pushMove(o, t, o.start, o.end))));
    endSel();
  }
}
function endSel() { state.selecting = false; state.sel.clear(); render(); }

/* ================= settings, import/export ================= */
function exportData() {
  const o = { app: 'daily-planner', version: 1, exportedAt: new Date().toISOString(), settings };
  STORES.forEach(s => o[s] = [...S[s].values()]);
  return o;
}
function validateImport(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('Not a planner backup (expected a JSON object).');
  if (d.app && d.app !== 'daily-planner') throw new Error('This file is from a different app.');
  const has = STORES.some(s => Array.isArray(d[s]));
  if (!has) throw new Error('No planner data found in this file.');
  const out = {}; let skipped = 0;
  const str = v => typeof v === 'string' ? v : '';
  const num = (v, lo, hi) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
  const subs = l => Array.isArray(l) ? l.filter(x => x && typeof x.title === 'string').map((x, i) => ({ id: str(x.id) || uid(), title: x.title, isCompleted: !!x.isCompleted, completedAt: x.completedAt || null, order: i })) : [];
  out.activities = (d.activities || []).filter(a => { const ok = a && str(a.id) && isKey(a.date) && num(a.start, 0, 1439) && num(a.end, 1, 1440) && a.end > a.start; if (!ok) skipped++; return ok; }).map(a => ({ ...a, title: str(a.title), description: str(a.description), notes: str(a.notes), subtasks: subs(a.subtasks), priority: PRI[a.priority] ? a.priority : 'medium', history: Array.isArray(a.history) ? a.history : [] }));
  out.inbox = (d.inbox || []).filter(i => { const ok = i && str(i.id) && typeof i.title === 'string'; if (!ok) skipped++; return ok; }).map(i => ({ ...i, subtasks: subs(i.subtasks), dueDate: isKey(i.dueDate) ? i.dueDate : null, assignedDate: isKey(i.assignedDate) ? i.assignedDate : null, priority: PRI[i.priority] ? i.priority : 'medium', createdAt: num(i.createdAt, 0, 1e14) ? i.createdAt : Date.now() }));
  out.days = (d.days || []).filter(x => { const ok = x && isKey(x.date); if (!ok) skipped++; return ok; }).map(x => ({ ...x, dailyNotes: str(x.dailyNotes) }));
  out.categories = (d.categories || []).filter(c => { const ok = c && str(c.id) && typeof c.name === 'string'; if (!ok) skipped++; return ok; }).map(c => ({ ...c, color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#7b8794' }));
  const tact = a => a && typeof a.title === 'string' && num(a.start, 0, 1439) && num(a.end, 1, 1440) && a.end > a.start;
  out.templates = (d.templates || []).filter(t => { const ok = t && str(t.id) && typeof t.name === 'string' && Array.isArray(t.activities); if (!ok) skipped++; return ok; }).map(t => ({ ...t, activities: t.activities.filter(tact).map(a => ({ ...a, subtasks: (a.subtasks || []).map(x => typeof x === 'string' ? x : x?.title).filter(Boolean) })) }));
  out.library = (d.library || []).filter(e => { const ok = e && str(e.id) && typeof e.name === 'string'; if (!ok) skipped++; return ok; }).map(e => ({ ...e, subtasks: (e.subtasks || []).filter(x => typeof x === 'string'), duration: num(e.duration, 5, 1440) ? e.duration : 30 }));
  out.recurring = (d.recurring || []).filter(r => { const ok = r && str(r.id) && tact(r.activityTemplate) && isKey(r.startDate) && ['daily', 'weekdays', 'weekly', 'monthly', 'custom'].includes(r.frequency); if (!ok) skipped++; return ok; }).map(r => ({ ...r, weekdays: (r.weekdays || []).filter(x => num(x, 0, 6)), exceptions: (r.exceptions || []).filter(isKey), endDate: isKey(r.endDate) ? r.endDate : null }));
  const st = d.settings && typeof d.settings === 'object' ? d.settings : null;
  return { data: out, skipped, settings: st };
}
function importData(raw, mode, silent) {
  let v; try { v = validateImport(raw); } catch (e) { toast('Import failed: ' + e.message); return false; }
  mutate(`Imported (${mode})${v.skipped ? `, ${v.skipped} invalid records skipped` : ''}`, api => {
    if (mode === 'replace') STORES.forEach(s => [...S[s].keys()].forEach(k => api.del(s, k)));
    STORES.forEach(s => v.data[s].forEach(o => api.put(s, clone(o))));
  }, { toast: !silent });
  if (v.settings && mode === 'replace') { const keep = settings.theme; settings = { ...DEF_SETTINGS, ...v.settings }; if (silent) settings.theme = keep; saveSettings(); }
  render(); return true;
}
async function doExport() {
  const json = JSON.stringify(exportData(), null, 1);
  const name = `planner-backup-${todayKey()}.json`;
  try {
    const dl = window.claude?.use ? await Promise.race([window.claude.use('downloads'), new Promise(r => setTimeout(() => r(null), 3000))]) : null;
    if (dl) { await dl.save({ filename: name, data: json }); toast('Backup saved'); return; }
  } catch (e) { /* fall through */ }
  try { // plain browsers (self-hosted PWA)
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); a.download = name;
    if (!window.claude) { a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); toast('Backup downloaded'); return; }
  } catch (e) { }
  openSheet({ title: 'Export backup', full: true, body: `<p class="note">Downloading is not available here. Copy this JSON and keep it somewhere safe (Notes, Files, email to yourself).</p><textarea readonly id="exj" style="width:100%;height:50vh;font:12px/1.4 ui-monospace,monospace;border:1px solid var(--ln);border-radius:12px;padding:10px;background:var(--sf)">${esc(json)}</textarea>`, foot: `<button class="btn pri" id="exc">Copy to clipboard</button>`, onMount(el) { el.querySelector('#exc').onclick = async () => { try { await navigator.clipboard.writeText(json); toast('Copied'); } catch (e) { const t = el.querySelector('#exj'); t.select(); toast('Select all and copy'); } }; } });
}
function doImport() {
  openSheet({
    title: 'Import backup', full: true,
    body: `<p class="note">Choose a JSON backup file or paste its contents. The file is checked first; invalid records are skipped.</p>
      <div class="grp"><div class="fld"><label>File</label><input type="file" id="imf" accept="application/json,.json"></div></div>
      <div class="grp"><div class="fld col"><label>…or paste JSON</label><textarea id="imt" rows="6" style="font:12px ui-monospace,monospace"></textarea></div></div>
      <div class="seg" id="imm"><button data-m="merge" class="on">Merge with current data</button><button data-m="replace">Replace everything</button></div><p class="note" id="imi"></p>`,
    foot: `<button class="btn" data-x>Cancel</button><button class="btn pri" id="imok">Import</button>`,
    onMount(el, sh) {
      let mode = 'merge';
      el.querySelector('[data-x]').onclick = () => sh.close();
      el.querySelector('#imm').onclick = e => { const b = e.target.closest('[data-m]'); if (!b) return; mode = b.dataset.m; $$('#imm button', el).forEach(x => x.classList.toggle('on', x === b)); el.querySelector('#imi').textContent = mode === 'replace' ? 'All current data is replaced. You can undo right after.' : 'Items with the same id are updated; everything else is kept.'; };
      el.querySelector('#imf').onchange = async e => { const f = e.target.files[0]; if (!f) return; if (f.size > 20e6) { toast('File too large'); return; } el.querySelector('#imt').value = await f.text(); };
      el.querySelector('#imok').onclick = async () => {
        const txt = el.querySelector('#imt').value.trim(); if (!txt) { toast('Choose a file or paste JSON'); return; }
        let raw; try { raw = JSON.parse(txt); } catch (e) { toast('That is not valid JSON'); return; }
        let v; try { v = validateImport(raw); } catch (e) { toast(e.message); return; }
        const n = STORES.reduce((s, k) => s + v.data[k].length, 0);
        if (!await confirmDlg('Import ' + n + ' records?', `${v.data.activities.length} activities, ${v.data.inbox.length} inbox items, ${v.data.templates.length} templates.${v.skipped ? ` ${v.skipped} invalid records will be skipped.` : ''} Mode: ${mode}.`, 'Import', mode === 'replace')) return;
        sh.close(); importData(raw, mode);
      };
    }
  });
}
function notifStatus() { if (!('Notification' in window)) return 'unsupported'; try { return Notification.permission; } catch (e) { return 'unsupported'; } }
async function requestNotif() {
  if (notifStatus() === 'unsupported') { toast('System notifications are not available here — in-app reminders still work'); return false; }
  try { const p = await Notification.requestPermission(); settings.notifications = p === 'granted'; saveSettings(); toast(p === 'granted' ? 'Notifications on' : 'Permission not granted — in-app reminders will be used'); return p === 'granted'; }
  catch (e) { toast('Could not ask for permission here — in-app reminders will be used'); return false; }
}
let askedNotif = false;
function maybeAskNotif() { if (askedNotif || settings.notifications || notifStatus() !== 'default') return; askedNotif = true; toast('Tip: turn on notifications in Settings. In-app reminders work regardless.'); }
function openSettings() {
  const s = openSheet({
    title: 'Settings', full: true,
    body: `<h2 class="sec">Appearance</h2><div class="seg" id="st_theme">${[['light', 'Light'], ['dark', 'Dark'], ['system', 'System']].map(([k, l]) => `<button data-v="${k}" class="${settings.theme === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <h2 class="sec">Schedule</h2><div class="grp">
        <div class="fld"><label>Day starts</label><input type="time" id="st_start" step="1800" value="${inT(settings.scheduleStart)}"></div>
        <div class="fld"><label>Day ends</label><input type="time" id="st_end" step="1800" value="${inT(settings.scheduleEnd)}"></div>
        <div class="fld"><label>Grid</label><select id="st_iv">${[15, 30, 60].map(m => `<option value="${m}" ${settings.interval === m ? 'selected' : ''}>${m} minutes</option>`).join('')}</select></div>
        <div class="fld"><label>Drag snap</label><select id="st_snap">${[5, 10, 15, 30].map(m => `<option value="${m}" ${settings.snap === m ? 'selected' : ''}>${m} minutes</option>`).join('')}</select></div>
        <div class="fld"><label>Drag mode</label><select id="st_mode"><option value="fixed" ${settings.dragMode === 'fixed' ? 'selected' : ''}>Fixed — only the dragged item moves</option><option value="push" ${settings.dragMode === 'push' ? 'selected' : ''}>Push — later items move forward</option></select></div>
      </div>
      <h2 class="sec">Behaviour</h2><div class="grp">
        <div class="fld"><span class="l" style="width:auto;flex:1">Complete activity when all subtasks are done</span><input type="checkbox" class="toggle" id="st_auto" ${settings.autoCompleteParent ? 'checked' : ''}></div>
        <div class="fld"><span class="l" style="width:auto;flex:1">“Save to Library” on by default</span><input type="checkbox" class="toggle" id="st_lib" ${settings.saveToLibraryDefault ? 'checked' : ''}></div>
      </div>
      <h2 class="sec">Reminders</h2><div class="grp">
        <div class="fld"><span class="l" style="width:auto;flex:1">System notifications<br><small class="sub" id="st_np">Permission: ${notifStatus()}</small></span><input type="checkbox" class="toggle" id="st_notif" ${settings.notifications && notifStatus() === 'granted' ? 'checked' : ''}></div>
      </div>
      <p class="note">Reminders always show inside the app while it is open. System notifications appear only where the browser allows them and only while the planner is open or recently active — there is no server, so nothing can wake a closed app. On iPhone, web notifications need iOS 16.4+ and the app added to the Home Screen; inside the Claude app they are usually unavailable.</p>
      <h2 class="sec">Categories</h2><div class="grp"><button class="fld" style="width:100%;text-align:left" id="st_cats"><span style="flex:1">Manage categories</span><span class="sub">${S.categories.size}</span></button><button class="fld" style="width:100%;text-align:left" id="st_defcats"><span style="flex:1">Add missing default categories</span></button></div>
      <h2 class="sec">Data</h2><div class="grp">
        <div class="fld"><span class="l">Storage</span><span class="sub" style="flex:1;text-align:right">${idb ? 'On this device (IndexedDB)' : 'Temporary — this browser blocked storage'}</span></div>
        <div class="fld"><span class="l">Last saved</span><span class="sub saved" style="flex:1;text-align:right"></span></div>
        <div class="fld"><span class="l" style="width:auto;flex:1">Private cloud backup<br><small class="sub" id="cloudstate">${esc(cloudText())}</small></span><input type="checkbox" class="toggle" id="st_cloud" ${settings.cloudBackup ? 'checked' : ''} ${cloud ? '' : 'disabled'}></div>
        <button class="fld" style="width:100%;text-align:left" id="st_exp"><span style="flex:1">Export data (JSON)</span></button>
        <button class="fld" style="width:100%;text-align:left" id="st_imp"><span style="flex:1">Import data…</span></button>
        ${cloud ? `<button class="fld" style="width:100%;text-align:left" id="st_rest"><span style="flex:1">Restore from cloud backup…</span></button>` : ''}
        <button class="fld" style="width:100%;text-align:left;color:var(--red)" id="st_clear"><span style="flex:1">Clear all data…</span></button>
      </div>
      <h2 class="sec">About</h2><div class="grp"><div class="fld col"><b>Daily Planner 1.0</b><span class="sub">Time blocking, inbox, calendar, templates and routines. Works offline; data stays on this device${cloud ? ' with an optional private backup to your Claude account' : ''}. ${S.activities.size} activities · ${S.inbox.size} inbox items · ${S.templates.size} templates.</span></div></div>`,
    onMount(el, sh) {
      const g = i => el.querySelector('#' + i);
      g('st_theme').onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; settings.theme = b.dataset.v; saveSettings(); $$('#st_theme button', el).forEach(x => x.classList.toggle('on', x === b)); render(); };
      g('st_start').onchange = () => { const v = parseT(g('st_start').value); if (v == null || v >= settings.scheduleEnd) { toast('Start must be before end'); g('st_start').value = inT(settings.scheduleStart); return; } settings.scheduleStart = v; saveSettings(); render(); };
      g('st_end').onchange = () => { const v = parseEnd(g('st_end').value, 1); if (v == null || v <= settings.scheduleStart) { toast('End must be after start'); g('st_end').value = inT(settings.scheduleEnd); return; } settings.scheduleEnd = v; saveSettings(); render(); };
      g('st_iv').onchange = () => { settings.interval = +g('st_iv').value; saveSettings(); render(); };
      g('st_snap').onchange = () => { settings.snap = +g('st_snap').value; saveSettings(); };
      g('st_mode').onchange = () => { settings.dragMode = g('st_mode').value; saveSettings(); render(); };
      g('st_auto').onchange = () => { settings.autoCompleteParent = g('st_auto').checked; saveSettings(); };
      g('st_lib').onchange = () => { settings.saveToLibraryDefault = g('st_lib').checked; saveSettings(); };
      g('st_notif').onchange = async () => { if (g('st_notif').checked) { const ok = await requestNotif(); g('st_notif').checked = ok; } else { settings.notifications = false; saveSettings(); } g('st_np').textContent = 'Permission: ' + notifStatus(); };
      g('st_cloud').onchange = () => { settings.cloudBackup = g('st_cloud').checked; saveSettings(); if (settings.cloudBackup) cloudWrite(); updSaved(); };
      g('st_cats').onclick = () => { sh.close(); state.view = 'library'; state.libTab = 'categories'; render(); };
      g('st_defcats').onclick = () => { const have = new Set(cats().map(c => c.name.toLowerCase())); const add = DEF_CATS.filter(([n]) => !have.has(n.toLowerCase())); if (!add.length) { toast('All default categories exist'); return; } mutate(`Added ${add.length} categories`, api => add.forEach(([name, color], i) => api.put('categories', { id: uid(), name, color, order: 100 + i }))); };
      g('st_exp').onclick = doExport;
      g('st_imp').onclick = () => { sh.close(); doImport(); };
      const rest = g('st_rest'); if (rest) rest.onclick = async () => {
        try { const snap = await cloud.ref.get(); if (!snap.exists) { toast('No cloud backup yet'); return; } const d = snap.data(); if (!await confirmDlg('Restore cloud backup?', `Replace data on this device with the backup from ${new Date(d.savedAt).toLocaleString(LOC)}? You can undo right after.`, 'Restore', true)) return; sh.close(); importData(JSON.parse(d.json), 'replace'); } catch (e) { toast('Could not read the cloud backup'); }
      };
      g('st_clear').onclick = async () => {
        if (!await confirmDlg('Clear all data?', 'Every activity, inbox item, template, routine and note on this device will be deleted. Export a backup first if you might need it.', 'Delete everything', true, 'DELETE')) return;
        sh.close(); STORES.forEach(st => S[st].clear()); IDX = null; undoStack.length = 0; dbClearAll(); seed(true); render(); toast('All data cleared');
      };
    }
  });
}

/* ================= reminders ================= */
function checkReminders() {
  const now = Date.now(), t = todayKey(), nm = nowMin();
  const due = [];
  for (const a of actsOn(t)) {
    if (a.reminder == null || a.isCompleted) continue;
    const at = a.start - a.reminder; const key = `a|${a.id}|${t}|${a.start}|${a.reminder}`;
    if (nm >= at && nm < a.start + 30 && !meta.fired[key]) due.push({ key, title: a.title, body: a.reminder ? `Starts at ${fmtT(a.start)} (in ${Math.max(0, a.start - nm)} min)` : `Starting now · ${fmtT(a.start)}–${fmtT(a.end)}`, open: () => { goDay(t); openEditor({ id: a.id }); } });
  }
  for (const i of S.inbox.values()) {
    if (!i.reminderAt || i.isCompleted || i.isArchived) continue;
    const d = new Date(i.reminderAt).getTime(); if (isNaN(d)) continue; const key = `i|${i.id}|${i.reminderAt}`;
    if (now >= d && now - d < 12 * 3600e3 && !meta.fired[key]) due.push({ key, title: i.title, body: 'Inbox reminder', open: () => { state.view = 'inbox'; render(); openInbox(i.id); } });
  }
  if (!due.length) return;
  for (const r of due) { meta.fired[r.key] = now; showBanner(r); sysNotify(r); }
  const cut = now - 3 * 864e5; for (const k in meta.fired) if (meta.fired[k] < cut) delete meta.fired[k];
  saveMeta();
}
function showBanner(r) {
  const el = document.createElement('div');
  el.innerHTML = `<span style="color:var(--ac);display:grid">${IC.bell.replace('<svg', '<svg width="22" height="22"')}</span><div style="flex:1;min-width:0"><b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.title)}</b><span class="sub">${esc(r.body)}</span></div><button class="btn sm" data-o>Open</button><button class="mini" data-c aria-label="Dismiss">${IC.x}</button>`;
  el.querySelector('[data-o]').onclick = () => { el.remove(); r.open(); };
  el.querySelector('[data-c]').onclick = () => el.remove();
  $('#banner').appendChild(el);
  setTimeout(() => el.remove(), 120000);
}
async function sysNotify(r) {
  if (!settings.notifications || notifStatus() !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg) reg.showNotification(r.title, { body: r.body, tag: r.key, icon: 'icon-192.png' });
    else new Notification(r.title, { body: r.body, tag: r.key });
  } catch (e) { /* in-app banner already shown */ }
}

/* ================= drag & drop (touch + mouse) ================= */
let drag = null, suppressClick = false, lastTouch = 0, rafId = 0;
const pt = e => e.touches ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : { x: e.clientX, y: e.clientY };
function onDown(e) {
  if (e.type === 'touchstart') lastTouch = Date.now(); else if (Date.now() - lastTouch < 900 || e.button !== 0) return;
  if (state.selecting || sheets.length) return;
  const card = e.target.closest('.act'); if (!card || e.target.closest('.chk')) return;
  const a = S.activities.get(card.dataset.id); if (!a) return;
  const p = pt(e); const rz = !!e.target.closest('.rz');
  drag = { id: a.id, card, a: clone(a), x0: p.x, y0: p.y, y: p.y, sy0: scrollY, mode: rz ? 'resize' : 'move', active: false, ns: a.start, ne: a.end };
  if (rz) { if (e.type === 'mousedown') e.preventDefault(); startDrag(); }
  else drag.timer = setTimeout(startDrag, 320);
}
function startDrag() {
  if (!drag) return; drag.active = true;
  try { navigator.vibrate?.(12); } catch (e) { }
  drag.card.classList.add('drag');
  drag.card.insertAdjacentHTML('beforeend', `<span class="dragtime">${fmtT(drag.a.start)}–${fmtT(drag.a.end)}</span>`);
  const loop = () => { if (!drag?.active) return; const H = innerHeight; if (drag.y < 110) scrollBy(0, -9); else if (drag.y > H - 150) scrollBy(0, 9); updDrag(); rafId = requestAnimationFrame(loop); };
  rafId = requestAnimationFrame(loop);
}
function updDrag() {
  const d = drag; const dy = d.y - d.y0 + (scrollY - d.sy0); const snap = settings.snap;
  const dm = Math.round(dy / PPM / snap) * snap; const dur = d.a.end - d.a.start;
  if (d.mode === 'move') {
    d.ns = clamp(Math.round((d.a.start + dm) / snap) * snap, 0, 1440 - dur); d.ne = d.ns + dur;
    d.card.style.transform = `translateY(${(d.ns - d.a.start) * PPM}px)`;
  } else {
    d.ne = clamp(Math.round((d.a.end + dm) / snap) * snap, d.a.start + 5, 1440); d.ns = d.a.start;
    d.card.style.height = Math.max((d.ne - d.ns) * PPM - 3, 22) + 'px';
  }
  const t = d.card.querySelector('.dragtime'); if (t) t.textContent = `${fmtT(d.ns)}–${fmtT(d.ne)}`;
}
function onMove(e) {
  if (!drag) return;
  if (e.type === 'mousemove' && Date.now() - lastTouch < 900) return;
  const p = pt(e);
  if (!drag.active) { if (Math.abs(p.y - drag.y0) > 8 || Math.abs(p.x - drag.x0) > 8) { clearTimeout(drag.timer); drag = null; } return; }
  if (e.cancelable) e.preventDefault();
  drag.y = p.y;
}
function onUp(e) {
  if (!drag) return;
  if (e.type === 'mouseup' && Date.now() - lastTouch < 900) return;
  clearTimeout(drag.timer); cancelAnimationFrame(rafId);
  const d = drag; drag = null;
  if (!d.active) return;
  if (e.cancelable) e.preventDefault();
  suppressClick = true; setTimeout(() => suppressClick = false, 400);
  if (e.type === 'touchcancel' || (d.ns === d.a.start && d.ne === d.a.end)) { render(); return; }
  const n = clone(S.activities.get(d.id)); n.start = d.ns; n.end = d.ne;
  resolveAndCommit(n, d.mode === 'move' ? `Moved to ${fmtT(d.ns)}` : `Now ${fmtDur(d.ne - d.ns)}`, { label: d.mode === 'move' ? 'Moved' : 'Resized' });
}
document.addEventListener('touchstart', onDown, { passive: true });
document.addEventListener('touchmove', onMove, { passive: false });
document.addEventListener('touchend', onUp, { passive: false });
document.addEventListener('touchcancel', onUp);
document.addEventListener('mousedown', onDown);
document.addEventListener('mousemove', onMove);
document.addEventListener('mouseup', onUp);
document.addEventListener('contextmenu', e => { if (e.target.closest('.act')) e.preventDefault(); });

/* ================= event delegation ================= */
const A = {
  nav: b => { if (state.selecting) endSel(); const v = b.dataset.v; if (v === state.view && v === 'today') { scrollToNow(true); return; } state.view = v; if (v === 'calendar' && state.calDate === todayKey()) state.calMode = state.calMode || 'day'; render(); scrollTo(0, v === 'today' ? 0 : state.scroll[v + state.calMode] || 0); if (v === 'today') scrollToNow(); },
  search: () => openSearch(),
  settings: () => openSettings(),
  undo: () => { $('#toast').innerHTML = ''; doUndo(); },
  slot: b => { const tl = b.closest('.tl'); openEditor({ date: tl.dataset.d, start: +b.dataset.m, end: Math.min(+b.dataset.m + settings.interval, 1440) }); },
  act: b => { const id = b.dataset.id; if (state.selecting) { state.sel.has(id) ? state.sel.delete(id) : state.sel.add(id); render(); return; } openEditor({ id }); },
  toggleAct: b => { const a = S.activities.get(b.dataset.id); if (!a) return; mutate(a.isCompleted ? 'Marked not done' : 'Completed ✓', api => api.edit('activities', a.id, o => setDone(o, !o.isCompleted))); },
  toggleSub: b => { if (state.selecting) { A.act(b.closest('.act')); return; } const id = b.dataset.id, i = +b.dataset.i; const a = S.activities.get(id); if (!a?.subtasks?.[i]) return; const was = a.subtasks[i].isCompleted; mutate(was ? 'Subtask reopened' : 'Subtask done ✓', api => api.edit('activities', id, o => toggleSubOn(o, i))); },
  subs: b => { if (state.selecting) { A.act(b.closest('.act')); return; } openSubs(b.dataset.id); },
  review: b => openReview(b.dataset.d),
  copyFrom: b => openCopy(b.dataset.d, b.dataset.src),
  selStart: b => { if (state.selecting) { endSel(); return; } state.selecting = true; state.sel.clear(); state.selDate = b.dataset.d; render(); toast('Tap activities to select them'); },
  selEnd: () => endSel(),
  bulkDone: () => bulk('done'), bulkCopy: () => bulk('copy'), bulkMove: () => bulk('move'), bulkDel: () => bulk('del'),
  toggleMode: () => { settings.dragMode = settings.dragMode === 'push' ? 'fixed' : 'push'; saveSettings(); render(); toast(settings.dragMode === 'push' ? 'Push mode: moving an activity pushes overlapping ones later' : 'Fixed mode: only the dragged activity moves'); },
  dayMenu: b => dayMenu(b.dataset.d),
  unfin: b => unfinishedActions(b.dataset.id),
  openInbox: b => openInbox(b.dataset.id),
  toggleInbox: b => { const i = S.inbox.get(b.dataset.id); if (!i) return; mutate(i.isCompleted ? 'Reopened' : 'Completed ✓', api => api.edit('inbox', i.id, o => { o.isCompleted = !o.isCompleted; o.completedAt = o.isCompleted ? Date.now() : null; })); },
  schedInbox: b => openSchedule({ inboxId: b.dataset.id }),
  ibStatus: b => { state.inbox.status = b.dataset.v; $$('#ibst button').forEach(x => x.classList.toggle('on', x === b)); renderInboxList(); },
  calMode: b => { state.calMode = b.dataset.v; render(); },
  calStep: b => { const n = +b.dataset.v; state.calDate = state.calMode === 'day' ? addDays(state.calDate, n) : state.calMode === 'week' ? addDays(state.calDate, 7 * n) : addMonths(state.calDate, n); render(); },
  calGo: b => { state.calDate = b.dataset.v; render(); },
  calGoDay: b => { state.calDate = b.dataset.v; state.calMode = 'day'; render(); scrollTo(0, 0); },
  libTab: b => { state.libTab = b.dataset.v; render(); },
  libEdit: b => openLibEntry(b.dataset.id),
  libUse: b => openEditor({ date: todayKey(), lib: b.dataset.id }),
  tplEdit: b => openTemplate(b.dataset.id),
  tplApply: async b => { const r = await dateDlg('Apply template to', todayKey()); if (r) openCopy(r.date, 'tpl:' + b.dataset.id); },
  routineNew: () => openRoutine(null),
  routineEdit: b => openRoutine(b.dataset.id),
  catAdd: () => mutate('Category added', api => api.put('categories', { id: uid(), name: 'New category', color: PALETTE[S.categories.size % PALETTE.length], order: S.categories.size })),
  catDel: async b => { const c = catOf(b.dataset.id); if (!c) return; const used = [...S.activities.values()].filter(a => a.categoryId === c.id).length; if (!await confirmDlg('Delete category?', `“${c.name}” will be removed.${used ? ` ${used} activities keep their colour but lose the category.` : ''}`, 'Delete', true)) return; mutate('Category deleted', api => { for (const a of [...S.activities.values()]) if (a.categoryId === c.id) api.edit('activities', a.id, o => { o.color = o.color || c.color; o.categoryId = null; }); api.del('categories', c.id); }); },
};
document.addEventListener('click', e => {
  if (suppressClick) { e.preventDefault(); e.stopPropagation(); return; }
  if (e.target.closest('.layer')) return; // sheets handle their own
  const b = e.target.closest('[data-a]'); if (!b) return;
  const f = A[b.dataset.a]; if (f) { e.preventDefault(); f(b); }
}, true);
$('#fab').innerHTML = IC.plus;
$('#fab').onclick = () => openQuick();
document.addEventListener('submit', e => {
  if (e.target.id === 'qaForm') {
    e.preventDefault(); const i = $('#qaIn'); const v = i.value.trim(); if (!v) { i.focus(); return; }
    if (state.inbox.status !== 'active') state.inbox.status = 'active';
    mutate('Added to Inbox', api => api.put('inbox', newInbox(v)));
    setTimeout(() => $('#qaIn')?.focus(), 0);
  }
});
let notesT = 0;
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'dnotes') {
    clearTimeout(notesT); const d = t.dataset.d, v = t.value;
    notesT = setTimeout(() => { const day = clone(S.days.get(d)) || { date: d, dailyNotes: '' }; day.id = d; day.dailyNotes = v; quietPut('days', day); }, 500);
  } else if (t.id === 'ibq') { state.inbox.q = t.value; renderInboxList(); }
  else if (t.dataset.catName) { const id = t.dataset.catName; clearTimeout(t._t); t._t = setTimeout(() => { const c = clone(catOf(id)); if (c && t.value.trim()) { c.name = t.value.trim(); quietPut('categories', c); renderNav(); } }, 400); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'ibcat') { state.inbox.cat = t.value; renderInboxList(); }
  else if (t.id === 'ibpri') { state.inbox.pri = t.value; renderInboxList(); }
  else if (t.id === 'ibsort') { state.inbox.sort = t.value; renderInboxList(); }
  else if (t.id === 'calpick' && isKey(t.value)) { state.calDate = t.value; render(); }
  else if (t.dataset.catColor) { const c = clone(catOf(t.dataset.catColor)); if (c) { c.color = t.value; mutate('Colour updated', api => api.put('categories', c), { render: false }); } }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && sheets.length) sheets[sheets.length - 1].close();
  if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) { e.preventDefault(); doUndo(); }
});
function scrollToNow(smooth) {
  const tl = $('#tl'); if (!tl) return; const lo = +tl.dataset.lo; const n = nowMin();
  const lineY = tl.getBoundingClientRect().top + scrollY + Math.max(0, (n - lo) * PPM);
  const y = lineY - innerHeight * 0.55;
  if (!smooth && lineY < innerHeight * 0.75) return; // already visible with the header
  scrollTo({ top: Math.max(0, y), behavior: smooth ? 'smooth' : 'auto' });
}

/* ================= clock ================= */
function tick() {
  const t = todayKey();
  if (t !== state.today) { // date rolled over: show the new day's own schedule
    if (state.calDate === state.today && state.view !== 'calendar') state.calDate = t;
    state.today = t; if (!sheets.length && !drag) render();
  } else if (!drag && !sheets.length && !document.activeElement?.matches?.('input,textarea,select') && (state.view === 'today' || (state.view === 'calendar' && state.calMode === 'day' && state.calDate === t))) {
    const y = scrollY; render(); scrollTo(0, y);
  } else { const nl = $('#nowline'), tl = $('#tl'); if (nl && tl) nl.style.top = (nowMin() - tl.dataset.lo) * PPM + 'px'; }
  checkReminders();
}

/* ================= boot ================= */
function seed(force) {
  if (meta.seeded && !force) return;
  const t = Date.now();
  DEF_CATS.forEach(([name, color], i) => quietPut('categories', { id: uid(), name, color, order: i, createdAt: t }));
  const byName = Object.fromEntries(cats().map(c => [c.name, c.id]));
  DEF_LIB.forEach(e => quietPut('library', { id: uid(), name: e.name, categoryId: byName[e.cat] || null, color: null, duration: e.duration, subtasks: e.subtasks, notes: e.notes, description: '' }));
  meta.seeded = true; saveMeta();
}
const localEmpty = () => !S.activities.size && !S.inbox.size && !S.templates.size && !S.recurring.size && ![...S.days.values()].some(d => d.dailyNotes);
async function boot() {
  try { idb = await openIDB(); await loadAll(); }
  catch (e) { idb = null; console.warn('IndexedDB unavailable', e); setTimeout(() => toast('This browser blocked local storage — changes last only until you close the page. Use Export to keep a copy.'), 800); }
  try { await navigator.storage?.persist?.(); } catch (e) { }
  if (!S.categories.size) seed(true); else seed();
  applyTheme();
  render(); scrollToNow();
  setInterval(tick, 30000); checkReminders();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  initCloud(localEmpty);
  if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('sw.js').catch(() => { }); } catch (e) { } }
}
// expose a tiny handle for automated tests
window.__planner = { S, state, settings: () => settings, mutate, render, exportData, importData, validateImport, resolveAndCommit, newActivity, openCopy, todayKey, addDays };
boot();
}
