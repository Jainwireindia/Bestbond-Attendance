'use strict';
const APP_VERSION = '1.0.0';
const $ = s => document.querySelector(s);
const view = $('#view');
const store = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} }
};
const S = { token: store.get('bb_token'), boot: null, tab: 'mark', mode: 'day', date: '', month: '', pending: new Map(), install: null };

/* ---------- helpers ---------- */
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dmy = iso => iso ? `${iso.slice(8)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '';
function iso(text) {
  const x = String(text).trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (!x) return '';
  const t = new Date(Date.UTC(+x[3], x[2] - 1, +x[1]));
  return t.getUTCDate() === +x[1] && t.getUTCMonth() === x[2] - 1 ? t.toISOString().slice(0, 10) : '';
}
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dow = d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T00:00:00Z').getUTCDay()];
const lastDay = k => new Date(Date.UTC(+k.slice(0, 4), +k.slice(5), 0)).toISOString().slice(0, 10);
const monthName = k => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+k.slice(5) - 1] + ' ' + k.slice(0, 4);
const isAdmin = () => S.boot && S.boot.user.role === 'admin';
const apiUrl = () => (window.APP_CONFIG && window.APP_CONFIG.API_URL) || store.get('bb_api');
const count = (marks, c) => marks.filter(m => m === c).length;
const totals = marks => { const h = count(marks, 'H'); return { present: count(marks, 'O') + h / 2, leave: count(marks, 'X') + h / 2, half: h, blank: count(marks, '') }; };

function toast(msg, bad) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.className = '', bad ? 6000 : 3000);
}
let busy = 0;
async function api(action, data = {}) {
  $('#busy').hidden = !(++busy);
  try {
    let json;
    try {
      // text/plain avoids a CORS preflight, which Apps Script cannot answer
      const res = await fetch(apiUrl(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...data, action, token: S.token }) });
      json = await res.json();
    } catch (e) { throw new Error(navigator.onLine ? 'Could not reach the server. Check the web app link.' : 'You are offline. Connect to the internet and try again.'); }
    if (!json.ok) { if (json.auth) logout(); throw new Error(json.error); }
    return json.data;
  } finally { $('#busy').hidden = !(--busy); }
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

function dateInput(id, value) { return `<input id="${id}" class="date" inputmode="numeric" maxlength="10" placeholder="DD-MM-YYYY" value="${dmy(value)}" autocomplete="off">`; }
document.addEventListener('input', e => {
  if (!e.target.classList.contains('date') || (e.inputType || '').startsWith('delete')) return;
  const d = e.target.value.replace(/\D/g, '').slice(0, 8);
  e.target.value = [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('-') + (d.length === 2 || d.length === 4 ? '-' : '');
});
const readDate = id => { const v = iso($('#' + id).value); if (!v) throw new Error('Enter the date as DD-MM-YYYY'); return v; };
const on = (sel, fn, ev = 'click') => document.querySelectorAll(sel).forEach(el => el.addEventListener(ev, guard(e => fn(el, e))));

/* ---------- login and shell ---------- */
function logout() {
  S.token = ''; S.boot = null; S.pending.clear(); store.set('bb_token', ''); showLogin();
}
function showLogin() {
  $('#top').hidden = $('#nav').hidden = true; removeSaveBar();
  view.innerHTML = `<div class="login"><img src="icons/logo.svg" alt="BB Attendance logo" width="96" height="96"><h2>BB Attendance</h2>
  <form class="card" id="lf">${apiUrl() ? '' : `<label for="url">Web app link (first time only)</label><input id="url" placeholder="https://script.google.com/macros/s/…/exec" required>`}
  <label for="un">Username</label><input id="un" autocomplete="username" autocapitalize="none" required>
  <label for="pin">PIN</label><input id="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password" required>
  <button class="main wide">Log in</button></form>${installButton()}<p class="muted">Version ${APP_VERSION}</p></div>`;
  bindInstall();
  on('#lf', async (el, e) => {
    e.preventDefault();
    if ($('#url')) {
      const u = $('#url').value.trim();
      if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(u)) throw new Error('The link must start with https://script.google.com and end with /exec');
      store.set('bb_api', u);
    }
    try {
      const r = await api('login', { username: $('#un').value, pin: $('#pin').value });
      S.token = r.token; store.set('bb_token', r.token); start(r.boot);
    } catch (err) { if (!window.APP_CONFIG.API_URL && /reach the server/.test(err.message)) { store.set('bb_api', ''); showLogin(); } throw err; }
  }, 'submit');
}

const ICONS = {
  mark: '<path d="M9 11l3 3 8-8M20 12v7a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1h9"/>',
  register: '<path d="M4 5h16v14H4zM4 10h16M10 10v9"/>',
  staff: '<path d="M15 19v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1M9 10a3.5 3.5 0 100-7 3.5 3.5 0 000 7M19 8v6M16 11h6"/>',
  month: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M12 13v4M10 15h4"/>',
  reports: '<path d="M4 20h16M7 17v-6M12 17V5M17 17v-9"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>'
};
function tabs() {
  return isAdmin() ? [['mark', 'Mark'], ['register', 'Register'], ['staff', 'Staff'], ['reports', 'Reports'], ['more', 'More']]
    : [['mark', 'Mark'], ['staff', 'Add staff'], ['month', 'New month'], ['more', 'Account']];
}
function start(boot) {
  S.boot = boot; S.tab = 'mark'; S.mode = 'day'; S.date = boot.today; S.month = '';
  $('#top').hidden = $('#nav').hidden = false;
  $('#who').textContent = `${boot.user.name} · ${boot.user.role}`;
  go('mark');
}
function leaveOk() {
  if (!S.pending.size) return true;
  if (!confirm('Discard unsaved changes?')) return false;
  S.pending.clear(); return true;
}
const go = guard(async tab => {
  S.tab = tab; removeSaveBar(); view.innerHTML = '';
  $('#nav').innerHTML = tabs().map(([id, name]) => `<button data-t="${id}" class="${id === tab ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${name}</button>`).join('');
  on('#nav button', el => { if (leaveOk()) go(el.dataset.t); });
  await PAGES[tab]();
  window.scrollTo(0, 0);
});

