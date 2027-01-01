'use strict';
const APP_VERSION = '2.2.1';
const MIN_SERVER = '2.1.0';      // oldest Code.gs that works with this page
const $ = s => document.querySelector(s);
const view = $('#view');
const store = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} }
};
const jget = k => { try { return JSON.parse(store.get(k) || 'null'); } catch (e) { return null; } };
const jset = (k, v) => store.set(k, v == null ? '' : JSON.stringify(v));
const S = { token: store.get('bb_token'), boot: null, tab: 'register', mode: { register: 'day', mark: 'day' }, date: '', install: null, screen: 0, redraw: null, rep: null };
const FRESH = 20000;            // data younger than this is not asked for again
const LOADING = '<div class="card muted">Loading…</div>';

/* ---------- helpers ---------- */
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dmy = iso => iso ? `${iso.slice(8)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '';
function iso(text) {
  const x = String(text).trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/);
  if (!x) return '';
  if (x[3].length === 2) x[3] = '20' + x[3];
  const t = new Date(Date.UTC(+x[3], x[2] - 1, +x[1]));
  return t.getUTCDate() === +x[1] && t.getUTCMonth() === x[2] - 1 ? t.toISOString().slice(0, 10) : '';
}
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dow = d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T00:00:00Z').getUTCDay()];
const lastDay = k => new Date(Date.UTC(+k.slice(0, 4), +k.slice(5), 0)).toISOString().slice(0, 10);
const nextMonth = k => addDays(lastDay(k), 1).slice(0, 7);
const monthName = k => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+k.slice(5) - 1] + ' ' + k.slice(0, 4);
const isAdmin = () => S.boot && S.boot.user.role === 'admin';
const me = () => S.boot ? S.boot.user.username : '';
const apiUrl = () => window.APP_CONFIG.API_URL;
const count = (marks, c) => marks.filter(m => m === c).length;
const totals = marks => { const h = count(marks, 'H'); return { present: count(marks, 'O') + h / 2, leave: count(marks, 'X') + h / 2, half: h, blank: count(marks, '') }; };
const hhmm = t => new Date(t).toTimeString().slice(0, 5);
const codeText = c => c || 'blank';

/** Sundays, holidays and working days of a month. A holiday is one from the Holidays list, or a day most staff have PH. */
function monthInfo(days, marksOn, names) {
  const sundays = [], holidays = [];
  days.forEach((d, j) => {
    if (dow(d) === 'Sun') return sundays.push(d);
    const m = marksOn(j).filter(Boolean);
    if (names[d] || count(m, 'PH') * 2 > m.length) holidays.push({ date: d, name: names[d] || 'Holiday' });
  });
  return { total: days.length, sundays, holidays, working: days.length - sundays.length - holidays.length, off: new Set([...sundays, ...holidays.map(h => h.date)]) };
}
/** One person's month. Working days = days on the register that are not a Sunday or holiday for that person. */
function personInfo(days, marks, off, today) {
  const t = totals(marks); let working = 0, blank = 0;
  marks.forEach((c, i) => {
    if (c === null || c === 'S' || c === 'PH' || (c === '' && off.has(days[i]))) return;
    working++; if (c === '' && days[i] <= today) blank++;
  });
  return { ...t, working, blank, sundays: count(marks, 'S'), holidays: count(marks, 'PH') };
}
const tile = (n, label, cls = '') => `<div class="tile ${cls}"><b>${n}</b><span>${label}</span></div>`;
function monthTiles(x) {
  return `<div class="tiles">${tile(x.total, 'Total days')}${tile(x.working, 'Working days', 'cO')}${tile(x.sundays.length, 'Sundays', 'cS')}${tile(x.holidays.length, 'Holidays', 'cPH')}</div>
    ${x.holidays.length ? `<p class="muted">Holidays: ${x.holidays.map(h => `${dmy(h.date)} ${esc(h.name)}`).join(', ')}</p>` : ''}`;
}
const HALF_NOTE = 'Note: half days are included. Each half day is counted as 0.5 in Present and 0.5 in Leave.';
const nameLink = n => `<button class="lnk" data-person="${esc(n)}">${esc(n)}</button>`;

function toast(msg, bad) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.className = '', bad ? 6000 : 3000);
}
// The busy cover shows only if a direct action takes longer than a moment.
let busy = 0, busyT = 0;
function setBusy(d) {
  busy += d; clearTimeout(busyT);
  if (busy > 0) busyT = setTimeout(() => { $('#busy').hidden = false; }, 300); else $('#busy').hidden = true;
}
function fail(msg, flags) { const e = new Error(msg); Object.assign(e, flags); return e; }
async function api(action, data = {}, quiet = false) {
  if (!quiet) setBusy(1);
  try {
    let res, json;
    try {
      // text/plain avoids a CORS preflight, which Apps Script cannot answer
      res = await fetch(apiUrl(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...data, action, token: S.token }) });
    } catch (e) { throw fail(navigator.onLine ? 'Could not reach the server.' : 'You are offline.', { net: true }); }
    try { json = await res.json(); } catch (e) { throw fail('The server is busy. It will try again.', { net: true }); }
    if (!json.ok) { if (json.auth) logout(true); throw fail(json.error, { auth: !!json.auth }); }
    return json.data;
  } finally { if (!quiet) setBusy(-1); }
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

/* The Android app is only the scan phone (station.js). In a browser window.AndroidApp does not exist. */
const phone = () => window.AndroidApp || null;
function setToken(t) { S.token = t || ''; store.set('bb_token', S.token); }

/* ---------- dates: type DD-MM-YYYY, or choose from a Sunday to Saturday calendar ---------- */
const CAL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/></svg>';
function dateInput(id, value) {
  return `<span class="datebox"><input id="${id}" class="date" inputmode="numeric" maxlength="10" placeholder="DD-MM-YYYY" value="${dmy(value)}" autocomplete="off"><button type="button" class="calb" data-cal="${id}" aria-label="Choose from calendar">${CAL_ICON}</button></span>`;
}
// The first click selects the whole date, so typing starts a new one; a second click places the cursor.
let dateFresh = null;
document.addEventListener('focusin', e => { dateFresh = e.target.classList.contains('date') ? e.target : null; });
document.addEventListener('click', e => { if (e.target === dateFresh) e.target.select(); dateFresh = null; });
/** Redraws a page without losing a date that is being typed. */
function keepTyping(draw) {
  const a = document.activeElement, id = a && a.classList && a.classList.contains('date') ? a.id : '';
  const v = id && a.value, from = id && a.selectionStart, to = id && a.selectionEnd;
  draw();
  const b = id && $('#' + id);
  if (b && b !== a) { b.value = v; b.focus(); b.setSelectionRange(from, to); dateFresh = null; }
}
document.addEventListener('input', e => {
  const t = e.target;
  if (!t.classList.contains('date') || (e.inputType || '').startsWith('delete')) return;
  if (t.selectionStart !== t.value.length) return;   // correcting in the middle: leave the rest alone
  if (/^\d{1,2}[-/.]\d{0,2}([-/.]\d{0,4})?$/.test(t.value) && !/^\d\d-\d\d\d*$/.test(t.value)) return;   // typed with its own separators
  const d = t.value.replace(/\D/g, '').slice(0, 8);
  t.value = [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('-') + (d.length === 2 || d.length === 4 ? '-' : '');
});
document.addEventListener('focusout', e => { if (e.target.classList.contains('date')) { const v = iso(e.target.value); if (v) e.target.value = dmy(v); } });

/** Month as weeks from Sunday to Saturday; cell(date) gives the HTML of one day. */
function calGrid(key, cell) {
  const first = new Date(key + '-01T00:00:00Z').getUTCDay(), n = +lastDay(key).slice(8);
  let out = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => `<b>${d}</b>`).join('') + '<span></span>'.repeat(first);
  for (let i = 1; i <= n; i++) out += cell(`${key}-${String(i).padStart(2, '0')}`);
  return out;
}
const prevMonth = k => addDays(k + '-01', -1).slice(0, 7);
function calClose() { const c = $('#cal'); if (c) c.remove(); return !!c; }
function calOpen(id) {
  calClose();
  const input = $('#' + id), now = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), chosen = iso(input.value);
  let key = (chosen || now).slice(0, 7);
  const c = document.createElement('div'); c.id = 'cal'; c.setAttribute('role', 'dialog'); c.setAttribute('aria-label', 'Calendar');
  document.body.append(c);
  const draw = () => {
    c.innerHTML = `<div class="calbox"><div class="row between"><button type="button" data-go="${prevMonth(key)}" aria-label="Previous month">‹</button><strong>${monthName(key)}</strong><button type="button" data-go="${nextMonth(key)}" aria-label="Next month">›</button></div>
      <div class="calg pick">${calGrid(key, d => `<button type="button" data-day="${d}" class="${d === chosen ? 'sel' : ''}${d === now ? ' now' : ''}">${+d.slice(8)}</button>`)}</div>
      <div class="row between"><button type="button" data-day="${now}">Today</button><button type="button" data-x="1">Close</button></div></div>`;
  };
  c.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (e.target === c || (b && b.dataset.x)) return calClose();
    if (b && b.dataset.go) { key = b.dataset.go; draw(); }
    if (b && b.dataset.day) { input.value = dmy(b.dataset.day); calClose(); input.dispatchEvent(new Event('pick')); }
  });
  draw();
}
document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-cal]'); if (b) calOpen(b.dataset.cal); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') calClose(); });
const readDate = id => { const v = iso($('#' + id).value); if (!v) throw new Error('Enter the date as DD-MM-YYYY'); return v; };
const on = (sel, fn, ev = 'click') => document.querySelectorAll(sel).forEach(el => el.addEventListener(ev, guard(e => fn(el, e))));

/* ---------- local copy of the sheet ----------
   Attendance already seen is kept on the phone, so screens open at once.
   Fresh data is fetched quietly in the background and the screen updates if it changed. */
const DB = { days: new Map(), at: new Map(), jobs: new Map() };
function dbReset() { DB.days.clear(); DB.at.clear(); }
function absorb(data, startedAt) {
  data.days.forEach((day, j) => {
    const cells = {};
    data.staff.forEach(p => { if (p.cells[j] !== null) cells[p.name] = p.cells[j]; });
    DB.days.set(day.date, { created: day.created, holiday: day.holiday, cells });
  });
  // a save that finished after this read started is newer than what the read saw
  Q.done.forEach(o => { if (o.at > startedAt) setCell(o.date, o.name, o.now, true); });
  keepCache();
}
function setCell(d, n, code, quiet) {
  const day = DB.days.get(d);
  if (day && (n in day.cells || code)) day.cells[n] = code;
  patchReport(d, n, code);
  if (!quiet) keepCache();
}
function patchReport(d, n, code) {
  const hit = C.get('report'), m = hit && hit.d.find(x => x.key === d.slice(0, 7)), p = m && m.staff.find(x => x.name === n);
  if (p) p.marks[+d.slice(8) - 1] = code;
}
/** What to ask the server for: whole months. */
function spans(from, to) {
  const out = [];
  for (let k = from.slice(0, 7); k <= to.slice(0, 7); k = nextMonth(k)) out.push([k + '-01', lastDay(k)]);
  return out;
}
function fetchSpan(f, t) {
  const k = f + '|' + t;
  if (!DB.jobs.has(k)) {
    const started = Date.now();
    DB.jobs.set(k, api('range', { from: f, to: t }, true)
      .then(d => { absorb(d, started); DB.at.set(k, Date.now()); })
      .finally(() => DB.jobs.delete(k)));
  }
  return DB.jobs.get(k);
}
function covered(from, to) { for (let d = from; d <= to; d = addDays(d, 1)) if (!DB.days.has(d)) return false; return true; }
function build(from, to) {
  const days = [], names = new Set();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const x = DB.days.get(d);
    days.push({ date: d, created: x.created, holiday: x.holiday });
    Object.keys(x.cells).forEach(n => names.add(n));
  }
  const staff = [...names].sort().map(name => ({ name, cells: days.map(day => { const c = DB.days.get(day.date).cells; return name in c ? c[name] : null; }) }));
  return { days, staff };
}
/** When a first load fails: a button instead of an endless "Loading". */
function retryCard(box, screen) {
  if (!box || !S.boot || S.screen !== screen) return;
  box.innerHTML = '<div class="card">Could not load this.<button class="main wide" id="reload1">Try again</button></div>';
  on('#reload1', () => go(S.tab));
}
/** Shows saved data at once (if any), then refreshes in the background. */
async function loadRange(from, to, box, render) {
  const screen = S.screen, sp = spans(from, to);
  const stale = sp.some(([f, t]) => !(Date.now() - (DB.at.get(f + '|' + t) || 0) < FRESH));
  const show = () => { if (S.screen !== screen) return; S.redraw = () => keepTyping(render); keepTyping(render); };
  if (covered(from, to)) {
    show();
    if (!stale) return;
    const sig = JSON.stringify(build(from, to));
    Promise.all(sp.map(([f, t]) => fetchSpan(f, t)))
      .then(() => { if (JSON.stringify(build(from, to)) !== sig) show(); })
      .catch(e => { if (!e.net && !e.auth) toast(e.message, true); });
    return;
  }
  box.innerHTML = LOADING;
  try { await Promise.all(sp.map(([f, t]) => fetchSpan(f, t))); } catch (e) { retryCard(box, screen); throw e; }
  if (!covered(from, to)) throw new Error('These dates could not be loaded');
  show();
}
function forgetMonth(k) {
  [...DB.days.keys()].forEach(d => { if (d.startsWith(k)) DB.days.delete(d); });
  DB.at.clear();
}
let cacheT = 0;
function keepCache() {
  clearTimeout(cacheT);
  cacheT = setTimeout(() => {
    if (!S.boot) return;
    const from = addDays(S.boot.today, -70), to = addDays(S.boot.today, 40);
    jset('bb_cache_' + me(), [...DB.days].filter(([d]) => d >= from && d <= to));
  }, 800);
}

/** Admin lists (staff, report, holidays, users, log): same idea, one entry per request. */
const C = new Map();
async function cached(action, box, render) {
  const screen = S.screen, hit = C.get(action);
  const get = () => { const started = Date.now(); return api(action, {}, true).then(d => {
    C.set(action, { d, at: Date.now() });
    if (action === 'report') Q.done.forEach(o => { if (o.at > started) patchReport(o.date, o.name, o.now); });
    return d;
  }); };
  if (hit) {
    render(hit.d);
    if (Date.now() - hit.at < FRESH) return;
    get().then(d => { if (S.screen === screen && JSON.stringify(d) !== JSON.stringify(hit.d)) render(d); }).catch(() => {});
    return;
  }
  if (box) box.innerHTML = LOADING;
  let d;
  try { d = await get(); } catch (e) { retryCard(box, screen); throw e; }
  if (S.screen === screen) render(d);
}
/** After staff, month or holiday changes, saved copies are out of date. */
function dataChanged() { C.clear(); dbReset(); keepCache(); }

/* ---------- sync queue ----------
   Every tap is stored on the phone first, then sent to the sheet in the background,
   one batch at a time, in the order made. Nothing is dropped: a change leaves the list
   only when the sheet confirms it. If someone else changed the same box meanwhile,
   the change waits for you to choose (it never overwrites silently). */
const Q = { ops: [], done: [], busy: false, timer: 0, delay: 0, err: '' };
let opId = Date.now();
const kOf = o => o.date + '|' + o.name;
function qLast(k) { for (let i = Q.ops.length - 1; i >= 0; i--) if (kOf(Q.ops[i]) === k) return Q.ops[i]; return null; }
const shown = (d, n, saved) => { const o = qLast(d + '|' + n); return o ? o.code : saved; };
const qState = (d, n) => { const o = qLast(d + '|' + n); return o ? (o.state === 'fail' || o.state === 'conflict' ? ' qf' : ' qw') : ''; };
function qSave() { if (S.boot) jset('bb_queue_' + me(), { ops: Q.ops, done: Q.done.slice(0, 60) }); badge(); }
function qLoad() {
  const x = jget('bb_queue_' + me()) || {};
  Q.ops = (x.ops || []).map(o => o.state === 'send' ? { ...o, state: 'wait' } : o);
  Q.done = x.done || []; Q.delay = 0; Q.err = '';
  opId = Math.max(opId, ...Q.ops.map(o => o.id));
}
const unsynced = () => Q.ops.length;

function change(d, n, saved, code) {
  const o = qLast(d + '|' + n);
  if (o && o.state !== 'send') {
    if (o.state === 'conflict') o.base = o.now;          // you saw the sheet's value and chose again
    o.code = code; o.state = 'wait'; o.msg = ''; o.t = Date.now();
    if (o.code === o.base) Q.ops.splice(Q.ops.indexOf(o), 1);
  } else {
    const base = o ? o.code : saved;                     // build on a change that is still being sent
    if (code !== base) Q.ops.push({ id: ++opId, date: d, name: n, base, code, state: 'wait', t: Date.now() });
  }
  qSave(); syncSoon(1200);
}
/** A change that failed takes over any later change to the same box. */
function merge(o) {
  Q.ops.filter(x => x !== o && kOf(x) === kOf(o) && x.state === 'wait').forEach(l => { o.code = l.code; Q.ops.splice(Q.ops.indexOf(l), 1); });
  if (o.code === (o.state === 'conflict' ? o.now : o.base)) Q.ops.splice(Q.ops.indexOf(o), 1);
}
function syncSoon(ms) { clearTimeout(Q.timer); Q.timer = setTimeout(sync, ms); }
async function sync() {
  clearTimeout(Q.timer); Q.timer = 0;
  if (Q.busy || !S.token || !S.boot) return;
  const batch = Q.ops.filter(o => o.state === 'wait').slice(0, 150);
  if (!batch.length) return badge();
  Q.busy = true; batch.forEach(o => { o.state = 'send'; }); qSave();
  let next = 0;
  try {
    const r = await api('save', { changes: batch.map(({ id, date, name, base, code }) => ({ id, date, name, base, code })) }, true);
    const res = new Map((r.results || batch.map(o => ({ id: o.id, ok: true, now: o.code }))).map(x => [x.id, x]));
    const at = Date.now();
    batch.forEach(o => {
      const x = res.get(o.id) || { error: 'The server did not answer for this change' };
      if (x.ok) { Q.ops.splice(Q.ops.indexOf(o), 1); setCell(o.date, o.name, x.now); Q.done.unshift({ ...o, now: x.now, state: 'done', at }); }
      else if (x.conflict) { o.state = 'conflict'; o.now = x.now; setCell(o.date, o.name, x.now); merge(o); }
      else { o.state = 'fail'; o.msg = x.error; merge(o); }
    });
    Q.done = Q.done.slice(0, 60); Q.delay = 0; Q.err = '';
    const bad = batch.filter(o => o.state === 'fail' || o.state === 'conflict').length;
    if (bad) toast(`${bad} ${bad === 1 ? 'change needs' : 'changes need'} your check. Tap the sync button at the top.`, true);
    next = 100;
  } catch (e) {
    batch.forEach(o => { if (o.state === 'send') o.state = 'wait'; });
    if (!e.auth) { Q.delay = Math.min(60000, Q.delay ? Q.delay * 2 : 3000); next = Q.delay; Q.err = e.message; }
  } finally {
    Q.busy = false; qSave();
    if (S.redraw) S.redraw();
    if ($('#sheet') && !$('#sheet').hidden) syncList();
  }
  if (next && Q.ops.some(o => o.state === 'wait')) syncSoon(next);
}
function badge() {
  const b = $('#sync'); if (!b) return;
  const wait = Q.ops.filter(o => o.state === 'wait' || o.state === 'send').length;
  const bad = Q.ops.length - wait;
  b.className = 'sync' + (bad ? ' bad' : wait ? ' wait' : '');
  b.innerHTML = bad ? `! ${bad} to check` : wait ? `<i></i>${navigator.onLine ? 'Saving' : 'Offline'} ${wait}` : '✓ Saved';
  b.setAttribute('aria-label', bad ? `${bad} changes need your check` : wait ? `${wait} changes waiting to save` : 'All changes saved');
}
function syncList() {
  const sh = $('#sheet'); sh.hidden = false;
  const bad = Q.ops.filter(o => o.state === 'fail' || o.state === 'conflict'), wait = Q.ops.filter(o => o.state === 'wait' || o.state === 'send');
  const line = (o, extra) => `<div class="person"><span><span class="nm">${dmy(o.date)} · ${esc(o.name)}</span><div class="muted">${codeText(o.base)} → <b>${codeText(o.code)}</b>${extra || ''}</div></span>`;
  sh.innerHTML = `<div class="panel" role="dialog" aria-label="Sync list"><div class="row between"><h2>Sync list</h2><button id="sx" aria-label="Close">Close</button></div>
    <p class="muted">Changes are kept on this phone until the sheet confirms them, then sent one batch at a time.</p>
    ${Q.err && wait.length ? `<p class="card muted">Last try: ${esc(Q.err)} Trying again soon.</p>` : ''}
    ${bad.length ? `<h3>Needs your check (${bad.length})</h3><div class="card">${bad.map(o => line(o, o.state === 'conflict'
      ? `<br>Changed in the sheet to <b>${codeText(o.now)}</b> before yours was saved.` : `<br>${esc(o.msg)}`) +
      `<span class="acts">${o.state === 'conflict' ? `<button class="small" data-use="${o.id}">Use mine</button><button class="small" data-drop="${o.id}">Keep ${codeText(o.now)}</button>`
        : `<button class="small" data-retry="${o.id}">Try again</button><button class="small warn" data-drop="${o.id}">Remove</button>`}</span></div>`).join('')}</div>` : ''}
    <h3>Waiting (${wait.length})</h3><div class="card">${wait.map(o => line(o) + `<span class="muted">${o.state === 'send' ? 'Sending…' : 'Waiting'}</span></div>`).join('') || '<span class="muted">Nothing waiting.</span>'}</div>
    <button class="main wide" id="snow" ${wait.length ? '' : 'disabled'}>Sync now</button>
    <h3>Saved recently</h3><div class="card">${Q.done.slice(0, 30).map(o => line(o) + `<span class="muted">✓ ${hhmm(o.at)}</span></div>`).join('') || '<span class="muted">Nothing yet.</span>'}</div></div>`;
  const find = id => Q.ops.find(o => o.id === +id);
  const after = () => { qSave(); syncList(); if (S.redraw) S.redraw(); };
  on('#sx', () => { sh.hidden = true; });
  on('#snow', () => { Q.delay = 0; sync(); });
  on('[data-use]', el => { const o = find(el.dataset.use); if (o) { o.base = o.now; o.state = 'wait'; syncSoon(50); } after(); });
  on('[data-retry]', el => { const o = find(el.dataset.retry); if (o) { o.state = 'wait'; o.msg = ''; syncSoon(50); } after(); });
  on('[data-drop]', el => { const o = find(el.dataset.drop); if (o) Q.ops.splice(Q.ops.indexOf(o), 1); after(); });
}
$('#sync').addEventListener('click', () => S.boot ? syncList() : stList());
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') e.target.hidden = true; });
window.addEventListener('online', () => { if (S.boot) { badge(); sync(); } });
window.addEventListener('offline', () => { if (S.boot) badge(); });
document.addEventListener('visibilitychange', () => {
  if (!S.boot) return;
  sync();                                           // send what is waiting before the phone sleeps
  if (document.visibilityState === 'visible') refreshBoot();
});
setInterval(() => { if (!Q.busy && !Q.timer && Q.ops.some(o => o.state === 'wait')) sync(); }, 30000);

/* ---------- login and shell ---------- */
function logout(expired) {
  if (!S.token) return;
  if (!expired && unsynced() && !confirm(`${unsynced()} changes are not saved in the sheet yet. Log out and lose them?`)) return;
  if (!expired && S.boot) { store.set('bb_queue_' + me(), ''); store.set('bb_cache_' + me(), ''); }
  const kept = expired && unsynced();
  setToken(''); S.boot = null; S.redraw = null; Q.ops = []; Q.done = []; clearTimeout(Q.timer); Q.timer = 0;
  dbReset(); C.clear(); store.set('bb_boot', '');
  showLogin();
  if (expired) toast(kept ? 'Please log in again. Your unsaved changes are kept and will be sent after you log in.' : 'Please log in again.', true);
}
function showLogin() {
  $('#top').hidden = $('#nav').hidden = true; $('#sheet').hidden = true;
  view.innerHTML = `<div class="login"><img src="icons/logo.svg" alt="BB Attendance logo" width="96" height="96"><h2>BB Attendance</h2>
  <form class="card" id="lf"><label for="un">Username</label><input id="un" maxlength="20" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username" value="${esc(store.get('bb_user'))}" required><label for="pin">PIN</label><input id="pin" class="pin" type="password" inputmode="numeric" pattern="[0-9]{5,6}" maxlength="6" autocomplete="current-password" required>
  <button class="main wide">Log in</button></form>${installButton()}<p class="muted">Version ${APP_VERSION}</p></div>`;
  bindInstall();
  on('#lf', async (el, e) => {
    e.preventDefault();
    try {
      const r = await api('login', { username: $('#un').value, pin: $('#pin').value, device: store.get('bb_device') });
      setToken(r.token); store.set('bb_device', r.device); store.set('bb_user', r.user.username);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // keep the login
      start(r.boot);
    } catch (err) {
      if ($('#pin')) $('#pin').value = '';
      throw err;
    }
  }, 'submit');
}

const ICONS = {
  mark: '<path d="M9 11l3 3 8-8M20 12v7a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1h9"/>',
  register: '<path d="M4 5h16v14H4zM4 10h16M10 10v9"/>',
  staff: '<path d="M15 19v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1M9 10a3.5 3.5 0 100-7 3.5 3.5 0 000 7M19 8v6M16 11h6"/>',
  month: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M12 13v4M10 15h4"/>',
  reports: '<path d="M4 20h16M7 17v-6M12 17V5M17 17v-9"/>',
  scans: '<path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M9 10v1M15 10v1M9 15c1.8 1.5 4.200 1.500 6 0"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>'
};
function tabs() {
  return isAdmin() ? [['register', 'Register'], ['reports', 'Reports'], ['mark', 'Mark'], ['staff', 'Staff'], ['more', 'More']]
    : [['register', 'Register'], ['reports', 'Reports'], ['mark', 'Mark'], ['scans', 'Scans'], ['more', 'Account']];
}
function useBoot(boot) {
  S.boot = boot;
  if (boot.token) setToken(boot.token);   // the server renews the session
  const { token, ...keep } = boot;
  S.boot = keep; jset('bb_boot', keep);
  $('#who').textContent = `${boot.user.name} · ${boot.user.role}`;
}
function start(boot) {
  useBoot(boot);
  S.tab = 'register'; S.date = boot.today; S.rep = null;
  dbReset(); C.clear();
  (jget('bb_cache_' + me()) || []).forEach(([d, x]) => DB.days.set(d, x));
  qLoad();
  $('#top').hidden = $('#nav').hidden = false;
  badge();
  go('register');
  sync();
}
/** Quietly checks the server: new day, new months, fresh session. */
async function refreshBoot() {
  if (!S.boot || refreshBoot.busy || Date.now() - (refreshBoot.at || 0) < 60000) return;
  refreshBoot.busy = true;
  try {
    const old = S.boot, b = await api('boot', {}, true);
    refreshBoot.at = Date.now();
    if (!S.boot) return;
    useBoot(b);
    if (b.user.role !== old.user.role || b.today !== old.today) {
      if (S.date === old.today) S.date = b.today;
      go(S.tab);
    } else if (JSON.stringify(b.months) !== JSON.stringify(old.months) && ['register', 'mark', 'month'].includes(S.tab)) go(S.tab);
    if (b.version !== APP_VERSION && !refreshBoot.warned) { refreshBoot.warned = true; if (b.version < MIN_SERVER) toast('The server script is older than the app. Deploy the new Code.gs.', true); }
  } catch (e) { /* offline: keep working from the saved copy */ }
  finally { refreshBoot.busy = false; }
}
const go = guard(async tab => {
  S.tab = tab; document.body.dataset.tab = tab; S.screen++; S.redraw = null; view.innerHTML = '';
  $('#nav').innerHTML = tabs().map(([id, name]) => `<button data-t="${id}" class="${id === tab ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${name}</button>`).join('');
  on('#nav button', el => { S.from = ''; go(el.dataset.t); });
  window.scrollTo(0, 0);
  await PAGES[tab]();
});
/** Moves within a page (day, week, month) without going through the tab bar. */
const nav = fn => guard(async () => { S.screen++; S.redraw = null; await fn(); });

