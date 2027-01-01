'use strict';
/* Scan phone: people look at the camera and are marked present.
   Used by the Android app, and by any browser that was set up as a scan phone.
   A scan is stored on the phone first and leaves it only when the sheet confirms it. */
const FACE_MAX = 0.5;          // largest distance that still counts as the same person (smaller is stricter)
const FACE_GAP = 0.05;         // the next best person must be at least this much further away
const HOLD = 4000;             // time for "Not me" before a scan is sent
const ST = { token: store2('bb_station'), data: null, offset: 0, q: [], busy: false, timer: 0, delay: 0, cam: null, run: 0, screen: 'home', homeT: 0 };
function store2(k, v) { try { if (v === undefined) return localStorage.getItem(k) || ''; v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} return ''; }
const stJson = k => { try { return JSON.parse(store2(k) || 'null'); } catch (e) { return null; } };

/* ---------- time: India time from the server, so a wrong phone clock does not matter ---------- */
const stNow = () => new Date(Date.now() + ST.offset + 330 * 60000).toISOString();
const stDay = () => stNow().slice(0, 10), stTime = () => stNow().slice(11, 16);
const time12 = t => { const h = +t.slice(0, 2); return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? 'AM' : 'PM'}`; };

/* ---------- server ---------- */
async function stApi(action, data = {}, token = ST.token) {
  let json;
  try {
    const res = await fetch(apiUrl(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...data, action, token }) });
    json = await res.json();
  } catch (e) { throw fail(navigator.onLine ? 'Could not reach the server. Try again.' : 'No internet.', { net: true }); }
  if (json.ok) return json.data;
  if (json.auth && token === ST.token && token) { ST.token = store2('bb_station', ''); camStop(); stSetup(json.error); }   // waiting scans are kept
  throw fail(json.error, { auth: !!json.auth });
}
function stUse(d) {
  ST.data = d; ST.offset = d.epoch - Date.now();
  store2('bb_st_data', JSON.stringify({ d, offset: ST.offset }));
}
async function stRefresh() {
  if (!ST.token || stRefresh.busy) return;
  stRefresh.busy = true;
  try { stUse(await stApi('stationBoot')); stRefresh.at = Date.now(); if (ST.screen === 'home') stHome(); } catch (e) { /* offline: keep the saved copy */ }
  finally { stRefresh.busy = false; }
}

/* ---------- waiting scans ---------- */
function qKeep() { store2('bb_st_q', JSON.stringify(ST.q)); stBadge(); }
const waiting = () => ST.q.filter(o => !o.bad);
function stBadge() {
  const b = $('#sync'); if (!b) return;
  const bad = ST.q.length - waiting().length, w = waiting().length;
  b.className = 'sync' + (bad ? ' bad' : w ? ' wait' : '');
  b.textContent = bad ? `! ${bad} to check` : w ? `${navigator.onLine ? 'Saving' : 'Offline'} ${w}` : '✓ Saved';
}
function stSoon(ms) { clearTimeout(ST.timer); ST.timer = setTimeout(stSync, ms); }
async function stSync() {
  clearTimeout(ST.timer); ST.timer = 0;
  if (ST.busy || !ST.token) return;
  const now = Date.now(), batch = waiting().filter(o => o.hold <= now || o.hold > now + 60000).slice(0, 50);
  if (!batch.length) { if (waiting().length) stSoon(1000); return stBadge(); }
  ST.busy = true;
  try {
    const r = await stApi('scanMark', { scans: batch.map(({ id, name, date, time, dist }) => ({ id, name, date, time, dist })) });
    const res = new Map(r.results.map(x => [x.id, x]));
    batch.forEach(o => {
      const x = res.get(o.id);
      if (!x) return;                                       // not answered: stays and is sent again
      if (x.error) { o.bad = x.error; return; }
      ST.q.splice(ST.q.indexOf(o), 1);
      const p = ST.data && ST.data.today === o.date && ST.data.people.find(v => v.name === o.name);
      if (p) { p.mark = x.now; stUseMarks(); }
      if (x.now !== 'O') toast(`${o.name} is already marked ${x.now} by the office. That was kept.`, true);
    });
    ST.delay = 0;
  } catch (e) { ST.delay = Math.min(60000, ST.delay ? ST.delay * 2 : 3000); }
  finally { ST.busy = false; qKeep(); if (ST.screen === 'home') stHome(); }
  if (waiting().length) stSoon(ST.delay || 300);
}
function stUseMarks() { store2('bb_st_data', JSON.stringify({ d: ST.data, offset: ST.offset })); }
function stList() {
  const sh = $('#sheet'); sh.hidden = false;
  sh.innerHTML = `<div class="panel" role="dialog" aria-label="Waiting scans"><div class="row between"><h2>Waiting scans</h2><button id="sx">Close</button></div>
    <p class="muted">Scans stay on this phone until the sheet confirms them.</p>
    <div class="card">${ST.q.map(o => `<div class="person"><span><span class="nm">${esc(o.name)}</span><div class="muted">${dmy(o.date)} · ${time12(o.time)}${o.bad ? `<br>${esc(o.bad)}` : ''}</div></span>
      ${o.bad ? `<span class="acts"><button class="small" data-again="${o.id}">Try again</button><button class="small warn" data-del="${o.id}">Remove</button></span>` : '<span class="muted">Waiting</span>'}</div>`).join('') || '<span class="muted">Everything is saved.</span>'}</div></div>`;
  on('#sx', () => { sh.hidden = true; });
  on('[data-again]', el => { const o = ST.q.find(x => x.id === el.dataset.again); if (o) { o.bad = ''; qKeep(); stSync(); } stList(); });
  on('[data-del]', el => { const o = ST.q.find(x => x.id === el.dataset.del); if (o && confirm(`Remove the scan of ${o.name}? It will not be saved.`)) { ST.q.splice(ST.q.indexOf(o), 1); qKeep(); } stList(); });
}

/* ---------- camera and face ---------- */
let facesReady = null;
function faceLoad() {
  if (!facesReady) facesReady = (async () => {
    // wait for the service worker, so that it keeps the files for offline use
    for (let i = 0; i < 30 && 'serviceWorker' in navigator && !navigator.serviceWorker.controller; i++) await new Promise(r => setTimeout(r, 200));
    if (!window.faceapi) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'face/face-api.js'; s.onload = ok; s.onerror = () => no(new Error('The face program could not be loaded. Check the internet and try again.')); document.head.append(s); });
    await Promise.all([faceapi.nets.tinyFaceDetector.loadFromUri('face'), faceapi.nets.faceLandmark68Net.loadFromUri('face'), faceapi.nets.faceRecognitionNet.loadFromUri('face')]);
  })().catch(e => { facesReady = null; throw e.message && /face program/.test(e.message) ? e : new Error('The face program could not be loaded. Check the internet and try again.'); });
  return facesReady;
}
/** The screen works as a lamp while the camera is open: a white page, and full brightness in the Android app (1.1 or newer). */
function screenLight(on) {
  document.body.classList.toggle('light', on);
  if (phone() && AndroidApp.screenLight) AndroidApp.screenLight(on);
}
const appVersion = () => { try { return JSON.parse(AndroidApp.status()).version || ''; } catch (e) { return ''; } };
async function camStart(video) {
  if (!navigator.mediaDevices) throw new Error('This phone does not give the page a camera');
  const run = ++ST.run;
  screenLight(true);
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } }); }
  catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'Allow the camera for BB Attendance in the phone settings.' : 'The camera could not be opened. Close other camera apps and try again.'); }
  if (run !== ST.run) { stream.getTracks().forEach(t => t.stop()); return 0; }          // closed meanwhile
  ST.cam = stream; video.srcObject = stream; await video.play();
  if (phone() && AndroidApp.keepAwake) AndroidApp.keepAwake(true);
  return run;
}
function camStop() {
  ST.run++; screenLight(false);
  if (ST.cam) { ST.cam.getTracks().forEach(t => t.stop()); ST.cam = null; }
  if (phone() && AndroidApp.keepAwake) AndroidApp.keepAwake(false);
}
/** The nearest face in the picture: { d: 128 numbers, size: share of the width } or null. */
async function faceSee(video) {
  const all = await faceapi.detectAllFaces(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })).withFaceLandmarks().withFaceDescriptors();
  if (!all.length) return null;
  const f = all.reduce((a, b) => a.detection.box.width > b.detection.box.width ? a : b);
  return { d: Array.from(f.descriptor), size: f.detection.box.width / (video.videoWidth || 640), score: f.detection.score };
}
const apart = (a, b) => { let s = 0; for (let i = 0; i < 128; i++) { const x = a[i] - b[i]; s += x * x; } return Math.sqrt(s); };
/** Best person for a face, using the mean of that person's two nearest pictures. */
function faceMatch(d, skip) {
  const list = (ST.data ? ST.data.people : []).filter(p => p.faces.length && p.name !== skip).map(p => {
    const v = p.faces.map(f => apart(f, d)).sort((a, b) => a - b).slice(0, 2);
    return { name: p.name, dist: v.reduce((a, b) => a + b, 0) / v.length };
  }).sort((a, b) => a.dist - b.dist);
  if (!list.length) return null;
  return { ...list[0], sure: list[0].dist <= FACE_MAX && (list.length < 2 || list[1].dist - list[0].dist >= FACE_GAP) };
}

/* ---------- screens ---------- */
function stFrame(name) { ST.screen = name; clearTimeout(ST.homeT); if (name !== 'home') $('#toast').className = ''; $('#top').hidden = false; $('#nav').hidden = true; $('#who').textContent = ST.data ? ST.data.phone : 'Scan phone'; stBadge(); window.scrollTo(0, 0); }
function dayState() {
  const d = stDay(), t = stTime(), x = ST.data;
  if (new Date(d + 'T00:00:00Z').getUTCDay() === 0) return 'Today is Sunday';
  if (x && x.today === d && x.holiday) return `Holiday: ${x.holiday}`;
  if (x && t >= x.close) return `Attendance closed at ${time12(x.close)}`;
  return '';
}
function markOf(p) {
  const d = stDay(), o = ST.q.find(v => v.name === p.name && v.date === d && !v.bad);   // a refused scan does not count
  if (o) return { code: 'O', time: o.time };
  const t = (stJson('bb_st_done') || {})[d + '|' + p.name];
  return ST.data.today === d && p.mark ? { code: p.mark, time: p.mark === 'O' ? t : '' } : null;
}
function stHome() {
  stFrame('home');
  const off = dayState(), people = ST.data ? ST.data.people : [], noFace = people.filter(p => !p.faces.length).length;
  const done = people.map(p => ({ p, m: markOf(p) })), here = done.filter(x => x.m && (x.m.code === 'O' || x.m.code === 'H')).length;
  view.innerHTML = `<div class="st"><div class="clock">${time12(stTime())}</div><p class="muted">${dow(stDay())} ${dmy(stDay())}</p>
    <button class="scan" id="scan" ${off || !people.some(p => p.faces.length) ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M9 10v1M15 10v1M9 15c1.800 1.500 4.200 1.500 6 0"/></svg>Scan face</button>
    <p>${off ? `<b>${esc(off)}</b>` : people.some(p => p.faces.length) ? 'Tap, then look at the camera.' : 'No faces added yet. Tap Add person first.'}</p>
    <div class="card"><div class="row between"><b>Today</b><span>${here} of ${people.length} present</span></div>
    ${done.map(({ p, m }) => `<div class="person"><span class="nm">${esc(p.name)}</span><span class="${m ? 'tag c' + esc(m.code) : 'muted'}">${m ? esc({ O: 'Present', X: 'Absent', H: 'Half day', S: 'Sunday', PH: 'Holiday' }[m.code] || m.code) + (m.time ? ' ' + time12(m.time) : '') : p.faces.length ? 'Not yet' : 'No face added'}</span></div>`).join('')}</div>
    ${noFace ? `<p class="muted">${noFace} ${noFace === 1 ? 'person has' : 'people have'} no face added.</p>` : ''}
    <button class="wide" id="addp">Add person</button><button class="wide" id="sett">Phone settings</button><p class="muted">Version ${APP_VERSION}${appVersion() ? ` · app ${esc(appVersion())}` : ''}</p></div>`;
  on('#scan', stScan); on('#addp', () => stPin('Add person', stAdd)); on('#sett', () => stPin('Phone settings', stSettings));
}
const camBox = text => `<div class="cam"><video id="vid" playsinline muted autoplay></video><i></i></div><h2 id="msg" class="msg" role="status">${text}</h2>`;
const say = t => { const m = $('#msg'); if (m && m.textContent !== t) m.textContent = t; };

async function stScan() {
  if (dayState()) return stHome();
  stFrame('scan');
  view.innerHTML = `<div class="st">${camBox('Starting…')}<button class="wide" id="cancel">Cancel</button></div>`;
  on('#cancel', () => { camStop(); stHome(); });
  let run;
  try {
    run = await camStart($('#vid')); if (!run) return;
    await faceLoad();
    const end = Date.now() + 25000; let last = '', times = 0;
    while (run === ST.run && Date.now() < end) {
      const f = await faceSee($('#vid'));
      if (run !== ST.run) return;
      if (!f) { say('Look at the camera'); last = ''; }
      else if (f.size < 0.2) { say('Come closer'); last = ''; }
      else {
        const m = faceMatch(f.d);
        if (m && m.sure) { times = m.name === last ? times + 1 : 1; last = m.name; if (times >= 2) { camStop(); return stFound(m); } say('Hold still'); }
        else { say('Not recognised yet. Face the light.'); last = ''; }
      }
      await new Promise(r => setTimeout(r, 120));
    }
    if (run !== ST.run) return;
    camStop();
    view.innerHTML = '<div class="st"><h2 class="msg">Face not recognised</h2><p>Try again in better light, without a cap or mask. If you are new, ask the admin or management to add you.</p><button class="main wide" id="again">Try again</button><button class="wide" id="home">Back</button></div>';
    on('#again', stScan); on('#home', stHome); ST.homeT = setTimeout(stHome, 15000);
  } catch (e) { if (run && run !== ST.run) return; camStop(); stHome(); toast(e.message, true); }
}
function stFound(m) {
  const p = ST.data.people.find(x => x.name === m.name), had = markOf(p), date = stDay(), time = stTime();
  stFrame('found');
  if (had) {
    view.innerHTML = `<div class="st"><h2 class="msg">${esc(p.name)}</h2><p class="big">${had.code === 'O' ? `Already marked present${had.time ? ' at ' + time12(had.time) : ''}` : `Marked ${esc(had.code)} by the office. Ask the admin to change it.`}</p><button class="wide" id="home">OK</button></div>`;
    on('#home', stHome); ST.homeT = setTimeout(stHome, 5000); return;
  }
  // stored at once, sent after the "Not me" time
  const o = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: p.name, date, time, dist: Math.round(m.dist * 1000) / 1000, hold: Date.now() + HOLD };
  ST.q.push(o); qKeep();
  const done = stJson('bb_st_done') || {}; Object.keys(done).forEach(k => { if (k.slice(0, 10) !== date) delete done[k]; });
  done[date + '|' + p.name] = time; store2('bb_st_done', JSON.stringify(done));
  view.innerHTML = `<div class="st"><div class="tick">✓</div><h2 class="msg">${esc(p.name)}</h2><p class="big">Present · ${time12(time)}</p><button class="wide warn" id="notme">Not me</button><button class="wide" id="home">OK</button></div>`;
  const next = () => { o.hold = 0; stHome(); stSync(); };
  on('#home', next);
  on('#notme', () => { clearTimeout(ST.homeT); if (ST.q.includes(o)) ST.q.splice(ST.q.indexOf(o), 1); const v = stJson('bb_st_done') || {}; delete v[date + '|' + p.name]; store2('bb_st_done', JSON.stringify(v)); qKeep(); toast('Removed. Please scan again.'); stScan(); });
  ST.homeT = setTimeout(next, HOLD);
}

/* ---------- PIN screens ---------- */
function stPin(title, next) {
  stFrame('pin');
  view.innerHTML = `<div class="st"><h2>${title}</h2><form class="card" id="pf2"><p class="muted">Admin or management login</p><label for="un">Username</label><input id="un" maxlength="20" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" value="${esc(store2('bb_st_user'))}" required><label for="pin">PIN</label><input id="pin" class="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" required><button class="main wide">Continue</button></form><button class="wide" id="home">Back</button></div>`;
  on('#home', stHome);
  on('#pf2', async (el, e) => {
    e.preventDefault(); const who = { username: $('#un').value.trim(), pin: $('#pin').value }; $('#pin').value = '';
    setBusy(1); try { await stApi('checkPin', who); } finally { setBusy(-1); }
    store2('bb_st_user', who.username);              // filled in next time; the PIN is never kept
    next(who);
  }, 'submit');
}
function stSettings() {
  stFrame('settings');
  view.innerHTML = `<div class="st"><h2>Phone settings</h2><div class="card">This phone is <b>${esc(ST.data ? ST.data.phone : '')}</b>.<br>Reports and corrections are in Chrome on the PC.</div>
    <button class="wide" id="wl">Waiting scans (${ST.q.length})</button><button class="wide warn" id="stop">Stop using this phone for scanning</button><button class="wide" id="home">Back</button></div>`;
  on('#home', stHome); on('#wl', stList);
  on('#stop', () => {
    if (ST.q.length) throw new Error('Some scans are not saved yet. Connect to the internet and wait for ✓ Saved.');
    if (!confirm('Stop using this phone for scanning?')) return;
    ['bb_station', 'bb_st_data', 'bb_st_done', 'bb_st_q'].forEach(k => store2(k, '')); location.reload();
  });
}
function stSetup(msg) {
  ST.screen = 'setup'; $('#top').hidden = $('#nav').hidden = true; $('#sheet').hidden = true;
  view.innerHTML = `<div class="login"><img src="icons/logo.svg" alt="BB Attendance logo" width="96" height="96"><h2>Set up this scan phone</h2>${msg ? `<p>${esc(msg)}</p>` : ''}
    <form class="card" id="sf"><label for="pn">Phone name</label><input id="pn" maxlength="30" value="Office phone" required><p class="muted">Admin or management login</p><label for="un">Username</label><input id="un" maxlength="20" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" value="${esc(store2('bb_st_user'))}" required><label for="pin">PIN</label><input id="pin" class="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" required>
    <button class="main wide">Set up</button></form><p class="muted">Needed once. After this, staff only scan their face.<br>Version ${APP_VERSION}</p></div>`;
  on('#sf', async (el, e) => {
    e.preventDefault(); const username = $('#un').value.trim(), pin = $('#pin').value, name = $('#pn').value; $('#pin').value = '';
    setBusy(1);
    try {
      const r = await stApi('login', { username, pin, device: store2('bb_device') }, ''); store2('bb_device', r.device); store2('bb_st_user', username);
      const s = await stApi('makeStation', { name }, r.token);
      ST.token = s.token; store2('bb_station', s.token);
      stUse(await stApi('stationBoot'));
    } finally { setBusy(-1); }
    stBegin();
  }, 'submit');
}