/* ---------- marking ---------- */
const key = (d, n) => d + '|' + n;
const current = (d, n, saved) => S.pending.has(key(d, n)) ? S.pending.get(key(d, n)).code : saved;
function setMark(d, n, saved, code) {
  if (code === saved) S.pending.delete(key(d, n)); else S.pending.set(key(d, n), { date: d, name: n, code });
}
const locked = saved => !isAdmin() && (saved === 'S' || saved === 'PH');
const cycle = c => { const list = isAdmin() ? ['', 'O', 'X', 'H', 'S', 'PH'] : ['', 'O', 'X', 'H']; return list[(list.indexOf(c) + 1) % list.length]; };

function removeSaveBar() { const b = $('#savebar'); if (b) b.remove(); }
function saveBar(redraw, reload) {
  removeSaveBar();
  if (!S.pending.size) return;
  document.body.insertAdjacentHTML('beforeend', `<div id="savebar"><div><button id="undo">Undo</button><button class="main" id="save">Save attendance (${S.pending.size})</button></div></div>`);
  $('#undo').onclick = () => { S.pending.clear(); redraw(); };
  $('#save').onclick = guard(async () => {
    const r = await api('save', { changes: [...S.pending.values()] });
    S.pending.clear(); removeSaveBar(); await reload(); toast(`Saved ${r.saved} ${r.saved === 1 ? 'entry' : 'entries'}`);
  });
}

async function pageMark() {
  const b = S.boot;
  view.innerHTML = `<div class="seg"><button data-m="day" class="${S.mode === 'day' ? 'on' : ''}">Day</button><button data-m="week" class="${S.mode === 'week' ? 'on' : ''}">Week</button></div><div id="body"></div>`;
  on('.seg button', async el => { if (leaveOk()) { S.mode = el.dataset.m; removeSaveBar(); await pageMark(); } });
  if (S.mode === 'day') return markDay();
  const end = isAdmin() ? S.date : b.today;
  return grid($('#body'), addDays(end, -6), end, isAdmin());
}