/* ---------- marking ---------- */
const locked = saved => !isAdmin() && (saved === 'S' || saved === 'PH');
const cycle = c => { const list = isAdmin() ? ['', 'O', 'X', 'H', 'S', 'PH'] : ['', 'O', 'X', 'H']; return list[(list.indexOf(c) + 1) % list.length]; };
const HINT = '<p class="muted">Changes save by themselves. The button at the top shows when everything is saved.</p>';

/** Register (to look at) and Mark (to correct) show the same Day, Week and Month views. */
const pageRegister = () => attendance(false), pageMark = () => attendance(true);
async function attendance(edit) {
  const tab = edit ? 'mark' : 'register', mode = S.mode[tab];
  view.innerHTML = `<div class="topbar"><div class="seg">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([m, n]) => `<button data-m="${m}" class="${m === mode ? 'on' : ''}">${n}</button>`).join('')}</div><div id="bar"></div><div id="info"></div></div><div id="body"></div>`;
  const again = nav(() => attendance(edit));
  on('.seg button', el => { S.mode[tab] = el.dataset.m; return again(); });
  if (mode === 'day') return markDay(edit);
  if (mode === 'week') {
    const sun = addDays(S.date, -new Date(S.date + 'T00:00:00Z').getUTCDay());   // calendar week, Sunday to Saturday
    const step = n => () => { S.date = addDays(S.date, n); return again(); };
    $('#bar').innerHTML = `<div class="row between"><button id="wprev">‹ Earlier</button><b>${dmy(sun)} to ${dmy(addDays(sun, 6))}</b><button id="wnext">Later ›</button></div>`;
    on('#wprev', step(-7)); on('#wnext', step(7));
    return grid($('#body'), sun, addDays(sun, 6), edit);
  }
  const months = S.boot.months;
  if (!months.length) { $('#body').innerHTML = '<div class="card">No month tabs found.</div>'; return; }
  let key = S.date.slice(0, 7);
  const open = k => { S.date = k === S.boot.today.slice(0, 7) ? S.boot.today : k + '-01'; };
  if (!months.some(m => m.key === key)) { key = thisMonth(months); open(key); }
  const arrow = (k, sign, label) => `<button data-mv="${k}" aria-label="${label}" ${months.some(m => m.key === k) ? '' : 'disabled'}>${sign}</button>`;
  $('#bar').innerHTML = `<div class="row" style="flex-wrap:nowrap">${arrow(prevMonth(key), '‹', 'Previous month')}<select id="ms" aria-label="Month">${monthOptions(key)}</select>${arrow(nextMonth(key), '›', 'Next month')}${edit && isAdmin() ? '<button id="newm">New month</button>' : ''}</div>`;
  on('#ms', el => { open(el.value); return again(); }, 'change'); on('[data-mv]', el => { open(el.dataset.mv); return again(); }); on('#newm', () => go('month'));
  return grid($('#body'), key + '-01', lastDay(key), edit);
}
const WORD = { O: 'Present', X: 'Leave', H: 'Half day', S: 'Sunday', PH: 'Holiday' };
const LOOK = '<p class="muted">This page is only for viewing. To correct something, use Mark.</p>';