/* ---------- add a person or a face ---------- */
function stAdd(who) {
  stFrame('add');
  const people = ST.data.people, none = people.filter(p => !p.faces.length), have = people.filter(p => p.faces.length);
  view.innerHTML = `<div class="st"><h2>Add person</h2><form class="card" id="nf"><label for="who2">Person</label><select id="who2">
      ${none.length ? `<optgroup label="On the register, no face yet">${none.map(p => `<option>${esc(p.name)}</option>`).join('')}</optgroup>` : ''}
      <option value="*new">+ New person</option>
      ${have.length ? `<optgroup label="Take the face again">${have.map(p => `<option>${esc(p.name)}</option>`).join('')}</optgroup>` : ''}</select>
    <div id="newp"><label for="nm2">Name</label><input id="nm2" maxlength="40" autocapitalize="characters"><label for="jd">Joining date</label>${dateInput('jd', stDay())}</div>
    <p class="muted">Ask the person first. Only numbers that describe the face are saved, not a photo.</p><button class="main wide">Take face pictures</button></form><button class="wide" id="home">Back</button></div>`;
  const flip = () => { $('#newp').hidden = $('#who2').value !== '*new'; }; flip();
  on('#who2', flip, 'change'); on('#home', stHome);
  on('#nf', (el, e) => {
    e.preventDefault();
    const isNew = $('#who2').value === '*new', name = (isNew ? $('#nm2').value : $('#who2').value).trim().toUpperCase().replace(/\s+/g, ' ');
    if (!name) throw new Error('Enter the name');
    if (isNew && people.some(p => p.name === name)) throw new Error(`${name} is already on the register. Choose the name from the list.`);
    return stTake(who, name, isNew ? readDate('jd') : '');
  }, 'submit');
}
async function stTake(who, name, joined) {
  stFrame('take');
  view.innerHTML = `<div class="st"><p><b>${esc(name)}</b></p>${camBox('Starting…')}<button class="wide" id="cancel">Cancel</button></div>`;
  on('#cancel', () => { camStop(); stHome(); });
  const tips = ['Look straight at the camera', 'Turn a little to the left', 'Turn a little to the right', 'Chin up a little', 'Look straight and smile'], got = [];
  let run;
  try {
    run = await camStart($('#vid')); if (!run) return;
    await faceLoad();
    const end = Date.now() + 90000;
    while (run === ST.run && got.length < tips.length && Date.now() < end) {
      say(`${got.length + 1} of ${tips.length}: ${tips[got.length]}`);
      await new Promise(r => setTimeout(r, 1300));
      if (run !== ST.run) return;
      const f = await faceSee($('#vid'));
      if (run !== ST.run) return;
      if (!f || f.score < 0.6) { say('Face not seen. More light, please.'); await new Promise(r => setTimeout(r, 900)); continue; }
      if (f.size < 0.25) { say('Come closer'); await new Promise(r => setTimeout(r, 900)); continue; }
      if (got.length && apart(got[0], f.d) > 0.6) { say('Only one person, please'); await new Promise(r => setTimeout(r, 1200)); continue; }
      got.push(f.d);
    }
    if (run !== ST.run) return;
    camStop();
    if (got.length < tips.length) throw new Error('Not enough clear pictures. Try again in better light.');
  } catch (e) { if (run && run !== ST.run) return; camStop(); stHome(); return toast(e.message, true); }
  const twin = faceMatch(got[0], name);
  if (twin && twin.dist < 0.42 && !confirm(`This face looks like ${twin.name}. Save it for ${name} anyway?`)) return stHome();
  stSaveFace(who, name, joined, got);
}
/** Needs internet. The pictures are kept on screen until saving works, so they need not be taken again. */
function stSaveFace(who, name, joined, samples) {
  stFrame('save');
  view.innerHTML = `<div class="st"><h2 class="msg">${esc(name)}</h2><p id="sv">Saving…</p><button class="main wide" id="retry" hidden>Try again</button><button class="wide" id="home" hidden>Back</button></div>`;
  const send = async () => {
    $('#retry').hidden = $('#home').hidden = true; $('#sv').textContent = 'Saving…';
    try { stUse(await stApi('enroll', { ...who, name, joined, samples })); stHome(); toast(`${name} added`); }
    catch (e) { if (!$('#sv')) return; $('#sv').textContent = e.message; $('#retry').hidden = $('#home').hidden = false; }
  };
  on('#retry', send); on('#home', stHome); send();
}