async function markDay() {
  const b = S.boot, d = S.date;
  const data = await api('range', { from: d, to: d });
  const day = data.days[0];
  const draw = () => {
    const marks = data.staff.map(p => current(d, p.name, p.cells[0]));
    const t = totals(marks);
    const codes = isAdmin() ? ['O', 'X', 'H', 'S', 'PH'] : ['O', 'X', 'H'];
    $('#body').innerHTML = `<div class="card">
      <div class="row between"><button id="prev" aria-label="Previous day" ${!isAdmin() && d <= b.weekStart ? 'disabled' : ''}>‹</button>
      <div style="text-align:center"><strong>${dow(d)} ${dmy(d)}</strong>${day.holiday ? `<div class="muted">${esc(day.holiday)}</div>` : ''}</div>
      <button id="next" aria-label="Next day" ${!isAdmin() && d >= b.today ? 'disabled' : ''}>›</button></div>
      ${isAdmin() ? `<div class="row" style="margin-top:10px;flex-wrap:nowrap">${dateInput('jump', d)}<button id="gobtn">Go</button></div>` : ''}</div>
      ${!day.created ? `<div class="card">This month has not been created yet.<button class="main wide" id="mk">Create ${monthName(d.slice(0, 7))}</button></div>` :
        !data.staff.length ? '<div class="card">No staff on the register for this date.</div>' : `
      <button class="wide" id="all" style="margin:0 0 10px">Mark all blank as present</button>
      <div class="card">${data.staff.map((p, i) => `<div class="person"><span class="nm">${esc(p.name)}</span><span class="marks">${
        locked(p.cells[0]) ? `<button class="c${p.cells[0]}" disabled>${p.cells[0]}</button>` :
        codes.map(c => `<button data-i="${i}" data-c="${c}" aria-pressed="${marks[i] === c}" class="${marks[i] === c ? 'c' + c + (S.pending.has(key(d, p.name)) ? ' dirty' : '') : ''}">${c}</button>`).join('')}</span></div>`).join('')}</div>
      <p class="muted">Present ${t.present} · Leave ${t.leave} · Not marked ${t.blank}<br>O present · X leave · H half day · S Sunday · PH holiday. Tap a selected mark again to clear it.</p>`}`;
    const move = async n => { if (leaveOk()) { S.date = n; removeSaveBar(); await markDay(); } };
    on('#prev', () => move(addDays(d, -1)));
    on('#next', () => move(addDays(d, 1)));
    on('#gobtn', () => move(readDate('jump')));
    on('#mk', () => makeMonth(d.slice(0, 7), markDay));
    on('.marks button[data-i]', el => {
      const p = data.staff[el.dataset.i], now = current(d, p.name, p.cells[0]);
      setMark(d, p.name, p.cells[0], now === el.dataset.c ? '' : el.dataset.c); draw();
    });
    on('#all', () => { data.staff.forEach(p => { if (current(d, p.name, p.cells[0]) === '' && !locked(p.cells[0])) setMark(d, p.name, p.cells[0], 'O'); }); draw(); });
    saveBar(draw, markDay);
  };
  draw();
}