async function markDay(edit) {
  const d = S.date, box = $('#body');
  const render = () => {
    const data = build(d, d), day = data.days[0];
    const marks = data.staff.map(p => shown(d, p.name, p.cells[0]));
    const t = totals(marks);
    const codes = isAdmin() ? ['O', 'X', 'H', 'S', 'PH'] : ['O', 'X', 'H'];
    $('#bar').innerHTML = `<div class="daybar"><div class="row between"><button id="prev" aria-label="Previous day">‹</button>
      <div style="text-align:center"><strong>${dow(d)} ${dmy(d)}</strong>${day.holiday ? `<div class="muted">${esc(day.holiday)}</div>` : ''}</div>
      <button id="next" aria-label="Next day">›</button></div>
      <div class="row" style="flex-wrap:nowrap">${dateInput('jump', d)}<button id="gobtn">Go</button></div></div>`;
    $('#info').innerHTML = day.created && data.staff.length ? `<div class="tiles">${tile(t.present, 'Present', 'cO')}${tile(t.leave, 'Leave', 'cX')}${tile(t.blank, 'Not marked')}</div>` : '';
    box.innerHTML = `
      ${!day.created ? `<div class="card">This month has not been created yet.${isAdmin() ? `<button class="main wide" id="mk">Create ${monthName(d.slice(0, 7))}</button>` : ' Ask the admin to create it.'}</div>` :
        !data.staff.length ? '<div class="card">No staff on the register for this date.</div>' : `
      ${edit ? '<button class="wide" id="all" style="margin:0 0 10px">Mark all blank as present</button>' : ''}
      <div class="card daylist">${data.staff.map((p, i) => `<div class="person"><span class="sl">${i + 1}</span><span class="nm">${nameLink(p.name)}</span><span class="marks">${
        !edit ? `<span class="tag ${marks[i] ? 'c' + marks[i] : 'blank'}">${esc(WORD[marks[i]] || marks[i] || 'Not marked')}</span>` : locked(p.cells[0]) ? `<button class="c${p.cells[0]}" disabled>${p.cells[0]}</button>` :
        codes.map(c => `<button data-i="${i}" data-c="${c}" aria-pressed="${marks[i] === c}" class="${marks[i] === c ? 'c' + c + qState(d, p.name) : ''}">${c}</button>`).join('')}</span></div>`).join('')}</div>
      <p class="muted">${HALF_NOTE}${edit ? '<br>O present · X leave · H half day · S Sunday · PH holiday. Tap a selected mark again to clear it.' : ''}</p>${edit ? HINT : LOOK}`}`;
    const move = n => { S.date = n; return nav(() => markDay(edit))(); };
    on('#prev', () => move(addDays(d, -1)));
    on('#next', () => move(addDays(d, 1)));
    on('#gobtn', () => move(readDate('jump')));
    on('#jump', () => move(readDate('jump')), 'pick');
    on('#jump', (el, e) => { if (e.key === 'Enter') return move(readDate('jump')); }, 'keydown');
    on('#mk', () => makeMonth(d.slice(0, 7), nav(() => markDay(edit))));
    on('.marks button[data-i]', el => {
      const p = data.staff[el.dataset.i], now = shown(d, p.name, p.cells[0]);
      change(d, p.name, p.cells[0], now === el.dataset.c ? '' : el.dataset.c); render();
    });
    on('#all', () => { data.staff.forEach(p => { if (shown(d, p.name, p.cells[0]) === '' && !locked(p.cells[0])) change(d, p.name, p.cells[0], 'O'); }); render(); });
  };
  await loadRange(d, d, box, render);
}