/* ---------- start ---------- */
function stBegin() {
  ST.q = stJson('bb_st_q') || [];
  $('#sheet').hidden = true; stHome(); stSync(); stRefresh();
  faceLoad().catch(() => {});                              // made ready early, also for offline use
}
function startStation() {
  const s = stJson('bb_st_data'); if (s) { ST.data = s.d; ST.offset = s.offset || 0; }
  ST.q = stJson('bb_st_q') || [];
  window.onBack = () => {
    if (calClose()) return true;
    if (!$('#sheet').hidden) { $('#sheet').hidden = true; return true; }
    if (ST.screen === 'home' || ST.screen === 'setup') return false;
    if (ST.screen === 'found') { $('#home').click(); return true; }
    camStop(); stHome(); return true;
  };
  window.appResumed = () => { if (ST.token) { stSync(); stRefresh(); } };
  window.addEventListener('online', () => { stBadge(); stSync(); stRefresh(); });
  window.addEventListener('offline', stBadge);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (ST.cam) { camStop(); stHome(); } stSync(); } else window.appResumed();
  });
  setInterval(() => {
    if (!ST.token) return;
    if (ST.screen === 'home') { const c = $('.clock'), t = time12(stTime()); if (c && c.textContent !== t) stHome(); }
    if (!ST.timer && waiting().length) stSync();
    if (Date.now() - (stRefresh.at || 0) > 300000) stRefresh();
  }, 10000);
  if (ST.token && ST.data) stBegin();
  else if (ST.token) { view.innerHTML = '<div class="card">Loading…</div>'; stApi('stationBoot').then(d => { stUse(d); stBegin(); }).catch(e => { if (!e.auth) view.innerHTML = '<div class="card">Could not connect.<button class="main wide" onclick="location.reload()">Try again</button></div>'; }); }
  else stSetup();
}