/** Editable grid used by the week view and the admin month register. */
async function grid(box, from, to, canMove) {
  const data = await api('range', { from, to });
  const reload = () => grid(box, from, to, canMove);
  const draw = () => {
    const old = box.querySelector('.scroll'), pos = old ? [old.scrollLeft, old.scrollTop] : [0, 0];
    const week = data.days.length <= 7;
    box.innerHTML = `${canMove ? `<div class="row between" style="margin-bottom:8px"><button id="wprev">‹ Earlier</button><button id="wnext">Later ›</button></div>` : ''}
    <p class="muted">${dmy(data.days[0].date)} to ${dmy(data.days[data.days.length - 1].date)}. Tap a box to change it.</p>
    ${data.days.some(x => !x.created) ? '<p class="card">Some dates belong to a month that has not been created yet.</p>' : ''}
    <div class="scroll"><table><thead><tr><th class="name">Staff</th>${data.days.map(x => `<th title="${esc(x.holiday)}">${week ? x.date.slice(8) + '-' + x.date.slice(5, 7) : x.date.slice(8)}<br><span class="muted">${dow(x.date)}</span></th>`).join('')}<th>Present</th><th>Leave</th></tr></thead>
    <tbody>${data.staff.map((p, i) => {
      const marks = p.cells.map((c, j) => c === null ? null : current(data.days[j].date, p.name, c)), t = totals(marks);
      return `<tr><td class="name">${esc(p.name)}</td>${p.cells.map((c, j) => {
        if (c === null) return '<td class="muted">–</td>';
        const dt = data.days[j].date, m = marks[j];
        return `<td class="cell"><button data-i="${i}" data-j="${j}" aria-label="${esc(p.name)} ${dmy(dt)} ${m || 'blank'}" class="${m ? 'c' + m : ''}${S.pending.has(key(dt, p.name)) ? ' dirty' : ''}" ${locked(c) ? 'disabled' : ''}>${esc(m)}</button></td>`;
      }).join('')}<td><b>${t.present}</b></td><td><b>${t.leave}</b></td></tr>`;
    }).join('')}</tbody></table></div>`;
    const s = box.querySelector('.scroll'); s.scrollLeft = old ? pos[0] : (week ? s.scrollWidth : 0); s.scrollTop = pos[1];
    on('td.cell button', el => {
      const p = data.staff[el.dataset.i], saved = p.cells[el.dataset.j], dt = data.days[el.dataset.j].date;
      setMark(dt, p.name, saved, cycle(current(dt, p.name, saved))); draw();
    });
    const shift = async n => { if (leaveOk()) { S.date = addDays(to, n); removeSaveBar(); await pageMark(); } };
    on('#wprev', () => shift(-7)); on('#wnext', () => shift(7));
    saveBar(draw, reload);
  };
  draw();
}

async function pageRegister() {
  const months = S.boot.months;
  if (!months.length) { view.innerHTML = '<div class="card">No month tabs found.</div>'; return; }
  if (!months.some(m => m.key === S.month)) S.month = months[months.length - 1].key;
  view.innerHTML = `<h2>Month register</h2><div class="row" style="flex-wrap:nowrap;margin-bottom:8px"><select id="ms" aria-label="Month">${monthOptions(S.month)}</select><button id="newm">New month</button></div><div id="body"></div>`;
  on('#ms', async el => { if (!leaveOk()) { el.value = S.month; return; } S.month = el.value; removeSaveBar(); await pageRegister(); }, 'change');
  on('#newm', () => { if (leaveOk()) go('month'); });
  await grid($('#body'), S.month + '-01', lastDay(S.month), false);
}
const monthOptions = sel => S.boot.months.map(m => `<option value="${m.key}" ${m.key === sel ? 'selected' : ''}>${monthName(m.key)}</option>`).join('');

/* ---------- months ---------- */
async function makeMonth(k, after) {
  if (!confirm(`Create the ${monthName(k)} register?`)) return;
  const r = await api('createMonth', { key: k });
  S.boot = r.boot; toast(`Created tab ${r.tab}`); await after();
}
async function pageMonth() {
  const have = new Set(S.boot.months.map(m => m.key));
  const cur = S.boot.today.slice(0, 7), choices = [];
  let k = cur;
  for (let i = 0; i < (isAdmin() ? 13 : 2); i++) { if (!have.has(k)) choices.push(k); k = addDays(lastDay(k), 1).slice(0, 7); }
  view.innerHTML = `<h2>Create a new month</h2><div class="card">${choices.length ? `<label for="nk">Month</label><select id="nk">${choices.map(c => `<option value="${c}">${monthName(c)}</option>`).join('')}</select>
    <button class="main wide" id="make">Create month</button><p class="muted">Dates, weekdays, Sundays, holidays, current staff and totals are filled in.</p>` : 'This month and the next are already created.'}</div>
    <h3>Months in the sheet</h3><div class="card">${S.boot.months.slice().reverse().map(m => `<div class="person"><span class="nm">${monthName(m.key)}</span><span class="muted">${esc(m.tab)}</span></div>`).join('')}</div>`;
  on('#make', () => makeMonth($('#nk').value, pageMonth));
}