/** Table for the week and month views. */
async function grid(box, from, to, edit) {
  const render = () => {
    const data = build(from, to);
    const old = box.querySelector('.scroll'), pos = old ? [old.scrollLeft, old.scrollTop] : [0, 0];
    const week = data.days.length <= 7;
    const info = week ? null : monthInfo(data.days.map(x => x.date), j => data.staff.map(p => p.cells[j]), Object.fromEntries(data.days.filter(x => x.holiday).map(x => [x.date, x.holiday])));
    $('#info').innerHTML = info ? monthTiles(info) : '';
    box.innerHTML = `${data.days.some(x => !x.created) ? '<p class="card">Some dates belong to a month that has not been created yet.</p>' : ''}
    <div class="scroll"><table class="att ${week ? 'wk' : 'mo'}"><thead><tr><th class="name"><span class="sl">Sl</span>Staff</th>${data.days.map(x => `<th class="${x.date === S.boot.today ? 'now' : ''}" title="${esc(x.holiday)}">${week ? x.date.slice(8) + '-' + x.date.slice(5, 7) : x.date.slice(8)}<br><span class="muted">${dow(x.date)}</span></th>`).join('')}<th class="sum">Present</th><th class="sum">Leave</th></tr></thead>
    <tbody>${data.staff.map((p, i) => {
      const marks = p.cells.map((c, j) => c === null ? null : shown(data.days[j].date, p.name, c)), t = totals(marks);
      return `<tr><td class="name"><span class="sl">${i + 1}</span>${nameLink(p.name)}</td>${p.cells.map((c, j) => {
        if (c === null) return '<td class="muted">–</td>';
        const dt = data.days[j].date, m = marks[j];
        if (!edit) return `<td class="cell"><span class="mk ${m ? 'c' + esc(m) : ''}" title="${esc(p.name)} ${dmy(dt)} ${WORD[m] || 'not marked'}">${esc(m)}</span></td>`;
        return `<td class="cell"><button data-i="${i}" data-j="${j}" aria-label="${esc(p.name)} ${dmy(dt)} ${m || 'blank'}" class="${m ? 'c' + m : ''}${qState(dt, p.name)}" ${locked(c) ? 'disabled' : ''}>${esc(m)}</button></td>`;
      }).join('')}<td><b>${t.present}</b></td><td><b>${t.leave}</b></td></tr>`;
    }).join('')}</tbody></table></div><p class="muted">${HALF_NOTE}<br>O present · X leave · H half day · S Sunday · PH holiday.${edit ? ' Tap a box to change it.' : ''}</p>${edit ? HINT : LOOK}`;
    const s = box.querySelector('.scroll'); 
    const th = s.querySelector('thead th.now');                   // first time: today in sight
    s.scrollLeft = old ? pos[0] : th ? Math.max(0, th.offsetLeft + th.offsetWidth - s.clientWidth) : 0; s.scrollTop = pos[1];
    on('td.cell button', el => {
      const p = data.staff[el.dataset.i], saved = p.cells[el.dataset.j], dt = data.days[el.dataset.j].date;
      change(dt, p.name, saved, cycle(shown(dt, p.name, saved))); render();
    });
  };
  await loadRange(from, to, box, render);
}

/** The current month, or the latest one before it (next month's tab may already exist). */
const thisMonth = list => { const past = list.filter(m => m.key <= S.boot.today.slice(0, 7)); return (past.length ? past[past.length - 1] : list[0]).key; };
const monthOptions = sel => S.boot.months.map(m => `<option value="${m.key}" ${m.key === sel ? 'selected' : ''}>${monthName(m.key)}</option>`).join('');

/* ---------- months ---------- */
async function makeMonth(k, after) {
  if (!confirm(`Create the ${monthName(k)} register?`)) return;
  const r = await api('createMonth', { key: k });
  useBoot(r.boot); forgetMonth(k); C.clear(); toast(`Created tab ${r.tab}`); await after();
}
async function pageMonth() {
  const have = new Set(S.boot.months.map(m => m.key));
  const cur = S.boot.today.slice(0, 7), choices = [];
  let k = cur;
  for (let i = 0; i < 13; i++) { if (!have.has(k)) choices.push(k); k = nextMonth(k); }
  view.innerHTML = `<h2>Create a new month</h2><div class="card">${choices.length ? `<label for="nk">Month</label><select id="nk">${choices.map(c => `<option value="${c}">${monthName(c)}</option>`).join('')}</select>
    <button class="main wide" id="make">Create month</button><p class="muted">Dates, weekdays, Sundays, holidays, current staff and totals are filled in.</p>` : 'This month and the next are already created.'}</div>
    <h3>Months in the sheet</h3><div class="card">${S.boot.months.slice().reverse().map(m => `<div class="person"><span class="nm">${monthName(m.key)}</span><span class="muted">${esc(m.tab)}</span></div>`).join('')}</div>`;
  on('#make', () => makeMonth($('#nk').value, nav(pageMonth)));
}