/* ---------- staff ---------- */
async function pageStaff(list) {
  const admin = isAdmin();
  if (admin && !Array.isArray(list)) list = await api('staffList');
  view.innerHTML = `<h2>Add staff</h2><form class="card" id="af"><label for="sn">Name</label><input id="sn" maxlength="40" autocapitalize="characters" required>
    <label for="sj">Joining date</label>${dateInput('sj', S.boot.today)}<button class="main wide">Add staff</button></form>${admin ? staffTables(list) : ''}`;
  on('#af', async (el, e) => {
    e.preventDefault();
    const r = await api('addStaff', { name: $('#sn').value, joined: readDate('sj') });
    await pageStaff(); toast(`${r.name} added`);
  }, 'submit');
  if (!admin) return;
  on('[data-rm]', async el => {
    const p = list[el.dataset.rm], v = prompt(`Last working date of ${p.name} (DD-MM-YYYY)`, dmy(S.boot.today));
    if (v === null) return;
    if (!iso(v)) throw new Error('Enter the date as DD-MM-YYYY');
    const l = await api('removeStaff', { name: p.name, lastDate: iso(v) }); await pageStaff(l); toast(`${p.name} removed after ${v}`);
  });
  on('[data-re]', async el => {
    const p = list[el.dataset.re], v = prompt(`Rejoining date of ${p.name} (DD-MM-YYYY)`, dmy(S.boot.today));
    if (v === null) return;
    if (!iso(v)) throw new Error('Enter the date as DD-MM-YYYY');
    const l = await api('rejoinStaff', { name: p.name, date: iso(v) }); await pageStaff(l); toast(`${p.name} rejoined`);
  });
}
function staffTables(list) {
  const today = S.boot.today;
  const line = (p, i) => `<div class="person"><span><span class="nm">${esc(p.name)}</span><div class="muted">Joined ${dmy(p.joined) || '–'}${p.left ? ' · Last day ' + dmy(p.left) : ''}</div></span>
    ${p.left ? `<button class="small" data-re="${i}">Rejoin</button>` : `<button class="small warn" data-rm="${i}">Remove</button>`}</div>`;
  const now = list.map((p, i) => (!p.left || p.left >= today) ? line(p, i) : '').join('');
  const gone = list.map((p, i) => (p.left && p.left < today) ? line(p, i) : '').join('');
  return `<h3>Current staff</h3><div class="card">${now || 'None'}</div><h3>Left</h3><div class="card">${gone || 'None'}</div><p class="muted">Removing keeps all past attendance.</p>`;
}