/* ---------- staff ---------- */
async function pageStaff() {
  const admin = isAdmin();
  view.innerHTML = `<h2>Staff</h2><div id="sl"></div><p class="muted">Add new people on the office phone: Add person takes the name, joining date and face together.</p>
    <details class="card" id="addbox" ${S.addOpen ? 'open' : ''}><summary>Add a name without a face</summary><form id="af"><label for="sn">Name</label><input id="sn" maxlength="40" autocapitalize="characters" required>
    <label for="sj">Joining date</label>${dateInput('sj', S.boot.today)}<button class="main wide">Add staff</button></form></details>`;
  if (S.addOpen) { S.addOpen = false; $('#addbox').scrollIntoView(); }
  on('#af', async (el, e) => {
    e.preventDefault();
    const r = await api('addStaff', { name: $('#sn').value, joined: readDate('sj') });
    dataChanged(); toast(`${r.name} added`); await nav(pageStaff)();
  }, 'submit');
  if (!admin) return;
  const box = $('#sl');
  const render = list => {
    box.innerHTML = staffTables(list);
    const done = (l, msg) => { dataChanged(); C.set('staffList', { d: l, at: Date.now() }); render(l); toast(msg); };
    on('[data-rm]', async el => { const l = await leaveOrRejoin(list[el.dataset.rm]); if (l) render(l); });
    on('[data-fx]', async el => {
      const p = list[el.dataset.fx];
      if (!confirm(`Delete the saved face of ${p.name}? It can be added again on the scan phone.`)) return;
      done(await api('deleteFace', { name: p.name }), `Face of ${p.name} deleted`);
    });
    on('[data-re]', async el => { const l = await leaveOrRejoin(list[el.dataset.re]); if (l) render(l); });
  };
  await cached('staffList', box, render);
}
function staffTables(list) {
  const today = S.boot.today;
  const line = (p, i) => `<div class="person"><span><span class="nm">${nameLink(p.name)}</span><div class="muted">Joined ${dmy(p.joined) || '–'}${p.left ? ' · Last day ' + dmy(p.left) : ''} · ${p.face ? 'Face added' : '<b>No face yet</b>'}</div></span>
    ${p.face ? `<button class="small" data-fx="${i}">Delete face</button>` : ''}${p.left ? `<button class="small" data-re="${i}">Rejoin</button>` : `<button class="small warn" data-rm="${i}">Remove</button>`}</div>`;
  const now = list.map((p, i) => (!p.left || p.left >= today) ? line(p, i) : '').join('');
  const gone = list.map((p, i) => (p.left && p.left < today) ? line(p, i) : '').join('');
  return `<h3>Current staff</h3><div class="card plist">${now || 'None'}</div><h3>Left</h3><div class="card plist">${gone || 'None'}</div><p class="muted">Removing keeps all past attendance.</p>`;
}

/** A click on a name anywhere opens that person's calendar. */
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-person]'); if (!b || !S.boot) return;
  if (S.tab !== 'reports' || !S.rep || S.rep.type !== 'staff') S.from = S.tab === 'reports' ? 'rep:' + S.rep.type : S.tab;
  const month = S.tab === 'register' || S.tab === 'mark' ? S.date.slice(0, 7) : S.rep ? S.rep.month : '';
  S.rep = { type: 'staff', month, person: b.dataset.person };
  go('reports');
});
/** Asks for a date and removes or rejoins a person. Returns the new staff list, or null. */
async function leaveOrRejoin(p) {
  const v = prompt(p.left ? `Rejoining date of ${p.name} (DD-MM-YYYY)` : `Last working date of ${p.name} (DD-MM-YYYY)`, dmy(S.boot.today));
  if (v === null) return null;
  if (!iso(v)) throw new Error('Enter the date as DD-MM-YYYY');
  const l = p.left ? await api('rejoinStaff', { name: p.name, date: iso(v) }) : await api('removeStaff', { name: p.name, lastDate: iso(v) });
  dataChanged(); C.set('staffList', { d: l, at: Date.now() });
  toast(p.left ? `${p.name} rejoined` : `${p.name} removed after ${dmy(iso(v))}`);
  return l;
}