/* ---------- reports (admin) ---------- */
function download(name, rows) {
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function pageReports() {
  const data = await api('report');
  if (!data.length) { view.innerHTML = '<div class="card">No month tabs found.</div>'; return; }
  const names = [...new Set(data.flatMap(m => m.staff.map(p => p.name)))].sort();
  let type = 'month', month = data[data.length - 1].key, person = names[0], table = null;
  const draw = () => {
    if (type === 'month') {
      const m = data.find(x => x.key === month);
      table = { title: `Attendance summary ${monthName(month)}`, file: `attendance-${month}.csv`, head: ['Staff', 'Present', 'Leave', 'Half days', 'Not marked'],
        rows: m.staff.map(p => { const t = totals(p.marks); return [p.name, t.present, t.leave, t.half, count(p.marks.filter((x, i) => m.days[i] <= S.boot.today), '')]; }),
        full: [['Staff', ...m.days.map(dmy), 'Present', 'Leave'], ...m.staff.map(p => { const t = totals(p.marks); return [p.name, ...p.marks.map(x => x === null ? '-' : x), t.present, t.leave]; })] };
    } else if (type === 'year') {
      table = { title: 'Leave days by month', file: 'leave-by-month.csv', head: ['Staff', ...data.map(m => monthName(m.key).slice(0, 3) + ' ' + m.key.slice(2, 4)), 'Total leave'],
        rows: names.map(n => { const v = data.map(m => { const p = m.staff.find(x => x.name === n); return p && p.marks.some(Boolean) ? totals(p.marks).leave : '–'; }); return [n, ...v, v.reduce((a, b) => a + (+b || 0), 0)]; }) };
    } else {
      table = { title: `Attendance of ${person}`, file: 'attendance-staff.csv', head: ['Month', 'Present', 'Leave', 'Leave dates', 'Half days on'],
        rows: data.map(m => { const p = m.staff.find(x => x.name === person); if (!p || !p.marks.some(Boolean)) return null; const t = totals(p.marks);
          const on = c => m.days.filter((d, i) => p.marks[i] === c).map(d => d.slice(8)).join(', ');
          return [monthName(m.key), t.present, t.leave, on('X'), on('H')]; }).filter(Boolean) };
    }
    view.innerHTML = `<div class="noprint"><h2>Reports</h2><div class="seg">${[['month', 'Month'], ['year', 'All months'], ['staff', 'One person']].map(([i, n]) => `<button data-r="${i}" class="${type === i ? 'on' : ''}">${n}</button>`).join('')}</div>
      ${type === 'month' ? `<select id="rm" aria-label="Month">${data.map(m => `<option value="${m.key}" ${m.key === month ? 'selected' : ''}>${monthName(m.key)}</option>`).join('')}</select>` : ''}
      ${type === 'staff' ? `<select id="rp" aria-label="Staff">${names.map(n => `<option ${n === person ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : ''}
      <div class="row" style="margin:10px 0"><button id="csv">Download for Excel</button>${type === 'month' ? '<button id="reg">Download day-wise</button>' : ''}<button id="pr">Print</button></div></div>
      <h3>${esc(S.boot.company)}<br>${esc(table.title)}</h3>
      <div class="scroll"><table><thead><tr>${table.head.map((h, i) => `<th class="${i ? '' : 'name'}">${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${table.rows.map(r => `<tr>${r.map((v, i) => `<td class="${i ? '' : 'name'}">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    on('[data-r]', el => { type = el.dataset.r; draw(); });
    on('#rm', el => { month = el.value; draw(); }, 'change');
    on('#rp', el => { person = el.value; draw(); }, 'change');
    on('#csv', () => download(table.file, [table.head, ...table.rows]));
    on('#reg', () => download(`register-${month}.csv`, table.full));
    on('#pr', () => window.print());
  };
  draw();
}

/* ---------- more / account ---------- */
async function pageMore() {
  const admin = isAdmin();
  view.innerHTML = `${admin ? `<h2>Manage</h2><div class="card row"><button data-s="month">New month</button><button data-s="hol">Holidays</button><button data-s="users">Users</button><button data-s="log">Change log</button></div><div id="sub"></div>` : ''}
    <h3>My account</h3><form class="card" id="pf"><label for="op">Current PIN</label><input id="op" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password">
    <label for="np">New PIN (6 digits)</label><input id="np" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"><button class="wide">Change PIN</button></form>
    ${installButton()}<button class="wide warn" id="out">Log out</button><p class="muted">Version ${APP_VERSION} · server ${esc(S.boot.version)}</p>`;
  on('[data-s]', el => el.dataset.s === 'month' ? go('month') : SUB[el.dataset.s]());
  on('#pf', async (el, e) => {
    e.preventDefault();
    const r = await api('changePin', { oldPin: $('#op').value, newPin: $('#np').value });
    S.token = r.token; store.set('bb_token', r.token); el.reset(); toast('PIN changed');
  }, 'submit');
  on('#out', () => logout());
  bindInstall();
}
const SUB = {
  hol: guard(async function hol(list) {
    list = Array.isArray(list) ? list : await api('holidays');
    $('#sub').innerHTML = `<h3>Holidays</h3><form class="card" id="hf"><label for="hd">Date</label>${dateInput('hd', '')}<label for="hn">Name</label><input id="hn" maxlength="60" required><button class="main wide">Add holiday</button></form>
      <div class="card">${list.map(h => `<div class="person"><span><span class="nm">${dmy(h.date)}</span><div class="muted">${esc(h.name)}</div></span><button class="small warn" data-d="${h.date}">Delete</button></div>`).join('') || 'No holidays added.'}</div>`;
    on('#hf', async (el, e) => { e.preventDefault(); const r = await api('addHoliday', { date: readDate('hd'), name: $('#hn').value }); await SUB.hol(r.list); toast(`Holiday added; ${r.filled} blank entries marked PH`); }, 'submit');
    on('[data-d]', async el => { if (!confirm(`Delete the holiday on ${dmy(el.dataset.d)}?`)) return; const r = await api('removeHoliday', { date: el.dataset.d }); await SUB.hol(r.list); });
  }),
  users: guard(async function users(list) {
    list = Array.isArray(list) ? list : await api('users');
    $('#sub').innerHTML = `<h3>Users</h3><form class="card" id="uf"><label for="nu">Username</label><input id="nu" autocapitalize="none" autocomplete="off" required><label for="nn">Name</label><input id="nn" maxlength="40" required>
      <label for="nr">Access</label><select id="nr"><option value="user">User</option><option value="admin">Admin</option></select><label for="npn">PIN (6 digits)</label><input id="npn" inputmode="numeric" maxlength="6" autocomplete="off" required><button class="main wide">Add user</button></form>
      <div class="card">${list.map((u, i) => `<div class="person"><span><span class="nm">${esc(u.name)}</span><div class="muted">${esc(u.username)} · ${esc(u.role)}${u.active ? '' : ' · disabled'}</div></span>
      <span class="marks"><button class="small" data-p="${i}">Reset PIN</button>${u.username === S.boot.user.username ? '' : `<button class="small" data-a="${i}">${u.active ? 'Disable' : 'Enable'}</button>`}</span></div>`).join('')}</div>`;
    on('#uf', async (el, e) => { e.preventDefault(); const l = await api('addUser', { username: $('#nu').value, name: $('#nn').value, role: $('#nr').value, pin: $('#npn').value }); await SUB.users(l); toast('User added'); }, 'submit');
    on('[data-p]', async el => { const u = list[el.dataset.p], pin = prompt(`New 6 digit PIN for ${u.username}`); if (pin === null) return; const r = await api('resetPin', { username: u.username, pin }); if (r.token) { S.token = r.token; store.set('bb_token', r.token); } await SUB.users(r.users); toast('PIN reset'); });
    on('[data-a]', async el => { const u = list[el.dataset.a]; await SUB.users(await api('setActive', { username: u.username, active: !u.active })); });
  }),
  log: guard(async () => {
    const rows = await api('log');
    $('#sub').innerHTML = `<h3>Change log (latest 200)</h3><div class="scroll"><table><thead><tr>${['Time', 'User', 'Action', 'Date', 'Staff', 'Old', 'New'].map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  })
};
const PAGES = { mark: pageMark, register: pageRegister, staff: pageStaff, month: pageMonth, reports: pageReports, more: pageMore };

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
window.addEventListener('beforeunload', e => { if (S.pending.size) { e.preventDefault(); e.returnValue = ''; } });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(guard(async () => {
  if (!S.token || !apiUrl()) return showLogin();
  try { start(await api('boot')); }
  catch (e) { if (S.token) { view.innerHTML = '<div class="card">Could not connect.<button class="main wide" onclick="location.reload()">Try again</button></div>'; } throw e; }
}))();