/* ---------- reports ---------- */
function download(name, rows) {
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const blob = new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function pageReports() {
  await cached('report', view, data => {
    if (!data.length) { view.innerHTML = '<div class="card">No month tabs found.</div>'; return; }
    const names = [...new Set(data.flatMap(m => m.staff.map(p => p.name)))].sort(), today = S.boot.today;
    const R = S.rep = S.rep || { type: 'month', month: '', person: '' };
    if (!data.some(m => m.key === R.month)) R.month = thisMonth(data);
    if (!names.includes(R.person)) R.person = names[0];
    const infos = new Map(data.map(m => [m.key, monthInfo(m.days, j => m.staff.map(p => p.marks[j]), Object.fromEntries((m.holidays || []).map(h => [h.date, h.name])))]));
    const marksOf = (m, p) => p.marks.map((c, i) => c === null ? null : shown(m.days[i], p.name, c));       // with changes still being saved
    let table;
    const draw = () => {
      const m = data.find(x => x.key === R.month), info = infos.get(R.month);
      let top = '';
      if (R.type === 'month') {
        table = { title: `Attendance summary ${monthName(R.month)}`, file: `attendance-${R.month}.csv`, head: ['Staff', 'Working days', 'Present', 'Leave', 'Half days', 'Not marked'],
          rows: m.staff.map(p => { const t = personInfo(m.days, marksOf(m, p), info.off, today); return [p.name, t.working, t.present, t.leave, t.half, t.blank]; }),
          foot: [[], ['Total days', info.total], ['Working days', info.working], ['Sundays', info.sundays.length], ['Holidays', info.holidays.length], ...info.holidays.map(h => ['Holiday ' + dmy(h.date), h.name])],
          full: [['Staff', ...m.days.map(dmy), 'Present', 'Leave'], ...m.staff.map(p => { const k = marksOf(m, p), t = totals(k); return [p.name, ...k.map(x => x === null ? '-' : x), t.present, t.leave]; })] };
        top = monthTiles(info);
      } else if (R.type === 'year') {
        table = { title: 'Leave days by month', file: 'leave-by-month.csv', head: ['Staff', ...data.map(x => monthName(x.key).slice(0, 3) + ' ' + x.key.slice(2, 4)), 'Total leave'],
          rows: names.map(n => { const v = data.map(x => { const p = x.staff.find(y => y.name === n); return p && p.marks.some(Boolean) ? totals(marksOf(x, p)).leave : '–'; }); return [n, ...v, v.reduce((a, b) => a + (+b || 0), 0)]; }) };
      } else {
        table = { title: `Attendance of ${R.person}`, file: 'attendance-staff.csv', head: ['Month', 'Working days', 'Present', 'Leave', 'Half days', 'Not marked', 'Leave dates', 'Half days on'],
          rows: data.map(x => { const p = x.staff.find(y => y.name === R.person); if (!p || !p.marks.some(Boolean)) return null;
            const k = marksOf(x, p), t = personInfo(x.days, k, infos.get(x.key).off, today), dates = c => x.days.filter((d, i) => k[i] === c).map(d => d.slice(8)).join(', ');
            return [monthName(x.key), t.working, t.present, t.leave, t.half, t.blank, dates('X'), dates('H')]; }).filter(Boolean) };
        top = personCalendar(m, info, R.person, marksOf);
      }
      const link = R.type !== 'staff';
      view.innerHTML = `<div class="noprint rtop">${S.from && R.type === 'staff' ? '<button id="rback" class="small">‹ Back</button>' : ''}<h2>Reports</h2><div class="seg">${[['month', 'Month'], ['year', 'All months'], ['staff', 'One person']].map(([i, n]) => `<button data-r="${i}" class="${R.type === i ? 'on' : ''}">${n}</button>`).join('')}</div>
        ${R.type === 'staff' ? `<select id="rp" aria-label="Staff">${names.map(n => `<option ${n === R.person ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select><div id="pinfo"></div>` : ''}
        ${R.type !== 'year' ? `<div class="row" style="flex-wrap:nowrap;margin-top:8px"><button data-mv="${prevMonth(R.month)}" aria-label="Previous month" ${data.some(x => x.key === prevMonth(R.month)) ? '' : 'disabled'}>‹</button><select id="rm" aria-label="Month">${data.map(x => `<option value="${x.key}" ${x.key === R.month ? 'selected' : ''}>${monthName(x.key)}</option>`).join('')}</select><button data-mv="${nextMonth(R.month)}" aria-label="Next month" ${data.some(x => x.key === nextMonth(R.month)) ? '' : 'disabled'}>›</button></div>` : ''}
        <div class="row" style="margin:10px 0"><button id="csv">Download for Excel</button>${R.type === 'month' ? '<button id="reg">Download day-wise</button>' : ''}<button id="pr">Print</button>${R.type === 'staff' && isAdmin() ? '<button id="addnew">Add person</button>' : ''}</div>
        ${unsynced() ? `<p class="muted">${unsynced()} changes are still being saved.</p>` : ''}</div>
        <h3><span>${esc(S.boot.company)}</span><br>${esc(table.title)}</h3><div class="${R.type === 'staff' ? 'two' : ''}"><div>${top}</div><div>
        ${R.type === 'staff' ? '<h3>All months</h3>' : ''}<div class="scroll"><table><thead><tr>${table.head.map((h, i) => `<th class="${i ? '' : 'name'}">${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${table.rows.map(r => `<tr>${r.map((v, i) => `<td class="${i ? '' : 'name'}">${!i && link ? nameLink(v) : esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <p class="muted">${HALF_NOTE}</p>${link ? '<p class="muted noprint">Click a name to see that person\'s calendar.</p>' : ''}</div></div>`;
      on('#rback', () => { const f = S.from; S.from = ''; if (f.startsWith('rep:')) { R.type = f.slice(4); draw(); } else return go(f); });
      on('[data-r]', el => { R.type = el.dataset.r; S.from = ''; draw(); });
      on('#rm', el => { R.month = el.value; draw(); }, 'change');
      on('[data-mv]', el => { R.month = el.dataset.mv; draw(); });
      on('#rp', el => { R.person = el.value; draw(); }, 'change');
      on('[data-open]', el => { S.date = el.dataset.open; S.mode.mark = 'day'; S.from = ''; return go('mark'); });
      on('#csv', () => download(table.file, [table.head, ...table.rows, ...(table.foot || []), [], [HALF_NOTE]]));
      on('#reg', () => download(`register-${R.month}.csv`, [...table.full, [], [HALF_NOTE]]));
      on('#pr', () => window.print());
      on('#addnew', () => { S.addOpen = true; return go('staff'); });
      if (R.type === 'staff' && isAdmin()) personStaff(R.person);
    };
    draw();
  });
}
/** One person's month as a Sunday to Saturday calendar, with the overview above it. */
function personCalendar(m, info, name, marksOf) {
  const p = m.staff.find(x => x.name === name);
  if (!p) return `<div class="card">${esc(name)} is not on the ${monthName(m.key)} register.</div>`;
  const k = marksOf(m, p), t = personInfo(m.days, k, info.off, S.boot.today), done = t.present + t.leave;
  return `<h3>${monthName(m.key)}</h3><div class="tiles">${tile(t.working, 'Working days')}${tile(t.present, 'Present', 'cO')}${tile(t.leave, 'Leave', 'cX')}${tile(t.half, 'Half days', 'cH')}${tile(t.holidays, 'Holidays', 'cPH')}${tile(t.blank, 'Not marked')}${tile(done ? Math.round(t.present / done * 100) + '%' : '–', 'Attendance')}</div>
    <div class="calg month">${calGrid(m.key, d => { const c = k[+d.slice(8) - 1];
      return `<button data-open="${d}" class="${c ? 'c' + c : ''}${d === S.boot.today ? ' now' : ''}" ${c === null ? 'disabled' : ''} aria-label="${dmy(d)} ${c === null ? 'not on the register' : WORD[c] || 'not marked'}"><i>${+d.slice(8)}</i><strong>${c === null ? '' : esc(c)}</strong><small>${c === null ? '' : WORD[c] || ''}</small></button>`; })}</div>
    <p class="muted noprint">Click a day to open it in Mark.</p>`;
}
/** Joining details with Remove or Rejoin, for the admin. */
async function personStaff(name) {
  const draw = list => {
    const box = $('#pinfo'), p = list.find(x => x.name === name);
    if (!box || !p || S.rep.person !== name) return;
    box.innerHTML = `<div class="card row between" style="margin:8px 0 0"><span class="muted">Joined ${dmy(p.joined) || '–'}${p.left ? ` · Last day ${dmy(p.left)}` : ''} · ${p.face ? 'Face added' : 'No face yet'}</span><button class="small ${p.left ? '' : 'warn'}" id="plr">${p.left ? 'Rejoin' : 'Remove'}</button></div>`;
    on('#plr', async () => { if (await leaveOrRejoin(p)) await go('reports'); });
  };
  await cached('staffList', null, draw).catch(() => {});
}

/* ---------- more / account ---------- */
async function pageMore() {
  const admin = isAdmin();
  view.innerHTML = `${admin ? `<h2>Manage</h2><div class="card row"><button data-s="month">New month</button><button data-s="hol">Holidays</button><button data-s="users">Users</button><button data-s="log">Change log</button><button data-s="scans">Face scans</button><button data-s="phones">Scan phones</button></div><div id="sub"></div>` : ''}
    <h3>My account</h3>${admin ? `<form class="card" id="pf"><label for="op">Current PIN</label><input id="op" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password">
    <label for="np">New PIN (6 digits)</label><input id="np" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"><button class="wide">Change PIN</button></form>` : '<div class="card">To change your PIN, ask the admin.</div>'}
    <button class="wide" id="slist">Sync list</button>
    ${installButton()}<button class="wide warn" id="out">Log out</button><p class="muted">Version ${APP_VERSION} · server ${esc(S.boot.version)}</p>`;
  on('[data-s]', el => ['month', 'scans'].includes(el.dataset.s) ? go(el.dataset.s) : nav(SUB[el.dataset.s])());
  on('#pf', async (el, e) => {
    e.preventDefault();
    const r = await api('changePin', { oldPin: $('#op').value, newPin: $('#np').value });
    setToken(r.token); el.reset(); toast('PIN changed');
  }, 'submit');
  on('#slist', () => syncList());
  on('#out', () => logout(false));
  bindInstall();
}
/** Face scans, newest first: when, how close the match was, and what happened. */
async function pageScans() {
  view.innerHTML = '<div id="sc"></div>';
  await cached('scanLog', $('#sc'), rows => {
    const days = [...new Set(rows.map(r => r.date))].sort().reverse();
    if (S.scanDay && !days.includes(S.scanDay)) S.scanDay = '';
    const list = rows.filter(r => !S.scanDay || r.date === S.scanDay);
    const head = ['Date', 'Time', 'Staff', 'Match', 'Phone', 'Result'];
    const how = d => d === '' ? '' : d <= 0.35 ? 'Very close' : d <= 0.43 ? 'Close' : 'Weak, please check';
    $('#sc').innerHTML = `<h2>Face scans</h2><div class="row" style="flex-wrap:nowrap;margin-bottom:8px"><select id="sd" aria-label="Date"><option value="">All dates</option>${days.map(d => `<option value="${d}" ${d === S.scanDay ? 'selected' : ''}>${dmy(d)}</option>`).join('')}</select><button id="scsv">Download</button></div>
      <p class="muted">Latest 300 scans. A "weak" match may be the wrong person.</p>
      <div class="scroll"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${list.map(r => `<tr><td>${dmy(r.date)}</td><td>${esc(r.time)}</td><td>${esc(r.name)}</td><td>${how(r.dist)}</td><td>${esc(r.phone)}</td><td>${esc(r.result)}</td></tr>`).join('') || '<tr><td colspan="6">No scans yet.</td></tr>'}</tbody></table></div>`;
    on('#sd', el => { S.scanDay = el.value; return nav(pageScans)(); }, 'change');
    on('#scsv', () => download('face-scans.csv', [head, ...list.map(r => [dmy(r.date), r.time, r.name, how(r.dist), r.phone, r.result])]));
  });
}
const SUB = {
  async phones() {
    const box = $('#sub');
    const render = list => {
      box.innerHTML = `<h3>Scan phones</h3><div class="card">${list.map((p, i) => `<div class="person"><span><span class="nm">${esc(p.name)}</span><div class="muted">Set up ${esc(p.at)} by ${esc(p.by)}${p.active ? '' : ' · stopped'}</div></span>${p.active ? `<button class="small warn" data-stop="${i}">Stop</button>` : ''}</div>`).join('') || 'No scan phone yet. Install the Android app and set it up with your PIN.'}</div>
        <button class="wide" id="here">Use this device as a scan phone</button><p class="muted">For testing in a browser with a camera. The register is hidden on this device until you stop it under Phone settings.</p>`;
      on('[data-stop]', async el => {
        const p = list[el.dataset.stop];
        if (!confirm(`Stop ${p.name}? Scans still waiting on it are sent only after it is set up again.`)) return;
        const l = await api('stopStation', { id: p.id }); C.set('stations', { d: l, at: Date.now() }); render(l);
      });
      on('#here', async () => {
        if (unsynced()) throw new Error('Wait until all marks are saved first');
        const name = prompt('Name for this scan phone', 'Test phone'); if (!name) return;
        const r = await api('makeStation', { name }); store.set('bb_station', r.token); location.reload();
      });
    };
    await cached('stations', box, render);
  },
  async hol() {
    const box = $('#sub');
    const render = list => {
      box.innerHTML = `<h3>Holidays</h3><form class="card" id="hf"><label for="hd">Date</label>${dateInput('hd', '')}<label for="hn">Name</label><input id="hn" maxlength="60" required><button class="main wide">Add holiday</button></form>
        <div class="card">${list.map(h => `<div class="person"><span><span class="nm">${dmy(h.date)}</span><div class="muted">${esc(h.name)}</div></span><button class="small warn" data-d="${h.date}">Delete</button></div>`).join('') || 'No holidays added.'}</div>`;
      const done = l => { dataChanged(); C.set('holidays', { d: l, at: Date.now() }); render(l); };
      on('#hf', async (el, e) => { e.preventDefault(); const r = await api('addHoliday', { date: readDate('hd'), name: $('#hn').value }); done(r.list); toast(`Holiday added; ${r.filled} blank entries marked PH`); }, 'submit');
      on('[data-d]', async el => { if (!confirm(`Delete the holiday on ${dmy(el.dataset.d)}?`)) return; done((await api('removeHoliday', { date: el.dataset.d })).list); });
    };
    await cached('holidays', box, render);
  },
  async users() {
    const box = $('#sub');
    const render = list => {
      box.innerHTML = `<h3>Users</h3><form class="card" id="uf"><label for="nu">Username</label><input id="nu" autocapitalize="none" autocomplete="off" required><label for="nn">Name</label><input id="nn" maxlength="40" required>
        <label for="nr">Access</label><select id="nr"><option value="management">Management (marks and reports)</option><option value="admin">Admin</option></select><label for="npn" id="npl">PIN (5 digits)</label><input id="npn" inputmode="numeric" maxlength="5" autocomplete="off" required><button class="main wide">Add user</button></form>
        <div class="card">${list.map((u, i) => `<div class="person"><span><span class="nm">${esc(u.name)}</span><div class="muted">${esc(u.username)} · ${esc(u.role)}${u.active ? '' : ' · disabled'}</div></span>
        <span class="marks"><button class="small" data-p="${i}">Reset PIN</button>${u.username === me() ? '' : `<button class="small" data-a="${i}">${u.active ? 'Disable' : 'Enable'}</button>`}</span></div>`).join('')}</div>`;
      const done = l => { C.set('users', { d: l, at: Date.now() }); render(l); };
      on('#nr', el => {
        const n = el.value === 'admin' ? 6 : 5;
        $('#npl').textContent = `PIN (${n} digits)`; $('#npn').maxLength = n; $('#npn').value = $('#npn').value.slice(0, n);
      }, 'change');
      on('#uf', async (el, e) => { e.preventDefault(); done(await api('addUser', { username: $('#nu').value, name: $('#nn').value, role: $('#nr').value, pin: $('#npn').value })); toast('User added'); }, 'submit');
      on('[data-p]', async el => { const u = list[el.dataset.p], pin = prompt(`New ${u.role === 'admin' ? 6 : 5} digit PIN for ${u.username}`); if (pin === null) return; const r = await api('resetPin', { username: u.username, pin }); if (r.token) setToken(r.token); done(r.users); toast('PIN reset'); });
      on('[data-a]', async el => { const u = list[el.dataset.a]; done(await api('setActive', { username: u.username, active: !u.active })); });
    };
    await cached('users', box, render);
  },
  async log() {
    const box = $('#sub');
    await cached('log', box, rows => {
      box.innerHTML = `<h3>Change log (latest 200)</h3><div class="scroll"><table><thead><tr>${['Time', 'User', 'Action', 'Date', 'Staff', 'Old', 'New'].map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    });
  }
};
const PAGES = { mark: pageMark, register: pageRegister, staff: pageStaff, month: pageMonth, reports: pageReports, scans: pageScans, more: pageMore };

/* ---------- install as app ---------- */
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
function installButton() { return standalone() ? '' : '<button class="wide install">Install app on this phone</button>'; }
function bindInstall() {
  document.querySelectorAll('.install').forEach(b => b.onclick = async () => {
    if (S.install) { S.install.prompt(); await S.install.userChoice; S.install = null; return; }
    alert(/iPhone|iPad/.test(navigator.userAgent) ? 'In Safari, tap the Share button, then "Add to Home Screen".' : 'Open the browser menu and choose "Install app" or "Add to Home screen".');
  });
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.install = e; });
// Waiting changes are kept on the phone, but warn before closing so they can be sent first.
window.addEventListener('beforeunload', e => { if (Q.ops.some(o => o.state === 'wait' || o.state === 'send')) { sync(); e.preventDefault(); e.returnValue = ''; } });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(guard(async () => {
  if (phone() || store.get('bb_station')) return startStation();
  if (!S.token) return showLogin();
  const saved = jget('bb_boot');
  if (saved && saved.user) { start(saved); refreshBoot(); return; }   // open at once from the saved copy
  try { start(await api('boot')); }
  catch (e) { if (S.token) { view.innerHTML = '<div class="card">Could not connect.<button class="main wide" onclick="location.reload()">Try again</button></div>'; } throw e; }
}))();
