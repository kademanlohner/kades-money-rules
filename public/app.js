/* Kade's Money Rules — screens. All money math lives in engine.js (KMR). */
{
const K = KMR;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = { green: 'check', red: 'stop', yellow: 'pause', blue: 'env', purple: 'list', gray: 'info' };
const CI = { g: 'check', r: 'stop', y: 'pause', b: 'env', p: 'list' };
const ic = n => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const tag = (color, word) => `<span class="tag t-${color}">${ic(ICON[color] || 'info')}${esc(word)}</span>`;
const now = () => Date.now();
const today = () => K.dateInTZ();
const uid = () => Math.random().toString(36).slice(2, 8) + now().toString(36).slice(-5);
const money = K.money;
function niceDate(d) {
  if (!K.isDate(d)) return 'Needs checking';
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
}
function niceTime(ms) { return ms ? new Date(ms).toLocaleString('en-US', { timeZone: K.TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Never'; }
function statusColor(s) { return s === 'Verified' || s === 'Covered' || s === 'Paid' ? 'green' : s === 'Unavailable' || /^Short|Needs/.test(s) ? 'yellow' : 'blue'; }

/* ================= storage ================= */
const LS = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { } }
};
function migrate(s) {
  const b = K.blankState();
  if (!s || typeof s !== 'object') return b;
  const o = { ...b, ...s };
  for (const k of ['rules', 'reset', 'income', 'essentials', 'allowance', 'settings', 'ui']) o[k] = { ...b[k], ...(s[k] || {}) };
  for (const k of ['accounts', 'bills', 'reserves', 'goals', 'wait', 'checkins', 'purchases', 'txns', 'history', 'weekly', 'returns']) if (!Array.isArray(o[k])) o[k] = [];
  if (!Array.isArray(o.ui.stack)) o.ui.stack = [];
  return o;
}
let prefs = LS.get('kmr.prefs') || { slot: null };
let real = LS.get('kmr.real'); real = real ? migrate(real) : null;
let demoS = LS.get('kmr.demo'); demoS = demoS ? migrate(demoS) : null;
const auth = { checked: false, setupDone: null, loggedIn: false, offline: false };
let S = prefs.slot === 'demo' ? (demoS || (demoS = makeDemo())) : K.blankState();
if (prefs.slot !== 'demo') S.ui.screen = 'loading';

function savePrefs() { LS.set('kmr.prefs', prefs); }
function persist() {
  if (prefs.slot === 'real' && auth.loggedIn) { real = S; LS.set('kmr.real', S); }
  else if (prefs.slot === 'demo') { demoS = S; LS.set('kmr.demo', S); }
}
function save() { S.updatedAt = now(); persist(); if (prefs.slot === 'real' && auth.loggedIn) pushSoon(); }
function saveUI() { persist(); }
function log(type, text, extra) { S.history.unshift({ at: now(), type, text, ...(extra || {}) }); if (S.history.length > 800) S.history.length = 800; }

/* ================= server sync (your own private server) ================= */
const sync = { status: 'idle', last: null, t: null, writing: false, dirty: false, serverAt: LS.get('kmr.serverAt') || 0 };
function stripUI(st) { const c = { ...st }; delete c.ui; return c; }
async function apiCall(method, path, body) {
  const r = await fetch('/api' + path, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-kmr': '1' }, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await r.json(); } catch (e) { }
  if (r.status === 401 && !path.startsWith('/auth/')) onSignedOut();
  return { ok: r.ok, status: r.status, data: data || {} };
}
function pushSoon() { clearTimeout(sync.t); sync.t = setTimeout(push, 1200); }
async function push() {
  if (prefs.slot !== 'real' || !auth.loggedIn || !real) return;
  if (sync.writing) { sync.dirty = true; return; }
  sync.writing = true; sync.dirty = false;
  try {
    const r = await apiCall('PUT', '/state', { base: sync.serverAt, updatedAt: real.updatedAt, json: JSON.stringify(stripUI(real)) });
    if (r.ok) { sync.serverAt = r.data.updatedAt; LS.set('kmr.serverAt', sync.serverAt); sync.status = 'synced'; sync.last = now(); }
    else if (r.status === 409) { adoptServer(r.data); toast('Updated from your other device.'); }
    else sync.status = 'error';
  } catch (e) { sync.status = 'offline'; setTimeout(pushSoon, 20000); }
  sync.writing = false; if (sync.dirty) pushSoon();
}
function adoptServer(d) {
  if (!d || !d.json) return;
  let st; try { st = migrate(JSON.parse(d.json)); } catch (e) { return; }
  const ui = real ? real.ui : K.blankState().ui;
  real = { ...st, ui }; sync.serverAt = d.updatedAt; LS.set('kmr.serverAt', d.updatedAt); LS.set('kmr.real', real);
  sync.status = 'synced'; sync.last = now();
  if (prefs.slot === 'real') { S = real; if (S.ui.screen !== 'wiz') render(); }
}
async function pull() {
  let r; try { r = await apiCall('GET', '/state'); } catch (e) { sync.status = 'offline'; return; }
  if (!r.ok) return;
  const d = r.data;
  if (!d.json) { if (real && real.updatedAt) await push(); return; }
  if (d.updatedAt > sync.serverAt || !real || !real.updatedAt) adoptServer(d);
  else if (real.updatedAt > d.updatedAt) pushSoon();
  else { sync.status = 'synced'; sync.last = now(); }
}
const bank = { status: null };
async function loadFeed() {
  if (prefs.slot !== 'real' || !auth.loggedIn) return;
  let r; try { r = await apiCall('GET', '/bank/feed'); } catch (e) { return; }
  if (!r.ok) return;
  bank.status = r.data;
  if (!r.data.connected) return;
  const before = JSON.stringify(S.accounts) + '|' + JSON.stringify(S.txns);
  const res = K.applyFeed(S, r.data);
  if (res.added || res.removed || res.newAccounts) log('bank', `Bank data: ${res.newAccounts ? res.newAccounts + ' new accounts, ' : ''}${res.added} new items, ${res.updated} updated, ${res.removed} removed.`);
  if (JSON.stringify(S.accounts) + '|' + JSON.stringify(S.txns) !== before) save();
  if (S.ui.screen !== 'wiz') render();
}
async function checkAuth(route) {
  try { const r = await fetch('/api/auth/status', { credentials: 'same-origin' }); const d = await r.json(); Object.assign(auth, { checked: true, setupDone: d.setupDone, loggedIn: d.loggedIn, offline: false }); }
  catch (e) { auth.checked = true; auth.offline = true; }
  if (!route) return;
  if (auth.offline) {
    if (real) { prefs.slot = 'real'; auth.loggedIn = true; S = real; S.ui.screen = 'home'; S.ui.stack = []; render(); toast('Offline. Showing what is saved on this phone.'); }
    else { S = K.blankState(); S.ui.screen = 'offline'; render(); }
    return;
  }
  if (!auth.setupDone) { S = K.blankState(); S.ui.screen = 'setup'; render(); return; }
  if (!auth.loggedIn) { S = K.blankState(); S.ui.screen = 'login'; render(); return; }
  await enterReal();
}
async function enterReal(screen) {
  prefs.slot = 'real'; savePrefs();
  real = real || K.blankState(); S = real;
  if (screen) { S.ui.screen = screen; S.ui.params = {}; S.ui.stack = []; }
  else if (['loading', 'setup', 'login', 'welcome', 'offline', 'recoveryShow'].includes(S.ui.screen)) { S.ui.screen = 'home'; S.ui.stack = []; }
  render(); await pull(); await loadFeed(); routeHash();
}
function routeHash() {
  const h = (location.hash || '').slice(1); if (!h) return;
  try { history.replaceState(null, '', location.pathname); } catch (e) { }
  if (h === 'buy' || h === 'checkin') return navTo(h);
  if (h === 'goals') return go('goalsToday', {}, false);
  if (h === 'weekly') return go('weekly', {}, false);
}
window.addEventListener('hashchange', () => { if (prefs.slot === 'real' && auth.loggedIn) routeHash(); });
function onSignedOut() {
  auth.loggedIn = false;
  if (prefs.slot === 'real') { S = K.blankState(); S.ui.screen = 'login'; render(); }
}
async function signOut() {
  try { await apiCall('POST', '/auth/logout', {}); } catch (e) { }
  LS.del('kmr.real'); LS.del('kmr.serverAt'); real = null; sync.serverAt = 0;
  auth.loggedIn = false; S = K.blankState(); S.ui.screen = 'login'; render();
}
let lastFocusPull = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && prefs.slot === 'real' && auth.loggedIn && now() - lastFocusPull > 60000) { lastFocusPull = now(); pull().then(loadFeed); }
});

/* ---------- passkeys ---------- */
const WA = window.SimpleWebAuthnBrowser;
async function passkeyRegister(extra) {
  if (!WA || !window.PublicKeyCredential) return { error: 'This browser cannot use passkeys. Try Chrome.' };
  const o = await apiCall('POST', '/auth/register/options', extra || {});
  if (!o.ok) return { error: o.data.error || 'Could not start.' };
  let resp;
  try { resp = await WA.startRegistration({ optionsJSON: o.data.options }); }
  catch (e) { return { error: e && e.name === 'InvalidStateError' ? 'This device already has a passkey for this app.' : 'The passkey was not saved. Please try again.' }; }
  const v = await apiCall('POST', '/auth/register/verify', { cid: o.data.cid, response: resp, label: /Android/i.test(navigator.userAgent) ? 'Android phone' : /Windows|Mac|Linux/i.test(navigator.userAgent) ? 'Computer' : 'Device' });
  if (!v.ok) return { error: v.data.error || 'Could not save.' };
  return v.data;
}
async function passkeyLogin() {
  if (!WA || !window.PublicKeyCredential) return { error: 'This browser cannot use passkeys. Try Chrome.' };
  const o = await apiCall('POST', '/auth/login/options', {});
  if (!o.ok) return { error: o.data.error || 'Could not start.' };
  let resp;
  try { resp = await WA.startAuthentication({ optionsJSON: o.data.options }); }
  catch (e) { return { error: 'Sign in was canceled. Tap the button to try again.' }; }
  const v = await apiCall('POST', '/auth/login/verify', { cid: o.data.cid, response: resp });
  if (!v.ok) return { error: v.data.error || 'Sign in did not work.' };
  return { ok: true };
}

/* ---------- reminders (Web Push) ---------- */
const push2 = { supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window, subscribed: false, checked: false, serverInfo: null };
async function pushState() {
  if (!push2.supported) return;
  try {
    const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); push2.subscribed = !!sub && Notification.permission === 'granted';
    if (prefs.slot === 'real' && auth.loggedIn) { const r = await apiCall('GET', '/push/subs'); push2.serverInfo = r.ok ? r.data : null; }
  } catch (e) { }
  push2.checked = true;
}
const b64uToBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function enableReminders() {
  if (!push2.supported) { toast('This browser cannot show reminders. Use Chrome and install the app.'); return; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Reminders need permission. You can turn it on in your phone settings.'); return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const k = await apiCall('GET', '/push/key');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(k.data.key) });
    const r = await apiCall('POST', '/push/sub', { sub: sub.toJSON() });
    if (!r.ok) throw 0;
    S.settings.remindersOn = true; log('settings', 'Reminders turned on.'); save();
    await pushState(); render(); toast('Reminders are on.');
  } catch (e) { toast('Reminders could not be turned on. Try again.'); }
}
async function disableReminders() {
  try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); await apiCall('DELETE', '/push/sub'); } catch (e) { }
  S.settings.remindersOn = false; log('settings', 'Reminders turned off.'); save(); await pushState(); render();
}
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (S.ui.screen === 'settings' || S.ui.screen === 'home') render(); });

/* ================= voice, read-aloud, downloads ================= */
const V = { d: null, tts: null, listening: false, denied: false, partial: '' };
(function initVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return;
  let rec = null; const h = {};
  V.d = {
    start() {
      return new Promise((res, rej) => {
        try {
          rec = new SR(); rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = false;
          rec.onresult = e => { let fin = '', part = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t; else part += t; } if (part && h.p) h.p({ text: part }); if (fin && h.f) h.f({ text: fin.trim() }); };
          rec.onerror = ev => { if (h.s) h.s({ state: 'idle' }); if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') rej({ code: 'not_granted' }); };
          rec.onend = () => { if (h.s) h.s({ state: 'idle' }); };
          rec.onstart = () => { if (h.s) h.s({ state: 'listening' }); res(); };
          rec.start();
        } catch (e) { rej({ code: 'unavailable' }); }
      });
    },
    stop() { try { if (rec) rec.stop(); } catch (e) { } return Promise.resolve(); },
    onPartial(f) { h.p = f; }, onFinal(f) { h.f = f; }, onState(f) { h.s = f; }
  };
  V.d.onPartial(({ text }) => { V.partial = text; const el = $('#heard'); if (el) el.textContent = text ? 'Hearing: ' + text : ''; });
  V.d.onFinal(({ text }) => voiceFinal(text));
  V.d.onState(({ state }) => { V.listening = state === 'listening'; const b = $('#micbtn'); if (b) { b.classList.toggle('on', V.listening); b.lastChild.textContent = V.listening ? 'Stop' : 'Speak'; } if (!V.listening) { const el = $('#heard'); if (el) el.textContent = ''; } });
})();
function voiceFinal(text) {
  const el = $('#wizInput'); if (!el || !text) return;
  if (el.dataset.kind === 'money') {
    const v = K.parseMoney(text);
    if (v === null) { toast(`I heard "${text}". Please type the amount.`); return; }
    el.value = v.toFixed(2); S.ui.wiz.voiceAmount = v; render();
  } else { el.value = (el.value ? el.value + ' ' : '') + text; el.dispatchEvent(new Event('input')); }
}
const reading = { state: 'idle', text: '' };
function screenText() {
  const parts = [$('#title').textContent];
  $('#main').querySelectorAll('h2,label.q,.lead,.plate strong,.plate p,.card .say,.choice,.help,.rule strong,.rule span').forEach(e => {
    if (e.closest('details:not([open])')) return; parts.push(e.innerText.replace(/\s+/g, ' ').trim());
  });
  return parts.filter(Boolean).join('. ').replace(/\.\./g, '.').slice(0, 1990);
}
function readAloud() {
  reading.text = screenText();
  if (V.tts) { V.tts.speak(reading.text).catch(() => { }); reading.state = 'speaking'; }
  else if ('speechSynthesis' in window) { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(reading.text); u.rate = .9; u.onend = () => { reading.state = 'idle'; updateReader(); }; speechSynthesis.speak(u); reading.state = 'speaking'; } catch (e) { toast('Read aloud is not available here.'); return; } }
  else { toast('Read aloud is not available here.'); return; }
  updateReader();
}
function readPause() {
  if (reading.state === 'paused') { if (V.tts) V.tts.resume(); else speechSynthesis.resume(); reading.state = 'speaking'; }
  else { if (V.tts) V.tts.pause(); else speechSynthesis.pause(); reading.state = 'paused'; }
  updateReader();
}
function readStop() { try { if (V.tts) V.tts.stop(); else if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch (e) { } reading.state = 'idle'; updateReader(); }
function updateReader() {
  const r = $('#reader'); r.hidden = reading.state === 'idle';
  $('#rpause').innerHTML = reading.state === 'paused' ? ic('play') + 'Resume' : ic('pause') + 'Pause';
}
function download(filename, data) {
  try {
    const blob = new Blob([data], { type: filename.endsWith('.csv') ? 'text/csv' : 'application/json' });
    const el = document.createElement('a'); el.href = URL.createObjectURL(blob); el.download = filename; document.body.appendChild(el); el.click();
    setTimeout(() => { URL.revokeObjectURL(el.href); el.remove(); }, 1500); toast('Saved to your downloads.');
  } catch (e) { go('copy', { filename, data }); }
}

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3200); }

/* ================= navigation ================= */
function go(screen, params = {}, push = true) {
  if (push && S.ui.screen !== screen && S.ui.screen !== 'wiz') S.ui.stack.push({ screen: S.ui.screen, params: S.ui.params || {} });
  S.ui.stack = S.ui.stack.slice(-30);
  S.ui.screen = screen; S.ui.params = params; saveUI(); render(); window.scrollTo(0, 0);
}
function back() {
  if (S.ui.screen === 'wiz') return wizBack();
  const p = S.ui.stack.pop();
  if (p) { S.ui.screen = p.screen; S.ui.params = p.params; } else { S.ui.screen = 'home'; S.ui.params = {}; }
  saveUI(); render(); window.scrollTo(0, 0);
}
function navTo(to) {
  S.ui.stack = [];
  if (to === 'buy') return (S.ui.wiz && S.ui.wiz.id === 'buy') ? resumeWiz() : startWiz('buy', {});
  if (to === 'checkin') return (S.ui.wiz && S.ui.wiz.id === 'checkin') ? resumeWiz() : startCheckin();
  go(to, {}, false);
}
function section() {
  const s = S.ui.screen;
  if (s === 'home') return 'home';
  if (s === 'wiz') return S.ui.wiz && S.ui.wiz.id === 'buy' ? 'buy' : S.ui.wiz && S.ui.wiz.id === 'checkin' ? 'checkin' : 'money';
  if (s === 'result') return 'buy';
  if (s === 'checkinDone') return 'checkin';
  if (['welcome', 'loading', 'setup', 'login', 'offline', 'recoveryShow'].includes(s)) return '';
  if (s === 'review') return 'checkin';
  return 'money';
}
function doGo(target, id) {
  const map = { account: ['account', 'accounts'], bill: ['bill', 'bills'], reserve: ['reserve', 'reserves'] };
  if (target === 'resume') return resumeWiz();
  if (target === 'acctSetup' && id) { const a = S.accounts.find(x => x.id === id); if (a) return startWiz('acctSetup', { ...a }, { editId: id }); }
  if (target === 'review') return go('review', {});
  if (target === 'buy') return navTo('buy');
  if (target === 'bill' && !id) return go('bills', {});
  if (target === 'newAccount') return startWiz('account', { owner: 'personal' });
  if (target === 'reset') return startWiz('reset', {});
  if (target === 'checkin') return startCheckin();
  if (target === 'payday') return startWiz('payday', { ...S.income });
  if (target === 'essentials') return startWiz('essentials', { ...S.essentials });
  if (target === 'account' && id) { const a = S.accounts.find(x => x.id === id); if (a) return startWiz('balance', { ...a }, { editId: id }); }
  if (target === 'reserve' && id) { const r = S.reserves.find(x => x.id === id); if (r) return startWiz('reserve', { ...r }, { editId: id, summary: true }); }
  if (map[target]) return go(id ? map[target][0] : map[target][1], { id });
  go(target, {});
}

/* ================= wizard engine ================= */
const WZ = {};
const val = (f, d) => typeof f === 'function' ? f(d, S) : f;
function visible(def, i, d) { const st = def.steps[i]; return st && !(st.skip && st.skip(d, S)); }
function firstVisible(def, d, from = 0) { for (let i = from; i < def.steps.length; i++) if (visible(def, i, d)) return i; return -1; }
function startWiz(id, data, opts = {}) {
  const def = WZ[id];
  const d = { ...data };
  let step = firstVisible(def, d);
  if (opts.only) step = def.steps.findIndex(s => s.key === opts.only);
  S.ui.wiz = { id, step, data: d, editId: opts.editId || null, only: opts.only || null, summary: false, fromSummary: false, voiceAmount: null, ret: { screen: S.ui.screen === 'wiz' ? 'home' : S.ui.screen, params: S.ui.params || {} } };
  if (opts.summary) { S.ui.wiz.summary = true; S.ui.wiz.step = -1; }
  S.ui.screen = 'wiz'; saveUI(); render(); window.scrollTo(0, 0);
}
function resumeWiz() { if (!S.ui.wiz) return go('home', {}, false); S.ui.screen = 'wiz'; saveUI(); render(); }
function exitWiz() {
  const r = S.ui.wiz && S.ui.wiz.ret; S.ui.wiz = null;
  S.ui.screen = r ? r.screen : 'home'; S.ui.params = r ? r.params : {}; saveUI(); render();
}
function wizBack() {
  const w = S.ui.wiz, def = WZ[w.id];
  if (w.only) return exitWiz();
  if (w.summary) { w.summary = false; let i = def.steps.length - 1; while (i >= 0 && !visible(def, i, w.data)) i--; w.step = i; }
  else { let i = w.step - 1; while (i >= 0 && !visible(def, i, w.data)) i--; if (i < 0) return exitWiz(); w.step = i; }
  w.voiceAmount = null; saveUI(); render();
}
function advance() {
  const w = S.ui.wiz, def = WZ[w.id];
  w.voiceAmount = null;
  if (w.only) return finishWiz();
  if (w.fromSummary) {
    let i = w.step + 1;
    for (; i < def.steps.length; i++) { const st = def.steps[i]; if (visible(def, i, w.data) && st.type !== 'info' && !(st.key in w.data)) break; }
    if (i >= def.steps.length) { w.summary = true; w.fromSummary = false; saveUI(); return render(); }
    w.step = i; saveUI(); return render();
  }
  const i = firstVisible(def, w.data, w.step + 1);
  if (i < 0) { if (def.summary || w.allowSummary) { w.summary = true; saveUI(); render(); window.scrollTo(0, 0); return; } return finishWiz(); }
  w.step = i; saveUI(); render(); window.scrollTo(0, 0);
}
function finishWiz() {
  const w = S.ui.wiz, def = WZ[w.id];
  const res = def.finish(w.data, w) || { screen: 'home' };
  const ret = w.ret; S.ui.wiz = null;
  save();
  S.ui.stack = res.stack || (ret && ret.screen !== res.screen && ret.screen !== 'welcome' ? [...S.ui.stack.slice(0, 20), ret] : S.ui.stack);
  S.ui.screen = res.screen; S.ui.params = res.params || {};
  saveUI(); render(); window.scrollTo(0, 0);
  if (res.toast) toast(res.toast);
}
function optList(st, d) { return val(st.options, d) || []; }
function fmtAnswer(st, v, d) {
  if (st.type === 'choice') { const o = optList(st, d).find(o => o.v === v); return o ? o.label : (v === null || v === undefined ? 'Not answered' : String(v)); }
  if (st.type === 'money') return v === null ? "I don't know" : money(v);
  if (st.type === 'date') return v === null ? "I don't know" : niceDate(v);
  if (st.type === 'number') return v === null ? "I don't know" : String(v) + (st.unit ? ' ' + st.unit : '');
  if (st.type === 'time') return v || 'Not set';
  return v ? v : 'Skipped';
}
function stepCount(def, w) {
  let n = 0, at = 0;
  def.steps.forEach((s, i) => { if (visible(def, i, w.data) && s.type !== 'info') { n++; if (i <= w.step) at = n; } });
  return { n, at };
}
function wizScreen() {
  const w = S.ui.wiz; if (!w) return SCREENS.home();
  const def = WZ[w.id]; const d = w.data;
  const title = val(def.title, d);
  if (w.summary) {
    const rows = def.steps.map((st, i) => {
      if (!visible(def, i, d) || st.type === 'info') return '';
      return `<li><div class="grow"><div class="soft small">${esc(val(st.short || st.q, d))}</div><div><b>${esc(fmtAnswer(st, d[st.key], d))}</b></div></div><button class="hbtn" data-act="wizEdit" data-i="${i}">${ic('edit')}Change</button></li>`;
    }).join('');
    return { title, html: `<h2>Check your answers</h2><p class="help">Tap Change to fix one answer.</p><div class="card"><ul class="list">${rows}</ul></div>
      <button class="btn b-green" data-act="wizFinish">${ic('check')}${esc(w.finishLabel || val(def.finishLabel, d) || 'Save')}</button>
      ${w.id === 'buy' ? '<button class="link" data-act="wizRestart">Start over</button>' : ''}` };
  }
  const st = def.steps[w.step];
  const q = val(st.q, d), help = st.help ? val(st.help, d) : '';
  const c = stepCount(def, w);
  const count = st.type === 'info' || w.only ? '' : `<div class="steps">Question ${c.at} of ${c.n}</div>`;
  let body = '';
  const micOK = V.d && !V.denied && S.settings.voice;
  const mic = micOK ? `<button class="mic${V.listening ? ' on' : ''}" id="micbtn" data-act="mic" aria-label="Speak your answer">${ic('mic')}<span>${V.listening ? 'Stop' : 'Speak'}</span></button>` : '';
  const cur = d[st.key];
  if (st.type === 'choice') {
    const opts = optList(st, d);
    let lastGroup = null;
    body = `<h2 id="qh">${esc(q)}</h2>${help ? `<p class="help">${esc(help)}</p>` : ''}<div class="choices" role="group" aria-labelledby="qh">` + opts.map((o, i) => {
      const g = o.group && o.group !== lastGroup ? `<div class="grouplabel">${esc(o.group)}</div>` : ''; lastGroup = o.group || lastGroup;
      return `${g}<button class="choice${cur === o.v && (st.key in d) ? ' on' : ''}" data-act="wizPick" data-i="${i}">${o.c ? `<span class="ci ${o.c}">${ic(o.icon || CI[o.c])}</span>` : ''}<span>${esc(o.label)}${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</span></button>`;
    }).join('') + '</div>';
  } else if (st.type === 'info') {
    body = `<h2>${esc(q)}</h2>${val(st.html, d) || ''}<button class="btn" data-act="wizNext">${esc(st.next || 'Next')}${ic('next')}</button>`;
  } else {
    const t = st.type;
    const v = cur === undefined || cur === null ? (t === 'date' && st.defToday ? today() : '') : (t === 'money' ? Number(cur).toFixed(2) : cur);
    let input;
    if (t === 'money') input = `<div class="money"><span aria-hidden="true">$</span><input id="wizInput" data-kind="money" inputmode="decimal" autocomplete="off" value="${esc(v)}" aria-labelledby="qlab" placeholder="0.00"></div>`;
    else if (t === 'number') input = `<input id="wizInput" data-kind="number" inputmode="decimal" autocomplete="off" value="${esc(v)}" aria-labelledby="qlab">`;
    else if (t === 'date') input = `<input id="wizInput" type="date" value="${esc(v)}" aria-labelledby="qlab">`;
    else if (t === 'time') input = `<input id="wizInput" type="time" value="${esc(v)}" aria-labelledby="qlab">`;
    else input = `<input id="wizInput" data-kind="text" autocomplete="off" value="${esc(v)}" aria-labelledby="qlab" maxlength="120">`;
    const quick = [];
    if (t === 'date') { quick.push(['Today', today()], ['Tomorrow', K.addDays(today(), 1)]); }
    const q2 = quick.map(([l, x]) => `<button data-act="wizQuick" data-v="${x}">${l}</button>`).join('');
    const unk = st.allowUnknown ? `<button data-act="wizUnknown">I don't know</button>` : '';
    const skip = st.optional ? `<button data-act="wizSkip">Skip</button>` : '';
    const confirm = w.voiceAmount !== null && w.voiceAmount !== undefined ? `<div class="confirm" role="alert"><p class="lead">You said ${esc(money(w.voiceAmount))}. Is that right?</p><div class="row2"><button class="btn b-green" data-act="voiceYes">${ic('check')}Yes</button><button class="btn alt" data-act="voiceFix">${ic('edit')}Fix it</button></div></div>` : '';
    body = `<label class="q" id="qlab" for="wizInput">${esc(q)}</label>${help ? `<p class="help">${esc(help)}</p>` : ''}
      <div class="field">${input}${(t === 'text' || t === 'money') ? mic : ''}</div><div id="heard" class="help" aria-live="polite"></div>
      <div id="err" class="help" role="alert" style="color:var(--red);font-weight:700"></div>
      ${confirm}<div class="quick">${q2}${unk}${skip}</div>
      ${confirm ? '' : `<button class="btn" data-act="wizNext">Next${ic('next')}</button>`}`;
  }
  const extra = st.extra ? val(st.extra, d) : '';
  return { title, html: count + body + (extra || ''), after: () => { const i = $('#wizInput'); if (i && st.type !== 'date' && st.type !== 'time' && !w.voiceAmount) i.focus({ preventScroll: true }); } };
}
function wizNext() {
  const w = S.ui.wiz, def = WZ[w.id], st = def.steps[w.step];
  if (st.type === 'info') return advance();
  const el = $('#wizInput'); const raw = el ? el.value.trim() : '';
  const err = m => { const e = $('#err'); if (e) e.textContent = m; };
  if (st.type === 'money') {
    if (!raw) return st.allowUnknown ? err("Type an amount, or tap I don't know.") : err('Type an amount.');
    const v = K.parseMoney(raw); if (v === null || v < 0) return err('Type a number, like 45.20');
    w.data[st.key] = v;
  } else if (st.type === 'number') {
    if (!raw) return st.allowUnknown ? err("Type a number, or tap I don't know.") : err('Type a number.');
    const v = Number(raw.replace(/[%,\s]/g, '')); if (!isFinite(v) || v < 0) return err('Type a number.');
    if (st.min !== undefined && v < st.min) return err(`Use ${st.min} or more.`);
    if (st.max !== undefined && v > st.max) return err(`Use ${st.max} or less.`);
    w.data[st.key] = v;
  } else if (st.type === 'date') {
    if (!K.isDate(raw)) return st.allowUnknown ? err("Pick a date, or tap I don't know.") : err('Pick a date.');
    w.data[st.key] = raw;
  } else if (st.type === 'time') {
    if (!/^\d{2}:\d{2}$/.test(raw)) return err('Pick a time.');
    w.data[st.key] = raw;
  } else {
    if (!raw && !st.optional) return err('Type an answer.');
    w.data[st.key] = raw;
  }
  advance();
}

/* ---------- option helpers ---------- */
const yesNo = [{ v: 'yes', label: 'Yes', c: 'g' }, { v: 'no', label: 'No', c: 'r', icon: 'stop' }];
function acctOpts(filter) {
  const list = S.accounts.filter(filter || (a => a.owner !== 'child')).map(a => ({ v: a.id, label: a.name, c: 'b' }));
  return [...list, { v: null, label: 'Not sure', c: 'y' }];
}
const NEED_OPTS = [
  { v: 'groceries', label: 'Basic groceries', c: 'g', group: 'Necessary' },
  { v: 'medicine', label: 'Health care or medicine', c: 'g' },
  { v: 'housing', label: 'Housing or utilities', c: 'g' },
  { v: 'kids', label: "Children's basic needs", c: 'g' },
  { v: 'transport', label: 'Essential transportation', sub: 'Gas, bus, car repair', c: 'g' },
  { v: 'debt', label: 'Required debt payment', c: 'g' },
  { v: 'job', label: 'Materials for a job', sub: 'Only for a confirmed job', c: 'b' }
];
const WANT_OPTS = [
  { v: 'cards', label: 'Trading cards or collectibles', sub: 'Packs, slabs, boxes', c: 'r' },
  { v: 'hobby', label: 'Hobby shopping or upgrade', c: 'r' },
  { v: 'gift', label: 'A gift', c: 'r' },
  { v: 'takeout', label: 'Takeout, a treat, or an impulse buy', c: 'r' },
  { v: 'subscription', label: 'A new subscription', c: 'r' },
  { v: 'trade-new', label: 'A new trade or trading deposit', c: 'r' },
  { v: 'trade-manage', label: 'Managing a trade I already have', c: 'y' },
  { v: 'other', label: 'Something else', c: 'r' }
];
const isWant = d => d.needGroup === 'want';
const strictNow = () => K.resetInfo(S, today()).strict;

/* ---------- Can I buy this? ---------- */
WZ.buy = {
  title: d => d.urgent ? 'Urgent need' : 'Can I buy this?', summary: true, finishLabel: 'Get my answer',
  steps: [
    { key: 'item', type: 'text', short: 'Item', q: d => d.urgent ? 'What do you need?' : 'What is it?',
      extra: d => d.urgent ? '<p class="help">Urgent needs are never locked.</p>' : `<button class="btn alt" data-act="urgent" style="margin-top:18px">${ic('cross')}Urgent need? Medicine, food, housing, safety</button>` },
    { key: 'needGroup', type: 'choice', short: 'Kind', q: d => d.urgent ? 'What kind of need is it?' : 'Is it one of these needs?',
      options: d => d.urgent ? NEED_OPTS.filter(o => o.v !== 'job') : [...NEED_OPTS, { v: 'want', label: 'No. It is something I want.', c: 'r', group: 'Optional' }] },
    { key: 'wantKind', type: 'choice', short: 'Kind of want', q: 'What kind of want is it?', options: WANT_OPTS, skip: d => !isWant(d) },
    { key: 'jobName', type: 'text', short: 'Job', q: 'Which confirmed job needs this?', help: 'Example: Smith reroof', skip: d => d.needGroup !== 'job' },
    { key: 'jobConfirmed', type: 'choice', short: 'Job confirmed', q: 'Is that job confirmed?', options: yesNo, skip: d => d.needGroup !== 'job' },
    { key: 'jobFunded', type: 'choice', short: 'Funded', q: 'Is the purchase funded?', help: 'Did the customer pay, or is it in the job budget?', options: [{ v: 'yes', label: 'Yes, it is funded', c: 'g' }, { v: 'no', label: 'No', c: 'r', icon: 'stop' }, { v: 'not-sure', label: 'Not sure', c: 'y' }], skip: d => d.needGroup !== 'job' || d.jobConfirmed !== 'yes' },
    { key: 'cost', type: 'money', short: 'Full cost', q: 'What is the full cost?', help: 'Include shipping, fees, and tax.', allowUnknown: true, skip: d => d.wantKind === 'trade-manage' && isWant(d) },
    { key: 'why', type: 'text', short: 'Why', q: d => isWant(d) ? 'Why do you want it?' : 'Why do you need it?', optional: true, skip: d => d.urgent || (isWant(d) && d.wantKind === 'trade-manage') },
    { key: 'when', type: 'choice', short: 'When', q: 'When is it needed?', options: [{ v: 'today', label: 'Today', c: 'y' }, { v: 'week', label: 'This week', c: 'b' }, { v: 'later', label: 'Later', c: 'b' }, { v: 'not-sure', label: 'Not sure', c: 'y' }], skip: d => d.urgent || (isWant(d) && d.wantKind === 'trade-manage') },
    { key: 'waitId', type: 'choice', short: 'On WAIT list', q: 'Is it on your WAIT list?', options: () => [...S.wait.filter(w => w.status === 'waiting').map(w => ({ v: w.id, label: w.item, sub: `${money(w.price)} · added ${niceDate(K.dateInTZ(w.addedAt))}`, c: 'y' })), { v: null, label: 'No, not yet', c: 'r', icon: 'stop' }],
      skip: d => !isWant(d) || d.wantKind === 'trade-manage' || strictNow() || !S.wait.some(w => w.status === 'waiting') },
    { key: 'source', type: 'choice', short: 'Money', q: 'Which money would pay for it?', options: d => {
        const strict = strictNow();
        const o = [
          { v: 'essentials', label: 'Everyday essentials money', sub: 'Groceries, gas, medicine', c: 'g' },
          { v: 'bill', label: 'Money for this bill', c: 'b' },
          { v: 'spare', label: 'Spare money', sub: 'Not assigned to anything', c: 'b' },
          { v: 'allowance', label: 'My funded allowance', c: 'b' },
          { v: 'emergency', label: 'Emergency savings', c: 'y' },
          { v: 'borrow', label: 'Credit card, loan, or pay later', c: 'r', icon: 'stop' },
          { v: 'not-sure', label: 'Not sure', c: 'y' }];
        return o.filter(x => !(x.v === 'allowance' && strict) && !(isWant(d) && ['essentials', 'emergency', 'bill'].includes(x.v)) && !(x.v === 'bill' && !['housing', 'debt'].includes(d.needGroup) && !isWant(d)));
      }, skip: d => (isWant(d) && (d.wantKind === 'trade-manage' || strictNow())) || (d.needGroup === 'job' && d.jobFunded === 'yes') },
  ],
  finish(d) {
    const need = isWant(d) ? d.wantKind : d.needGroup;
    const p = { item: d.item, need, cost: d.cost ?? null, why: d.why || '', when: d.when || (d.urgent ? 'today' : null), source: d.source || (d.needGroup === 'job' ? 'job' : null), urgent: !!d.urgent, jobName: d.jobName, jobConfirmed: d.jobConfirmed, jobFunded: d.jobFunded, waitId: d.waitId || null };
    const r = K.checkPurchase(p, S, today(), now());
    const entry = { id: uid(), at: now(), input: p, answers: { ...d }, result: r, status: 'checked' };
    S.purchases.unshift(entry); if (S.purchases.length > 400) S.purchases.length = 400;
    return { screen: 'result', params: { id: entry.id }, stack: [] };
  }
};

WZ.waitAdd = {
  title: 'Add to WAIT', summary: true, finishLabel: 'Add to WAIT',
  steps: [
    { key: 'item', type: 'text', short: 'Item', q: 'What is it?' },
    { key: 'price', type: 'money', short: 'Full price', q: 'Full price?', help: 'Include shipping, fees, and tax.', allowUnknown: true },
    { key: 'reason', type: 'text', short: 'Reason', q: 'Short reason', help: 'Why do you want it?', optional: true }
  ],
  finish(d) { S.wait.unshift({ id: uid(), item: d.item, price: d.price ?? null, addedAt: now(), reason: d.reason || '', status: 'waiting' }); log('wait', `Added to WAIT: ${d.item}`); return { screen: 'wait', toast: 'Added to WAIT.' }; }
};

/* ---------- Daily check-in ---------- */
const over = d => d.followed === 'not-fully' || (d.followed === 'help' && d.helpBuy === 'yes');
WZ.checkin = {
  title: 'Daily check-in',
  steps: [
    { key: 'followed', type: 'choice', short: 'Followed plan', q: 'Did you follow your spending plan today?', options: [{ v: 'yes', label: 'Yes', c: 'g' }, { v: 'not-fully', label: 'Not fully', c: 'r', icon: 'stop' }, { v: 'help', label: 'Help me check', c: 'y' }] },
    { key: 'helpBuy', type: 'choice', short: 'Bought outside plan', q: 'Did you buy anything outside your plan today?', skip: d => d.followed !== 'help',
      help: () => { const t = today(); const c = S.purchases.filter(p => K.dateInTZ(p.at) === t); return c.length ? 'Today you checked: ' + c.map(p => p.input.item).join(', ') + '.' : 'Think about today. Cards, takeout, gifts, deals, trades.'; },
      options: [{ v: 'no', label: 'No', c: 'g', icon: 'check' }, { v: 'yes', label: 'Yes', c: 'r', icon: 'stop' }, { v: 'not-sure', label: 'Not sure', c: 'y' }] },
    { key: '_stop', type: 'info', q: 'Stop. Record it. Return it if practical. Resume.', skip: d => !over(d), html: '<div class="card c-yellow"><p class="lead say">This does not erase your progress.</p><p class="say">Let\'s write it down and make one small change.</p></div>' },
    { key: 'overItem', type: 'text', short: 'What I bought', q: 'What did you buy?', skip: d => !over(d) },
    { key: 'overCost', type: 'money', short: 'Cost', q: 'How much was it?', allowUnknown: true, skip: d => !over(d) },
    { key: 'trigger', type: 'choice', short: 'Trigger', q: 'What was happening?', help: 'This helps improve your plan. It is not a judgment.', skip: d => !over(d),
      options: [{ v: 'bored', label: 'Bored', c: 'p' }, { v: 'stressed', label: 'Stressed', c: 'p' }, { v: 'deal', label: 'Saw a deal', c: 'p' }, { v: 'gift', label: 'Wanted to give a gift', c: 'p' }, { v: 'other', label: 'Other', c: 'p' }, { v: null, label: 'Skip this', c: 'y' }] },
    { key: 'canReturn', type: 'choice', short: 'Can return', q: 'Can you return it?', skip: d => !over(d), options: [{ v: 'yes', label: 'Yes, I will return it', c: 'g' }, { v: 'no', label: 'No', c: 'b' }, { v: 'not-sure', label: 'Not sure', c: 'y' }] },
    { key: 'returnBy', type: 'date', short: 'Return by', q: 'Last day to return it?', allowUnknown: true, skip: d => !over(d) || d.canReturn !== 'yes' },
    { key: 'change', type: 'choice', short: 'One change', q: 'Pick one change to stop a repeat.', skip: d => !over(d),
      options: [{ v: 'wait-first', label: 'Put every want on WAIT first', c: 'p' }, { v: 'remove-card', label: 'Remove saved cards from shopping apps', c: 'p' }, { v: 'deal-alerts', label: 'Turn off deal alerts and emails', c: 'p' }, { v: 'alt-list', label: 'Do something from my list instead', sub: 'Organize my cards, family time, paper-trade MBS', c: 'p' }, { v: 'other', label: 'Something else', c: 'p' }] },
    { key: 'recorded', type: 'choice', short: 'Spending recorded', q: "Is today's spending recorded?", skip: () => connected(), options: [{ v: 'yes', label: 'Yes', c: 'g' }, { v: 'not-yet', label: 'Not yet', c: 'y' }, { v: 'help', label: 'Help me check', c: 'y' }] },
    { key: 'spendAmt', type: 'money', short: 'Spent today', q: 'How much did you spend today, in total?', allowUnknown: true, skip: d => connected() || d.recorded === 'yes',
      help: d => (d.recorded === 'help' ? 'Open your bank app. Add up today\'s purchases. ' : '') + (d.overItem ? `Do not include ${d.overItem}. It is already recorded.` : '') },
    { key: 'spendWhat', type: 'text', short: 'Spent on', q: 'What was it for?', optional: true, skip: d => connected() || d.recorded === 'yes' || d.spendAmt === null || d.spendAmt === 0 },
    { key: 'spendPurpose', type: 'choice', short: 'Necessary?', q: 'Was it necessary?', skip: d => connected() || d.recorded === 'yes' || d.spendAmt === null || d.spendAmt === 0,
      options: [{ v: 'essential', label: 'Necessary', c: 'g' }, { v: 'optional', label: 'Optional', c: 'r', icon: 'stop' }, { v: 'job', label: 'For a job', c: 'b' }, { v: 'unknown', label: 'Not sure', c: 'y' }] },
    { key: 'tomorrow', type: 'choice', short: 'Tomorrow', q: 'What do you need tomorrow?', options: [{ v: 'nothing', label: 'Nothing new', c: 'g' }, { v: 'groceries', label: 'Groceries', c: 'g' }, { v: 'gas', label: 'Gas', c: 'g' }, { v: 'medicine', label: 'Medicine', c: 'g' }, { v: 'bill', label: 'A bill', c: 'b' }, { v: 'other', label: 'Something else', c: 'y' }] },
    { key: 'tomorrowText', type: 'text', short: 'Tomorrow (note)', q: 'What else do you need tomorrow?', optional: true, skip: d => d.tomorrow !== 'other' }
  ],
  finish(d, w) {
    const t = w.data.date || today();
    const followed = d.followed === 'help' ? (d.helpBuy === 'yes' ? 'not-fully' : d.helpBuy === 'no' ? 'yes' : 'help') : d.followed;
    const prev = S.checkins.find(c => c.date === t);
    const entry = { date: t, at: now(), followed, answers: { ...d }, trigger: d.trigger || null, change: d.change || null, tomorrow: d.tomorrow === 'other' ? (d.tomorrowText || 'Something else') : d.tomorrow };
    if (prev) { entry.corrected = true; S.checkins = S.checkins.map(c => c.date === t ? entry : c); log('correction', `Check-in for ${niceDate(t)} corrected.`); }
    else S.checkins.unshift(entry);
    // record spending without duplicates (re-saving replaces this check-in's entries)
    S.txns = S.txns.filter(x => x.fromCheckin !== t);
    if (over(d)) {
      S.txns.unshift({ id: uid(), date: t, amount: d.overCost ?? null, desc: d.overItem, accountId: null, kind: 'purchase', status: 'posted', purpose: 'optional', fromCheckin: t, source: 'Check-in' });
      S.returns = S.returns.filter(r => r.fromCheckin !== t);
      if (d.canReturn === 'yes') S.returns.unshift({ id: uid(), item: d.overItem, amount: d.overCost ?? null, by: d.returnBy ?? null, status: 'to-return', fromCheckin: t });
    }
    if (K.isNum(d.spendAmt) && d.spendAmt > 0) S.txns.unshift({ id: uid(), date: t, amount: d.spendAmt, desc: d.spendWhat || "Today's spending", accountId: null, kind: 'purchase', status: 'posted', purpose: d.spendPurpose || 'unknown', fromCheckin: t, source: 'Check-in' });
    if (!prev) log('checkin', followed === 'yes' ? 'Check-in: followed the plan.' : followed === 'not-fully' ? 'Check-in: not fully. Recorded and resumed.' : 'Check-in done.');
    return { screen: 'checkinDone', stack: [] };
  }
};
function startCheckin() {
  const prev = S.checkins.find(c => c.date === today());
  if (prev) return go('checkinDone', {}, false);
  startWiz('checkin', {});
}

/* ---------- accounts ---------- */
const TYPE_OPTS = [
  { v: 'checking', label: 'Checking', c: 'b' }, { v: 'savings', label: 'Savings', c: 'b' }, { v: 'cash', label: 'Cash I keep', c: 'b' },
  { v: 'credit', label: 'Credit card', c: 'b' }, { v: 'loan', label: 'Loan', c: 'b' }, { v: 'brokerage', label: 'Brokerage (trading)', c: 'b' },
  { v: 'retirement', label: 'Retirement', c: 'b' }, { v: 'other', label: 'Other', c: 'b' }];
const isDebt = d => K.DEBT_TYPES.includes(d.type);
const BAL_STEPS = [
  { key: 'balance', type: 'money', short: 'Balance', q: d => isDebt(d) ? 'How much do you owe now?' : 'What is the balance now?', help: d => isDebt(d) ? 'Use the current balance on your card or loan app.' : "Use the 'available' balance in your bank app.", allowUnknown: true },
  { key: 'balanceDate', type: 'date', short: 'Balance date', q: 'When is that balance from?', defToday: true, skip: d => d.balance === null || d.balance === undefined }
];
WZ.account = {
  title: d => d.name || 'Account', summary: true, finishLabel: 'Save account',
  steps: [
    { key: 'name', type: 'text', short: 'Name', q: 'What do you call this account?', help: 'Example: Chase checking' },
    { key: 'type', type: 'choice', short: 'Type', q: 'What kind of account is it?', options: TYPE_OPTS },
    { key: 'owner', type: 'choice', short: 'Whose money', q: 'Whose money is it?', options: [{ v: 'personal', label: 'Mine', c: 'g' }, { v: 'business', label: 'My business', c: 'b' }, { v: 'child', label: "A child's (custodial)", sub: 'Never counted as yours', c: 'y' }] },
    { key: 'locked', type: 'choice', short: 'Locked', q: 'Can you take this money out today?', help: 'Collateral or credit-builder savings is locked.', options: [{ v: false, label: 'Yes', c: 'g' }, { v: true, label: 'No, it is locked', c: 'y', icon: 'pause' }], skip: d => d.type !== 'savings' || d.owner !== 'personal' },
    ...BAL_STEPS,
    { key: 'apr', type: 'number', short: 'APR', unit: '%', q: 'What is the APR (interest rate)?', help: 'Look on your statement. Example: 29.99', allowUnknown: true, max: 100, skip: d => !isDebt(d) },
    { key: 'minPayment', type: 'money', short: 'Minimum payment', q: 'What is the minimum payment?', allowUnknown: true, skip: d => !isDebt(d) },
    { key: 'minDue', type: 'date', short: 'Next payment due', q: 'When is the next payment due?', allowUnknown: true, skip: d => !isDebt(d) }
  ],
  finish(d, w) {
    const id = w.editId || uid();
    const prev = S.accounts.find(a => a.id === id);
    const a = { ...(prev || {}), ...d, id, source: 'Entered by you', lastUpdated: now() };
    if (a.balance === null || a.balance === undefined) { a.balance = null; a.balanceDate = null; }
    if (a.type !== 'savings') a.locked = false;
    S.accounts = prev ? S.accounts.map(x => x.id === id ? a : x) : [...S.accounts, a];
    if (isDebt(a) && (K.isNum(a.minPayment) || K.isDate(a.minDue))) {
      const b = S.bills.find(x => x.debtId === id);
      const nb = { ...(b || { id: uid(), status: 'unpaid', repeat: 'monthly', confirmed: true, type: 'debt', essential: true, debtId: id, accountId: null, source: 'Entered by you' }), name: a.name + ' payment', amount: a.minPayment ?? null, dueDate: a.minDue ?? null, sourceDate: today() };
      S.bills = b ? S.bills.map(x => x.id === nb.id ? nb : x) : [...S.bills, nb];
    }
    log('account', prev ? `Updated account: ${a.name}` : `Added account: ${a.name}`);
    return { screen: 'account', params: { id }, stack: [{ screen: 'money', params: {} }, { screen: 'accounts', params: {} }] };
  }
};
WZ.acctSetup = {
  title: d => d.name || 'New account', summary: true, finishLabel: 'Save',
  steps: [
    { key: '_intro', type: 'info', q: 'New account found', html: d => `<div class="card c-blue"><p class="lead say">${esc(d.name)}</p><p class="say">Balance: ${esc(money(d.balance))}</p></div><p class="say">Two quick questions so the app counts it the right way.</p>` },
    { key: 'type', type: 'choice', short: 'Type', q: 'What kind of account is it?', options: TYPE_OPTS },
    { key: 'owner', type: 'choice', short: 'Whose money', q: 'Whose money is it?', options: [{ v: 'personal', label: 'Mine', c: 'g' }, { v: 'business', label: 'My business', c: 'b' }, { v: 'child', label: "A child's (custodial)", sub: 'Never counted as yours', c: 'y' }] },
    { key: 'locked', type: 'choice', short: 'Locked', q: 'Can you take this money out today?', help: 'Collateral or credit-builder savings is locked.', options: [{ v: false, label: 'Yes', c: 'g' }, { v: true, label: 'No, it is locked', c: 'y', icon: 'pause' }], skip: d => d.type !== 'savings' || d.owner !== 'personal' },
    { key: 'apr', type: 'number', short: 'APR', unit: '%', q: 'What is the APR (interest rate)?', help: 'Look on your statement. Example: 29.99', allowUnknown: true, max: 100, skip: d => !isDebt(d) },
    { key: 'minPayment', type: 'money', short: 'Minimum payment', q: 'What is the minimum payment?', allowUnknown: true, skip: d => !isDebt(d) },
    { key: 'minDue', type: 'date', short: 'Next payment due', q: 'When is the next payment due?', allowUnknown: true, skip: d => !isDebt(d) }
  ],
  finish(d, w) {
    const a = S.accounts.find(x => x.id === w.editId); if (!a) return { screen: 'accounts' };
    const wasDebt = isDebt(a);
    Object.assign(a, { type: d.type, owner: d.owner, locked: d.type === 'savings' ? !!d.locked : false, needsSetup: false });
    if (isDebt(a)) Object.assign(a, { apr: d.apr ?? null, minPayment: d.minPayment ?? null, minDue: d.minDue ?? null });
    if (wasDebt !== isDebt(a) && K.isNum(a.balance)) a.balance = K.r2(-a.balance);
    if (isDebt(a) && (K.isNum(a.minPayment) || K.isDate(a.minDue))) {
      const b = S.bills.find(x => x.debtId === a.id);
      const nb = { ...(b || { id: uid(), status: 'unpaid', repeat: 'monthly', confirmed: true, type: 'debt', essential: true, debtId: a.id, accountId: null, source: 'Entered by you' }), name: a.name + ' payment', amount: a.minPayment ?? null, dueDate: a.minDue ?? null, sourceDate: today() };
      S.bills = b ? S.bills.map(x => x.id === nb.id ? nb : x) : [...S.bills, nb];
    }
    log('account', `Set up connected account: ${a.name}`);
    return { screen: 'home', stack: [], toast: 'Saved.' };
  }
};
WZ.balance = {
  title: d => d.name || 'Update balance', steps: BAL_STEPS,
  finish(d, w) {
    const a = S.accounts.find(x => x.id === w.editId); if (!a) return { screen: 'accounts' };
    const old = a.balance;
    Object.assign(a, { balance: d.balance ?? null, balanceDate: d.balance === null ? null : d.balanceDate, lastUpdated: now(), source: 'Entered by you' });
    log('balance', `Balance updated: ${a.name} ${money(old)} → ${money(a.balance)}`);
    return { screen: 'account', params: { id: a.id }, toast: 'Balance saved.', stack: [{ screen: 'money', params: {} }, { screen: 'accounts', params: {} }] };
  }
};

/* ---------- bills ---------- */
WZ.bill = {
  title: d => d.name || 'Bill', summary: true, finishLabel: 'Save',
  steps: [
    { key: 'name', type: 'text', short: 'Name', q: 'What is the bill called?', help: 'Example: Rent, Phone, Netflix' },
    { key: 'type', type: 'choice', short: 'Kind', q: 'What kind is it?', options: [{ v: 'bill', label: 'A bill', c: 'b' }, { v: 'subscription', label: 'A subscription', c: 'b' }, { v: 'debt', label: 'A debt payment', c: 'b' }] },
    { key: 'essential', type: 'choice', short: 'Necessary?', q: 'Is it necessary?', options: [{ v: true, label: 'Necessary', c: 'g' }, { v: false, label: 'Optional', c: 'r', icon: 'stop' }] },
    { key: 'amount', type: 'money', short: 'Amount', q: 'How much is it?', allowUnknown: true },
    { key: 'confirmed', type: 'choice', short: 'Amount from', q: 'Where is that amount from?', options: [{ v: true, label: 'A bill or statement', sub: 'Confirmed', c: 'g' }, { v: false, label: 'My guess', sub: 'Predicted', c: 'y' }], skip: d => d.amount === null || d.amount === undefined },
    { key: 'dueDate', type: 'date', short: 'Due date', q: d => d.type === 'subscription' ? 'When does it renew next?' : 'When is it due next?', allowUnknown: true },
    { key: 'repeat', type: 'choice', short: 'Repeats', q: 'How often?', options: [{ v: 'monthly', label: 'Every month', c: 'b' }, { v: 'every2weeks', label: 'Every 2 weeks', c: 'b' }, { v: 'weekly', label: 'Every week', c: 'b' }, { v: 'yearly', label: 'Every year', c: 'b' }, { v: 'once', label: 'Just once', c: 'b' }] },
    { key: 'accountId', type: 'choice', short: 'Paid from', q: 'Which account pays it?', options: () => acctOpts(a => a.owner === 'personal') },
    { key: 'status', type: 'choice', short: 'Status', q: 'Is it paid?', options: [{ v: 'unpaid', label: 'Not paid yet', c: 'b' }, { v: 'scheduled', label: 'Scheduled', sub: 'Autopay or payment set up', c: 'b' }, { v: 'paid', label: 'Paid', c: 'g' }, { v: 'unverified', label: 'Not sure', c: 'y' }] }
  ],
  finish(d, w) {
    const id = w.editId || uid(); const prev = S.bills.find(b => b.id === id);
    const b = { ...(prev || {}), ...d, id, source: 'Entered by you', sourceDate: today() };
    if (b.amount === null || b.amount === undefined) { b.amount = null; b.confirmed = false; }
    if (prev && K.isNum(prev.amount) && K.isNum(b.amount) && prev.amount !== b.amount) b.amountHistory = [...(prev.amountHistory || []), { at: today(), from: prev.amount, to: b.amount }];
    if (b.status === 'paid' && (!prev || prev.status !== 'paid')) { const p = K.markBillPaid(b, today()); Object.assign(b, p); }
    S.bills = prev ? S.bills.map(x => x.id === id ? b : x) : [...S.bills, b];
    log('bill', prev ? `Updated bill: ${b.name}` : `Added bill: ${b.name}`);
    return { screen: 'bill', params: { id }, stack: [{ screen: 'money', params: {} }, { screen: 'bills', params: {} }] };
  }
};
WZ.cancelNote = {
  title: 'Cancellation confirmed', steps: [{ key: 'note', type: 'text', q: 'Confirmation number or note', help: 'From the email or the company.', optional: true }],
  finish(d, w) { const b = S.bills.find(x => x.id === w.editId); if (b) { b.cancel = 'confirmed'; b.cancelConfirmedOn = today(); b.cancelNote = d.note || ''; log('bill', `Cancellation confirmed: ${b.name}`); } return { screen: 'bill', params: { id: w.editId } }; }
};

/* ---------- reserves, goals, payday, essentials ---------- */
WZ.reserve = {
  title: d => d.name || 'Money set aside', summary: true, finishLabel: 'Save',
  steps: [
    { key: 'kind', type: 'choice', short: 'Kind', q: 'What is this money for?', options: [{ v: 'emergency', label: 'Emergency savings', c: 'b' }, { v: 'tax', label: 'Tax set-aside', c: 'b' }, { v: 'job', label: 'Job materials', c: 'b' }, { v: 'cushion', label: 'Cash cushion', c: 'b' }, { v: 'other', label: 'Something else', c: 'b' }] },
    { key: 'name', type: 'text', short: 'Name', q: 'What do you call it?', help: 'Example: Emergency fund' },
    { key: 'amount', type: 'money', short: 'Amount', q: 'How much is set aside now?', allowUnknown: true },
    { key: 'accountId', type: 'choice', short: 'Kept in', q: 'Which account holds it?', options: () => acctOpts(a => a.owner === 'personal') }
  ],
  finish(d, w) {
    const id = w.editId || uid(); const prev = S.reserves.find(r => r.id === id);
    const r = { ...(prev || {}), ...d, id, amount: d.amount ?? null, updatedOn: today() };
    S.reserves = prev ? S.reserves.map(x => x.id === id ? r : x) : [...S.reserves, r];
    log('reserve', `${prev ? 'Updated' : 'Added'} money set aside: ${r.name} ${money(r.amount)}`);
    return { screen: 'reserves' };
  }
};
const GOAL_KIND = [{ v: 'emergency', label: 'Emergency savings', c: 'g' }, { v: 'debt', label: 'Pay down debt', c: 'g' }, { v: 'upcoming', label: 'Upcoming necessary expense', c: 'g' }, { v: 'investing', label: 'Long-term investing', c: 'g' }];
WZ.goal = {
  title: d => d.name || 'Goal', summary: true, finishLabel: 'Save goal',
  steps: [
    { key: 'kind', type: 'choice', short: 'Kind', q: 'What kind of goal?', options: GOAL_KIND },
    { key: 'name', type: 'text', short: 'Name', q: 'Name this goal', help: d => d.kind === 'debt' ? 'Example: Pay off Capital One' : 'Example: Emergency fund' },
    { key: 'target', type: 'money', short: d => d.kind === 'debt' ? 'Starting debt' : 'Target', q: d => d.kind === 'debt' ? 'How much did this debt start at?' : 'What is the target amount?', help: d => d.kind === 'investing' ? 'Your own number. Projections are only guesses.' : 'Your own number. You can change it later.', allowUnknown: true },
    { key: 'current', type: 'money', short: d => d.kind === 'debt' ? 'Debt left' : 'Saved now', q: d => d.kind === 'debt' ? 'How much is left to pay now?' : d.kind === 'investing' ? 'How much is actually invested now?' : 'How much is saved now?', help: d => d.kind === 'investing' ? 'Money moved to a brokerage but not invested does not count yet.' : 'A wishlist item you did not buy is not savings.', allowUnknown: true },
    { key: 'main', type: 'choice', short: 'Show on Home', q: 'Show this goal on Home?', options: [{ v: true, label: 'Yes, this is my main goal', c: 'g' }, { v: false, label: 'No', c: 'b' }] }
  ],
  finish(d, w) {
    const id = w.editId || uid(); const prev = S.goals.find(g => g.id === id);
    const g = { ...(prev || {}), ...d, id, target: d.target ?? null, current: d.current ?? null, updatedOn: today() };
    if (g.main) S.goals.forEach(x => x.main = false);
    S.goals = prev ? S.goals.map(x => x.id === id ? g : x) : [...S.goals, g];
    log('goal', `${prev ? 'Updated' : 'Added'} goal: ${g.name}`);
    return { screen: 'goals' };
  }
};
WZ.payday = {
  title: 'Payday', summary: true, finishLabel: 'Save',
  steps: [
    { key: 'nextDate', type: 'date', short: 'Next payday', q: 'When is your next dependable pay?', allowUnknown: true },
    { key: 'nextAmount', type: 'money', short: 'Take-home amount', q: 'How much will you take home?', help: 'After taxes. Not gross pay.', allowUnknown: true },
    { key: 'dependable', type: 'choice', short: 'Dependable', q: 'Is this pay dependable?', options: [{ v: 'yes', label: 'Yes, it is regular', c: 'g' }, { v: 'no', label: 'No, it changes', c: 'y' }] },
    { key: 'accountId', type: 'choice', short: 'Goes into', q: 'Which account does it go into?', options: () => acctOpts(a => a.owner === 'personal') }
  ],
  finish(d) { S.income = { ...S.income, ...d, nextDate: d.nextDate ?? null, nextAmount: d.nextAmount ?? null }; log('income', `Payday set: ${niceDate(S.income.nextDate)}`); return { screen: 'payday' }; }
};
WZ.essentials = {
  title: 'Everyday essentials',
  steps: [{ key: 'perWeek', type: 'money', q: 'About how much do groceries, gas, and medicine cost each week?', help: 'Your own estimate. You can change it any time.', allowUnknown: true }],
  finish(d) { S.essentials = { perWeek: d.perWeek ?? null }; log('essentials', `Weekly essentials: ${money(S.essentials.perWeek)}`); return { screen: 'payday', toast: 'Saved.' }; }
};
WZ.received = {
  title: 'Money came in',
  steps: [
    { key: 'kind', type: 'choice', short: 'Kind', q: 'What kind of money is it?', options: [{ v: 'income', label: 'Earned pay', c: 'g' }, { v: 'contract', label: 'Contract payment', sub: 'From a job you did', c: 'g' }, { v: 'transfer', label: 'Transfer between my accounts', c: 'b' }, { v: 'refund', label: 'A refund', c: 'b' }, { v: 'loan', label: 'Loan or cash advance', sub: 'Borrowed money', c: 'y' }, { v: 'investment-sale', label: 'Investment sale', c: 'y' }] },
    { key: 'amount', type: 'money', short: 'Amount', q: 'How much cleared?', help: 'Only money that has cleared. Not pending.' },
    { key: 'accountId', type: 'choice', short: 'Account', q: 'Which account is it in?', options: () => acctOpts(a => a.owner === 'personal' && K.SPEND_TYPES.includes(a.type)) },
    { key: 'jobCosts', type: 'money', short: 'Job costs', q: 'How much of it is for job costs?', help: 'Materials, crew, dump fees.', skip: d => d.kind !== 'contract' },
    { key: 'tax', type: 'money', short: 'Tax set-aside', q: 'How much will you set aside for taxes?', help: 'Ask your tax preparer for the right amount.', skip: d => d.kind !== 'contract' }
  ],
  finish(d) {
    const kind = d.kind === 'loan' ? 'cash-advance' : d.kind;
    const txn = { id: uid(), date: today(), amount: d.amount, desc: K.incomeKindLabel(kind), accountId: d.accountId, kind, status: 'posted', source: 'Entered by you' };
    S.txns.unshift(txn);
    log('income', `${K.incomeKindLabel(kind)} recorded: ${money(d.amount)}`);
    return { screen: 'plan', params: { txnId: txn.id, data: d } };
  }
};

/* ---------- spending record ---------- */
WZ.spend = {
  title: 'Add spending', summary: true, finishLabel: 'Save',
  steps: [
    { key: 'amount', type: 'money', short: 'Amount', q: 'How much?' },
    { key: 'desc', type: 'text', short: 'What', q: 'What was it?', help: 'Store name or item' },
    { key: 'date', type: 'date', short: 'Date', q: 'What day?', defToday: true },
    { key: 'kind', type: 'choice', short: 'Kind', q: 'What kind is it?', options: [{ v: 'purchase', label: 'A purchase', c: 'b' }, { v: 'refund', label: 'A refund back to me', c: 'g' }, { v: 'card-payment', label: 'Paying a credit card', sub: 'Not new spending', c: 'b' }, { v: 'transfer', label: 'Moving money between my accounts', c: 'b' }] },
    { key: 'accountId', type: 'choice', short: 'Account', q: 'Which account or card?', options: () => acctOpts(a => a.owner === 'personal') },
    { key: 'purpose', type: 'choice', short: 'Necessary?', q: 'Was it necessary?', help: 'A store name alone does not tell us. You decide.', skip: d => d.kind !== 'purchase',
      options: [{ v: 'essential', label: 'Necessary', c: 'g' }, { v: 'optional', label: 'Optional', c: 'r', icon: 'stop' }, { v: 'job', label: 'For a job', c: 'b' }, { v: 'unknown', label: 'Not sure', c: 'y' }] }
  ],
  finish(d) {
    const m = K.mergeImport(S.txns, [{ ...d, status: 'posted', source: 'Entered by you', importKey: 'manual-' + uid() }]);
    S.txns = m.list; log('spending', `Recorded: ${d.desc} ${money(d.amount)}`); return { screen: 'spending', toast: 'Saved.' };
  }
};
WZ.txnFix = {
  title: 'Fix this item',
  steps: [
    { key: 'purpose', type: 'choice', q: 'Was it necessary?', options: [{ v: 'essential', label: 'Necessary', c: 'g' }, { v: 'optional', label: 'Optional', c: 'r', icon: 'stop' }, { v: 'job', label: 'For a job', c: 'b' }, { v: 'unknown', label: 'Not sure', c: 'y' }] },
    { key: 'reason', type: 'text', q: 'Why the change?', help: 'Short reason. It is saved with the item.', optional: true }
  ],
  finish(d, w) {
    const t = S.txns.find(x => x.id === w.editId);
    if (t && t.purpose !== d.purpose) { t.corrections = [...(t.corrections || []), { at: now(), from: t.purpose, to: d.purpose, reason: d.reason || '' }]; t.purpose = d.purpose; log('correction', `Changed ${t.desc} to ${d.purpose}${d.reason ? ': ' + d.reason : ''}`); }
    return { screen: 'spending' };
  }
};

/* ---------- reset, rules, override, allowance, reminders ---------- */
WZ.reset = {
  title: 'Your 30-day reset',
  steps: [
    { key: 'startDate', type: 'date', q: 'When does your reset start?', help: 'Most people start today.', defToday: true },
    { key: '_confirm', type: 'info', q: 'Confirm your reset', next: 'Start my reset', html: d => { const end = K.addDays(d.startDate, S.rules.resetDays - 1); return `<div class="card c-purple"><dl class="kv"><dt>Starts</dt><dd>${esc(niceDate(d.startDate))}</dd><dt>Ends</dt><dd>${esc(niceDate(end))}</dd><dt>Length</dt><dd>${S.rules.resetDays} days</dd></dl></div><p class="say">During the reset, optional things wait. Necessary things stay open.</p>`; } }
  ],
  finish(d) { S.reset.startDate = d.startDate; log('rule', `Reset start confirmed: ${niceDate(d.startDate)}. Ends ${niceDate(K.addDays(d.startDate, S.rules.resetDays - 1))}.`, { policy: true, reason: 'First setup' }); return { screen: 'home', stack: [], toast: 'Reset started.' }; }
};
const RULE_FIELDS = [{ v: 'resetDays', label: 'Reset length', c: 'p' }, { v: 'waitHours', label: 'WAIT time', c: 'p' }, { v: 'startDate', label: 'Reset start date', c: 'p' }];
WZ.rule = {
  title: 'Change a rule',
  steps: [
    { key: 'field', type: 'choice', q: 'Which rule?', options: RULE_FIELDS },
    { key: 'days', type: 'number', q: 'New reset length (days)', unit: 'days', min: 1, max: 365, skip: d => d.field !== 'resetDays' },
    { key: 'hours', type: 'number', q: 'New WAIT time (hours)', unit: 'hours', min: 1, max: 2000, skip: d => d.field !== 'waitHours' },
    { key: 'start', type: 'date', q: 'New reset start date', skip: d => d.field !== 'startDate' },
    { key: '_effect', type: 'info', q: 'What this changes', html: d => `<div class="card c-yellow"><p class="lead say">${esc(ruleEffect(d))}</p></div><p class="help">This is your personal rule, not a medical or scientific rule.</p>` },
    { key: 'reason', type: 'text', q: 'Why are you changing it?', help: 'A short reason is saved in your history.' }
  ],
  finish(d) {
    const from = d.field === 'startDate' ? S.reset.startDate : S.rules[d.field];
    const to = d.field === 'resetDays' ? d.days : d.field === 'waitHours' ? d.hours : d.start;
    if (d.field === 'startDate') S.reset.startDate = to; else S.rules[d.field] = to;
    log('rule', `${RULE_FIELDS.find(f => f.v === d.field).label}: ${from ?? 'not set'} → ${to}`, { policy: true, reason: d.reason, effective: today() });
    return { screen: 'rules', toast: 'Rule changed and recorded.' };
  }
};
function ruleEffect(d) {
  if (d.field === 'resetDays') { const s = S.reset.startDate; return s ? `Your reset would end on ${niceDate(K.addDays(s, d.days - 1))} instead of ${niceDate(K.addDays(s, S.rules.resetDays - 1))}.` : `Your reset will last ${d.days} days.`; }
  if (d.field === 'waitHours') return `Optional items would wait ${d.hours} hours instead of ${S.rules.waitHours}. A timer never approves a purchase by itself.`;
  return `Your reset would run ${niceDate(d.start)} to ${niceDate(K.addDays(d.start, S.rules.resetDays - 1))}.`;
}
WZ.override = {
  title: 'Override',
  steps: [{ key: 'reason', type: 'text', q: 'Why are you overriding your rule?', help: 'You are in control. The reason is saved in your history.' }],
  finish(d, w) {
    const p = S.purchases.find(x => x.id === w.editId);
    if (p) { p.status = 'override'; p.override = { at: now(), reason: d.reason }; log('override', `Override: ${p.input.item} ${money(p.input.cost)}. Reason: ${d.reason}`, { policy: true, reason: d.reason }); }
    return { screen: 'result', params: { id: w.editId }, stack: [], toast: 'Recorded.' };
  }
};
WZ.allowance = {
  title: 'Funded allowance',
  steps: [{ key: 'amount', type: 'money', q: 'How much did you move into your allowance?', help: 'Only money already moved. Not bill money, savings, or borrowing.' }],
  finish(d) { S.allowance = { amount: d.amount, fundedOn: today() }; log('allowance', `Allowance funded: ${money(d.amount)}`); return { screen: 'allowance' }; }
};
WZ.reminders = {
  title: 'Reminder times', summary: true, finishLabel: 'Save',
  steps: [
    { key: 'morningTime', type: 'time', short: 'Morning goals time', q: 'What time should I show you today\'s goals?', help: 'One short morning reminder.' },
    { key: 'reminderTime', type: 'time', short: 'Check-in time', q: 'What time should I remind you to check in?', help: 'Evening works well for most people.' },
    { key: 'quietStart', type: 'time', short: 'Quiet from', q: 'Quiet hours start at?' },
    { key: 'quietEnd', type: 'time', short: 'Quiet until', q: 'Quiet hours end at?' }
  ],
  finish(d) { Object.assign(S.settings, d); log('settings', `Reminders: morning ${d.morningTime}, check-in ${d.reminderTime}, quiet ${d.quietStart}–${d.quietEnd}`); return { screen: 'settings' }; }
};

/* ================= screens ================= */
const SCREENS = {};
const rowBtn = (act, attrs, c, icon, label, sub, right) => `<button class="rowbtn" data-act="${act}" ${attrs}><span class="ri ${c}">${ic(icon)}</span><span class="grow">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}${right ? `<span style="display:flex;margin-top:6px">${right}</span>` : ''}</span>${ic('next')}</button>`;
function moreBox(label, inner) { return `<details class="more"><summary>${ic('info')}${esc(label)}</summary>${inner}</details>`; }

SCREENS.welcome = () => ({ title: "Kade's Money Rules", noBack: true, html: `
  <h2>Hi Kade.</h2>
  <div class="rule"><span class="ico">${ic('stop')}</span><div><strong>IF IT IS OPTIONAL, IT WAITS.</strong><span>Your main rule.</span></div></div>
  <p class="lead">This app helps you protect bills, wait on wants, and build savings.</p>
  <p class="say">You can start with your real money, or look at a demo first.</p>
  <button class="btn b-green big" data-act="startReal">${ic('check')}Start with my real money</button>
  <button class="btn alt big" data-act="startDemo">${ic('pause')}Look at a demo first</button>
  ${moreBox('Is my information private?', '<p>Your information is saved in this app\'s private storage under your Claude account, and on this device. People you share the app with cannot see it. The app never asks for bank passwords.</p>')}` });

SCREENS.home = () => {
  const t = today(); const rs = K.resetInfo(S, t); const na = K.nextAction(S, t, now());
  const pic = K.moneyPicture(S, t); const fund = K.billFunding(S, t);
  const resetLine = rs.status === 'active' ? `Reset day ${rs.day} of ${rs.len}. Ends ${niceDate(rs.end)}.` : rs.status === 'not-set' ? 'Reset start date not set yet.' : rs.status === 'upcoming' ? `Reset starts ${niceDate(rs.start)}.` : `Reset finished. ${rs.phase}`;
  const naCard = na.done
    ? `<section class="card c-green"><div class="chead">${ic('check')}Next action</div><p class="lead say">Done for today.</p><p class="small soft say">Nothing else needs you right now.</p></section>`
    : `<section class="card c-${na.color}"><div class="chead">${ic(ICON[na.color])}Next action</div><p class="lead say">${esc(na.text)}</p><button class="btn b-${na.color}" data-act="doNext">Do it now${ic('next')}</button></section>`;
  let prot;
  if (pic.status === 'unknown') {
    prot = `<p class="lead say">We need ${pic.missing.length === 1 ? 'one thing' : pic.missing.length + ' things'} first.</p><p class="say">${esc(pic.missing[0].text)}</p><p class="small soft">No spending number is shown until balances and bills are known.</p>`;
  } else {
    const shortTxt = pic.status === 'shortfall' ? `<dt class="total">Short before payday</dt><dd class="total t-yellow">${money(-pic.free)}</dd>` : `<dt class="total">Free until payday</dt><dd class="total">${money(pic.free)}</dd>`;
    prot = `<dl class="kv"><dt>Bills before payday</dt><dd>${money(pic.commitments)}</dd><dt>Everyday essentials</dt><dd>${money(pic.essentials)}</dd><dt>Set aside</dt><dd>${money(pic.reserves + pic.allowance)}</dd>${shortTxt}</dl>
      ${pic.status === 'shortfall' ? `<p class="say"><b>Short by ${money(-pic.free)}.</b> Next: pay necessary bills first, and pause all optional spending.</p>` : ''}`;
  }
  const upcoming = S.bills.filter(b => b.status !== 'paid' && K.isDate(b.dueDate)).sort((a, b) => a.dueDate < b.dueDate ? -1 : 1).slice(0, 3);
  const bl = upcoming.length ? `<ul class="list">${upcoming.map(b => { const v = K.billView(b, t); return `<li><div class="grow"><b>${esc(b.name)}</b> · ${esc(money(b.amount))}<div class="small soft">${esc(v.when)}</div><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">${b.essential !== false ? tag('green', 'Necessary') : tag('red', 'Optional')}${tag(statusColor(fund[b.id]), fund[b.id] === 'Covered' ? 'Money: covered' : 'Money: ' + fund[b.id].toLowerCase())}</div></div></li>`; }).join('')}</ul>` : '';
  const g = S.goals.find(x => x.main) || S.goals[0];
  let prog;
  if (!g) prog = `<p class="say">Add one goal to track.</p><button class="btn alt" data-act="go" data-to="goals">${ic('plus')}Add a goal</button>`;
  else {
    const pr = K.goalProgress(g);
    prog = `<p class="lead say">${esc(g.name)}</p>${pr === null ? `<p>${tag('yellow', 'Needs checking')}</p><p class="small soft">Add the target and current amount.</p>` : `<div class="bar" role="img" aria-label="${Math.round(pr * 100)} percent"><i style="width:${(pr * 100).toFixed(1)}%"></i></div><p class="say">${g.kind === 'debt' ? `${money(g.target - g.current)} paid of ${money(g.target)}` : `${money(g.current)} of ${money(g.target)}`} · ${Math.round(pr * 100)}%</p>`}`;
  }
  return { title: "Kade's Money Rules", noBack: true, html: `
    <div class="rule"><span class="ico">${ic('stop')}</span><div><strong>IF IT IS OPTIONAL, IT WAITS.</strong><span>${esc(resetLine)}</span></div></div>
    ${naCard}
    <button class="btn big alt" data-act="nav" data-to="buy"><span class="ri y" style="width:48px;height:48px;border-radius:12px;display:grid;place-items:center">${ic('bag')}</span>CAN I BUY THIS?</button>
    <button class="btn big alt" data-act="nav" data-to="checkin"><span class="ri p" style="width:48px;height:48px;border-radius:12px;display:grid;place-items:center">${ic('list')}</span>DAILY CHECK-IN</button>
    <button class="btn big alt" data-act="nav" data-to="money"><span class="ri b" style="width:48px;height:48px;border-radius:12px;display:grid;place-items:center">${ic('wallet')}</span>MY MONEY</button>
    <section class="card c-blue"><div class="chead">${ic('env')}Money protected ${pic.status === 'unknown' ? tag('yellow', 'Needs checking') : pic.status === 'shortfall' ? tag('yellow', 'Short') : tag('green', 'Verified')}</div>${prot}${bl}
      <button class="btn alt" data-act="${pic.status === 'unknown' ? 'fixMissing' : 'go'}" data-to="protected">${pic.status === 'unknown' ? 'Fix this' : 'See details'}${ic('next')}</button></section>
    <section class="card"><div class="chead">${ic('up')}My progress ${tag('purple', `${K.daysOnPlan(S)} days on plan`)}</div>
      ${(() => { const dg = K.dailyGoals(S, t), wg = K.weeklyGoals(S, t); return `<dl class="kv"><dt>Today's goals</dt><dd>${dg.done} of ${dg.total} done</dd><dt>This week</dt><dd>${wg.done} of ${wg.total} on track</dd></dl><button class="btn b-purple" data-act="go" data-to="goalsToday">${ic('list')}My goals${ic('next')}</button>`; })()}
      ${prog}</section>` };
};

SCREENS.wiz = wizScreen;

SCREENS.result = p => {
  const e = S.purchases.find(x => x.id === p.id); if (!e) return SCREENS.home();
  const r = e.result; const it = e.input;
  const onWait = e.waitItemId && S.wait.find(w => w.id === e.waitItemId);
  const needTag = r.necessity === 'Necessary' || r.necessity === 'Needed for a job' ? tag('green', r.necessity) : r.necessity === 'Optional' ? tag('red', 'Optional') : tag('yellow', r.necessity);
  const fundTag = r.color === 'green' ? tag('blue', r.funding) : tag('yellow', r.funding);
  let actions = '';
  if (e.status === 'override') actions += `<div class="card"><p class="say"><b>Override recorded.</b> Reason: ${esc(e.override.reason)}</p></div>`;
  if (r.color === 'red' && e.status !== 'override') {
    actions += onWait ? `<div class="card c-yellow"><p class="lead say">${ic('pause')} On your WAIT list.</p></div>` : `<button class="btn b-yellow" data-act="addWait" data-id="${e.id}">${ic('pause')}Add to WAIT</button>`;
    actions += `<div class="card"><h3>Do this instead</h3><ul class="list"><li>${ic('list')}<span class="say">Organize the cards I own.</span></li><li>${ic('list')}<span class="say">Write a note or spend time with my family.</span></li><li>${ic('list')}<span class="say">Use supplies I already have.</span></li><li>${ic('list')}<span class="say">Study and paper-trade MBS.</span></li></ul></div>`;
    actions += `<div class="card"><h3>What made you want it?</h3><p class="help">Optional. It helps your plan.</p><div class="quick">${['Bored', 'Stressed', 'Saw a deal', 'Wanted to give a gift', 'Other'].map(x => `<button data-act="trigger" data-id="${e.id}" data-v="${x}" ${e.trigger === x ? 'aria-pressed="true" style="border-color:var(--ink);box-shadow:inset 0 0 0 2px var(--ink)"' : ''}>${x}</button>`).join('')}</div></div>`;
  }
  if (r.color === 'yellow') {
    if (r.fix) actions += `<button class="btn b-yellow" data-act="go" data-to="${esc(r.fix.go)}" data-id="${esc(r.fix.id || '')}">${esc(r.fix.text)}${ic('next')}</button>`;
    if (r.necessity === 'Necessary' && e.status !== 'need-recorded') actions += `<button class="btn alt" data-act="recordNeed" data-id="${e.id}">${ic('edit')}Record this need${r.shortfall ? ' and shortfall' : ''}</button>`;
    if (e.status === 'need-recorded') actions += `<div class="card c-blue"><p class="say">${ic('env')} Need recorded${r.shortfall ? `. Shortfall: ${money(r.shortfall)}` : ''}.</p></div>`;
  }
  if (r.color === 'green') actions += e.status === 'bought' ? `<div class="card c-green"><p class="say">${ic('check')} Recorded as bought.</p></div>` : `<button class="btn b-green" data-act="bought" data-id="${e.id}">${ic('check')}I bought it. Record it.</button>`;
  actions += `<button class="btn alt" data-act="recheck" data-id="${e.id}">${ic('edit')}Change an answer</button><button class="btn alt" data-act="nav" data-to="home">${ic('home')}Done</button>`;
  if (r.color === 'red' && e.status !== 'override') actions += moreBox('More', `<p class="help">You stay in control. An override is recorded with your reason.</p><button class="btn alt" data-act="override" data-id="${e.id}">${ic('edit')}Override with a reason</button>`);
  return { title: 'Your answer', html: `
    <div class="plate p-${r.color}" role="status"><div class="big">${ic(ICON[r.color])}</div><strong>${esc(r.title)}</strong><p>${esc(r.reason)}</p></div>
    <div class="card"><dl class="kv"><dt>Item</dt><dd>${esc(it.item)}</dd><dt>Full cost</dt><dd>${esc(it.need === 'trade-manage' ? '—' : money(it.cost))}</dd><dt>Need</dt><dd>${needTag}</dd><dt>Money</dt><dd>${fundTag}</dd>${r.shortfall ? `<dt>Short by</dt><dd>${money(r.shortfall)}</dd>` : ''}</dl></div>
    ${actions}` };
};

SCREENS.checkinDone = () => {
  const c = S.checkins.find(x => x.date === today());
  return { title: 'Daily check-in', html: `<div class="done"><div class="big">${ic('check')}</div><h2>Done for today.</h2><p class="say">${K.daysOnPlan(S)} days on plan so far.</p>
    ${c && c.followed === 'not-fully' ? '<p class="say">You recorded it and resumed. That counts.</p>' : ''}</div>
    <button class="btn" data-act="nav" data-to="home">${ic('home')}Home</button>
    ${K.reviewItems(S, today()).length ? `<button class="btn b-yellow" data-act="go" data-to="review">${ic('pause')}Review ${K.reviewItems(S, today()).length} bank items</button>` : ''}
    ${c ? `<button class="btn alt" data-act="fixCheckin">${ic('edit')}Fix an answer</button>` : ''}` };
};

SCREENS.money = () => {
  const rs = K.resetInfo(S, today());
  const waiting = S.wait.filter(w => w.status === 'waiting').length;
  return { title: 'My money', html: `<h2>My money</h2>
    ${rowBtn('go', 'data-to="protected"', 'b', 'env', 'Money protected', 'Bills, set-aside money, and what is free')}
    ${rowBtn('go', 'data-to="connect"', bank.status && bank.status.connected ? (bank.status.error ? 'y' : 'g') : 'b', 'lock', 'Bank connections', bank.status && bank.status.connected ? (bank.status.error ? 'Needs checking' : 'Connected · updated ' + niceTime(bank.status.lastSuccess)) : 'Not connected')}
    ${K.reviewItems(S, today()).length ? rowBtn('go', 'data-to="review"', 'y', 'pause', 'Review bank items', K.reviewItems(S, today()).length + ' to label') : ''}
    ${rowBtn('go', 'data-to="accounts"', 'b', 'wallet', 'Accounts', `${S.accounts.length} account${S.accounts.length === 1 ? '' : 's'}`)}
    ${rowBtn('go', 'data-to="bills"', 'b', 'cal', 'Bills and subscriptions', `${S.bills.length} item${S.bills.length === 1 ? '' : 's'}`)}
    ${rowBtn('go', 'data-to="reserves"', 'b', 'lock', 'Money set aside', 'Emergency, tax, job money')}
    ${rowBtn('go', 'data-to="payday"', 'b', 'env', 'Payday and money in', S.income.nextDate ? 'Next payday ' + niceDate(S.income.nextDate) : 'Not set')}
    ${rowBtn('go', 'data-to="goals"', 'g', 'up', 'Goals', `${S.goals.length} goal${S.goals.length === 1 ? '' : 's'}`)}
    ${rowBtn('go', 'data-to="debts"', 'b', 'env', 'Debts', 'Highest interest first')}
    ${rowBtn('go', 'data-to="spending"', 'b', 'list', 'Spending record', 'What I spent')}
    ${rowBtn('go', 'data-to="wait"', 'y', 'pause', 'WAIT list', `${waiting} waiting`)}
    ${!rs.strict ? rowBtn('go', 'data-to="allowance"', 'b', 'wallet', 'Allowance', S.allowance.amount !== null ? money(S.allowance.amount) : 'Not funded') : ''}
    ${rowBtn('go', 'data-to="goalsToday"', 'p', 'list', "Today's and this week's goals", (() => { const dg = K.dailyGoals(S, today()); return dg.done + ' of ' + dg.total + ' done today'; })())}
    ${rowBtn('go', 'data-to="weekly"', 'p', 'list', 'Weekly money check', 'Saturday review')}
    ${rowBtn('go', 'data-to="rules"', 'p', 'list', 'My rules', 'Reset and WAIT rules')}
    ${rowBtn('go', 'data-to="history"', 'p', 'list', 'History', 'Changes and records')}
    ${rowBtn('go', 'data-to="settings"', 'n', 'gear', 'Settings', 'Text size, voice, export, privacy')}` };
};

SCREENS.protected = () => {
  const t = today(); const pic = K.moneyPicture(S, t); const fund = K.billFunding(S, t);
  const ws = K.weekStart(t);
  const spent = K.spentTotal(S.txns.filter(x => K.isNum(x.amount)), ws, t);
  const unknownSpend = S.txns.some(x => x.date >= ws && !K.isNum(x.amount));
  const miss = pic.missing.map(m => `<button class="rowbtn" data-act="go" data-to="${esc(m.go)}" data-id="${esc(m.id || '')}"><span class="ri y">${ic('pause')}</span><span class="grow">${esc(m.text)}</span>${ic('next')}</button>`).join('');
  const bills = pic.dueBills.filter(b => K.isDate(b.dueDate)).sort((a, b) => a.dueDate < b.dueDate ? -1 : 1).map(b => `<li><div class="grow"><b>${esc(b.name)}</b><div class="small soft">${esc(K.billView(b, t).when)} · ${esc(b.status === 'scheduled' ? 'Scheduled' : 'Not paid')}</div></div><div class="amt">${money(b.amount)}<div>${tag(statusColor(fund[b.id]), fund[b.id])}</div></div></li>`).join('');
  return { title: 'Money protected', html: `<h2>Money protected</h2>
    ${pic.status === 'unknown' ? `<div class="card c-yellow"><p class="lead say">We need a few things before showing free money.</p><p class="small say">Unknown numbers stay unknown. They are never counted as zero.</p></div>${miss}` : ''}
    <section class="card c-blue"><h3>${ic('env')} Cash that must leave before payday</h3><p class="small soft">Until ${esc(niceDate(pic.horizon))}${pic.paydayKnown ? ' (payday)' : ' (2 weeks — no payday set)'}</p>
      <ul class="list">${bills || '<li class="soft">No bills due before then.</li>'}</ul>
      <dl class="kv"><dt>Bills</dt><dd>${money(pic.commitments)}</dd><dt>Everyday essentials (${pic.days} days)</dt><dd>${money(pic.essentials)}</dd></dl></section>
    <section class="card"><h3>${ic('lock')} Set aside — not spendable</h3><ul class="list">${S.reserves.map(r => `<li><span class="grow">${esc(r.name)}</span><span class="amt">${money(r.amount)}</span></li>`).join('') || '<li class="soft">Nothing set aside yet.</li>'}${K.isNum(S.allowance.amount) ? `<li><span class="grow">Funded allowance</span><span class="amt">${money(S.allowance.amount)}</span></li>` : ''}</ul></section>
    <section class="card"><h3>The math</h3><dl class="kv"><dt>Spendable cash (verified)</dt><dd>${money(pic.cash)}</dd><dt>− Bills before payday</dt><dd>${money(pic.commitments)}</dd><dt>− Everyday essentials</dt><dd>${money(pic.essentials)}</dd><dt>− Set aside</dt><dd>${pic.reserves === null ? 'Needs checking' : money(pic.reserves + pic.allowance)}</dd>
      <dt class="total">${pic.status === 'shortfall' ? 'Short by' : 'Free until payday'}</dt><dd class="total">${pic.free === null ? 'Needs checking' : money(Math.abs(pic.free))}</dd></dl>
      ${pic.status === 'shortfall' ? '<p class="say"><b>Next:</b> pay necessary bills first. Pause all optional spending. Add a note to your weekly check.</p>' : ''}</section>
    <section class="card c-purple"><h3>${ic('list')} What I spent this week</h3><p class="lead">${money(spent)}${unknownSpend ? ' + items with unknown amounts' : ''}</p><p class="small soft">Credit card purchases count here once. Paying the card later is cash leaving, not new spending.</p></section>
    ${moreBox('What counts as spendable?', '<p>Only your own checking, savings, and cash accounts with a recent balance. Not counted: credit limits, child or custodial money, business money, locked savings, brokerage money, unsettled trades, and money you expect but have not received.</p><p>Use the "available" balance from your bank app so pending charges are not subtracted twice.</p>')}` };
};

SCREENS.accounts = () => {
  const t = today();
  const rows = S.accounts.map(a => {
    const st = K.balanceStatus(a, t); const why = K.whyNotSpendable(a);
    return rowBtn('go', `data-to="account" data-id="${esc(a.id)}"`, K.isSpendable(a) ? 'g' : 'n', K.isSpendable(a) ? 'wallet' : 'lock', a.name, `${isDebt(a) ? 'Owed ' + money(a.balance) : money(a.balance)} · ${why ? 'Not spendable' : 'Spendable'} · ${a.connected ? 'Connected' : 'Typed in'}`, `<span style="display:flex;gap:6px;flex-wrap:wrap">${tag(statusColor(st), st)}${a.connProblem ? tag('yellow', 'Connection problem') : ''}${a.needsSetup ? tag('blue', 'New: check it') : ''}</span>`);
  }).join('');
  return { title: 'Accounts', html: `<h2>Accounts</h2>${rows || '<div class="empty">No accounts yet. Add your checking account first.</div>'}
    <button class="btn" data-act="newAccount">${ic('plus')}Add an account</button>
    <button class="btn alt" data-act="go" data-to="connect">${ic('lock')}Bank connections</button>
    ${moreBox('About connections', '<p>Connected accounts update from SimpleFIN, usually once a day. Accounts that cannot connect stay typed in. A recent update time does not prove the balance is current. Check the balance date.</p>')}` };
};
SCREENS.account = p => {
  const a = S.accounts.find(x => x.id === p.id); if (!a) return SCREENS.accounts();
  const t = today(); const st = K.balanceStatus(a, t); const why = K.whyNotSpendable(a);
  const row = (label, value, key) => `<li><div class="grow"><div class="soft small">${esc(label)}</div><b>${esc(value)}</b></div>${key ? `<button class="hbtn" data-act="editField" data-w="account" data-id="${esc(a.id)}" data-k="${key}">${ic('edit')}Change</button>` : ''}</li>`;
  return { title: a.name, html: `<h2>${esc(a.name)}</h2>
    <div class="card ${st === 'Verified' ? 'c-green' : 'c-yellow'}"><div class="chead">${ic(st === 'Verified' ? 'check' : 'pause')}Balance ${tag(statusColor(st), st)}</div><p class="lead say">${esc(money(a.balance))}</p><p class="small soft">Balance date: ${esc(a.balanceDate ? niceDate(a.balanceDate) : 'Unknown')}</p>
    ${a.connected ? '<p class="small soft">This balance comes from your bank.</p>' : `<button class="btn b-blue" data-act="editField" data-w="balance" data-id="${esc(a.id)}">${ic('edit')}Update balance</button>`}</div>
    ${a.needsSetup ? `<button class="btn b-blue" data-act="go" data-to="acctSetup" data-id="${esc(a.id)}">Check this new account</button>` : ''}
    ${why ? `<div class="card"><p class="say">${ic('lock')} ${esc(why)}</p></div>` : ''}
    <div class="card"><ul class="list">
      ${row('Name', a.name, 'name')}${row('Type', TYPE_OPTS.find(o => o.v === a.type)?.label || a.type, 'type')}${row('Whose money', { personal: 'Mine', business: 'My business', child: "A child's" }[a.owner] || a.owner, 'owner')}
      ${a.type === 'savings' && a.owner === 'personal' ? row('Can take out today', a.locked ? 'No, locked' : 'Yes', 'locked') : ''}
      ${isDebt(a) ? row('APR', K.isNum(a.apr) ? a.apr + '%' : 'APR missing', 'apr') + row('Minimum payment', money(a.minPayment), 'minPayment') + row('Next payment due', a.minDue ? niceDate(a.minDue) : 'Needs checking', 'minDue') : ''}
      ${row('Source', a.source || 'Entered by you')}${row('Connection', a.connected ? 'Connected (read-only)' : 'Typed in by you')}${a.connected ? row('Last successful bank update', niceTime(a.lastRetrieval)) : row('Last updated', niceTime(a.lastUpdated))}${a.connProblem ? row('Problem', a.connProblem) : ''}
    </ul></div>
    ${moreBox('More', `<p class="help">A recent update time does not prove the balance is current. Only the balance date tells you that.</p><button class="btn alt" data-act="askDelete" data-kind="accounts" data-id="${esc(a.id)}">Delete this account</button>`)}` };
};

SCREENS.bills = () => {
  const t = today(); const fund = K.billFunding(S, t);
  const norm = s => s.toLowerCase().replace(/[^a-z]/g, '');
  const dupes = new Set(); const seen = {};
  S.bills.forEach(b => { const n = norm(b.name); if (seen[n]) { dupes.add(b.id); dupes.add(seen[n]); } else seen[n] = b.id; });
  const sorted = [...S.bills].sort((a, b) => (a.dueDate || '9') < (b.dueDate || '9') ? -1 : 1);
  const item = b => { const v = K.billView(b, t); const up = b.amountHistory && b.amountHistory.length && b.amountHistory.at(-1).to > b.amountHistory.at(-1).from;
    return rowBtn('go', `data-to="bill" data-id="${esc(b.id)}"`, v.label === 'Needs checking' ? 'y' : b.status === 'paid' ? 'g' : 'b', v.label === 'Needs checking' ? 'pause' : b.status === 'paid' ? 'check' : 'env', b.name,
      `${money(b.amount)}${v.predicted ? ' (predicted)' : ''} · ${v.when || 'No date'}${b.cancel === 'requested' ? ' · Cancel requested' : b.cancel === 'confirmed' ? ' · Canceled (confirmed)' : ''}${dupes.has(b.id) ? ' · Possible duplicate' : ''}${up ? ' · Price went up' : ''}`,
      `<span>${tag(statusColor(v.label === 'Needs checking' ? 'Needs' : fund[b.id]), v.label === 'Needs checking' ? 'Check' : fund[b.id])}</span>`); };
  const bills = sorted.filter(b => b.type !== 'subscription'), subs = sorted.filter(b => b.type === 'subscription');
  const rets = S.returns.filter(r => r.status !== 'done');
  return { title: 'Bills', html: `<h2>Bills and subscriptions</h2>
    <h3>Bills</h3>${bills.map(item).join('') || '<div class="empty">No bills yet.</div>'}
    <button class="btn" data-act="newBill">${ic('plus')}Add a bill or subscription</button>
    <h3>Subscriptions and renewals</h3>${subs.map(item).join('') || '<div class="empty">No subscriptions listed.</div>'}
    ${subs.length ? `<p class="small soft">Yearly cost of subscriptions: ${money(K.sum(subs.filter(s => s.cancel !== 'confirmed').map(s => K.isNum(s.amount) ? s.amount * ({ monthly: 12, weekly: 52, every2weeks: 26, yearly: 1, once: 1 }[s.repeat] || 12) : null)))}</p>` : ''}
    <h3>Returns and refunds</h3>${rets.map(r => `<div class="card c-yellow"><p class="say"><b>${esc(r.item)}</b> · ${money(r.amount)}</p><p class="small">${r.status === 'returned' ? 'Returned. Waiting for refund.' : 'Return by ' + (r.by ? niceDate(r.by) : 'date unknown')}</p><div class="row2">${r.status === 'to-return' ? `<button class="btn alt" data-act="ret" data-id="${r.id}" data-v="returned">Returned it</button>` : ''}<button class="btn alt" data-act="ret" data-id="${r.id}" data-v="done">Refund received</button></div></div>`).join('') || '<div class="empty">Nothing to return.</div>'}` };
};
SCREENS.bill = p => {
  const b = S.bills.find(x => x.id === p.id); if (!b) return SCREENS.bills();
  const t = today(); const v = K.billView(b, t); const fund = K.billFunding(S, t)[b.id];
  const acct = S.accounts.find(a => a.id === b.accountId);
  const row = (label, value, key) => `<li><div class="grow"><div class="soft small">${esc(label)}</div><b>${esc(value)}</b></div>${key ? `<button class="hbtn" data-act="editField" data-w="bill" data-id="${esc(b.id)}" data-k="${key}">${ic('edit')}Change</button>` : ''}</li>`;
  const cancel = b.type === 'subscription' ? `<div class="card"><h3>Cancellation</h3><p class="say">${b.cancel === 'confirmed' ? `Confirmed on ${niceDate(b.cancelConfirmedOn)}${b.cancelNote ? '. Note: ' + esc(b.cancelNote) : ''}` : b.cancel === 'requested' ? `Requested on ${niceDate(b.cancelRequestedOn)}. Not confirmed yet.` : 'Active.'}</p>
    ${b.cancel !== 'requested' && b.cancel !== 'confirmed' ? `<button class="btn alt" data-act="cancelReq" data-id="${b.id}">I asked to cancel</button>` : ''}${b.cancel !== 'confirmed' ? `<button class="btn alt" data-act="cancelConf" data-id="${b.id}">Cancellation is confirmed</button>` : ''}
    <p class="help">Charges stopping does not prove it is canceled. Keep the confirmation.</p></div>` : '';
  return { title: b.name, html: `<h2>${esc(b.name)}</h2>
    <div class="card c-blue"><div class="chead">${ic('env')}${esc(v.when || 'No due date')}</div><p class="lead say">${esc(money(b.amount))}${v.predicted ? ' (predicted)' : ''}</p>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${b.essential !== false ? tag('green', 'Necessary') : tag('red', 'Optional')}${tag(statusColor(v.label === 'Needs checking' ? 'Needs' : 'x'), 'Status: ' + v.label)}${tag(statusColor(fund), 'Money: ' + fund)}</div>
      ${v.note ? `<p class="say"><b>${esc(v.note)}</b></p>` : ''}</div>
    ${b.status !== 'paid' ? `<button class="btn b-green" data-act="billPaid" data-id="${b.id}">${ic('check')}I paid it</button>` : ''}
    ${b.status !== 'scheduled' && b.status !== 'paid' ? `<button class="btn alt" data-act="billStatus" data-id="${b.id}" data-v="scheduled">It is scheduled</button>` : ''}
    ${b.lastPaidOn ? `<p class="small soft">Last paid ${niceDate(b.lastPaidOn)} (for ${niceDate(b.lastPaidDue)}).</p>` : ''}
    ${cancel}
    <div class="card"><ul class="list">${row('Amount', money(b.amount), 'amount')}${row('Due date', b.dueDate ? niceDate(b.dueDate) : 'Needs checking', 'dueDate')}${row('Repeats', { monthly: 'Every month', every2weeks: 'Every 2 weeks', weekly: 'Every week', yearly: 'Every year', once: 'Just once' }[b.repeat] || 'Not set', 'repeat')}
      ${row('Paid from', acct ? acct.name : 'Not sure', 'accountId')}${row('Necessary', b.essential !== false ? 'Yes' : 'No', 'essential')}${row('Status', v.label, 'status')}${row('Source', `${b.source || 'Entered by you'} · ${b.sourceDate ? niceDate(b.sourceDate) : ''}`)}</ul></div>
    ${moreBox('More', `<p class="help">Marking a bill paid only records it here. It does not send a payment.</p><button class="btn alt" data-act="askDelete" data-kind="bills" data-id="${esc(b.id)}">Delete this bill</button>`)}` };
};

SCREENS.reserves = () => ({ title: 'Money set aside', html: `<h2>Money set aside</h2><p class="say">This money has a job. It is never counted as spending money.</p>
  ${S.reserves.map(r => rowBtn('editAll', `data-w="reserve" data-id="${esc(r.id)}"`, 'b', 'lock', r.name, `${money(r.amount)} · ${S.accounts.find(a => a.id === r.accountId)?.name || 'Account not set'}`)).join('') || '<div class="empty">Nothing set aside yet.</div>'}
  <button class="btn" data-act="newReserve">${ic('plus')}Add money set aside</button>
  ${S.reserves.length ? moreBox('Remove one', S.reserves.map(r => `<button class="btn alt" data-act="askDelete" data-kind="reserves" data-id="${esc(r.id)}">Delete ${esc(r.name)}</button>`).join('')) : ''}` });

SCREENS.payday = () => {
  const i = S.income; const acct = S.accounts.find(a => a.id === i.accountId);
  return { title: 'Payday', html: `<h2>Payday and money in</h2>
    <div class="card c-blue"><dl class="kv"><dt>Next dependable pay</dt><dd>${esc(i.nextDate ? niceDate(i.nextDate) : 'Not set')}</dd><dt>Take-home amount</dt><dd>${money(i.nextAmount)}</dd><dt>Dependable</dt><dd>${i.dependable === 'yes' ? 'Yes' : i.dependable === 'no' ? 'No, it changes' : 'Not set'}</dd><dt>Goes into</dt><dd>${esc(acct ? acct.name : 'Not set')}</dd></dl>
    <button class="btn alt" data-act="editAll" data-w="payday">${ic('edit')}Change payday</button></div>
    <p class="small soft say">Expected pay is not counted until it arrives.</p>
    <button class="btn b-green" data-act="newReceived">${ic('plus')}Money came in</button>
    <div class="card"><h3>Everyday essentials</h3><p class="say">${S.essentials.perWeek === null ? 'Not set.' : money(S.essentials.perWeek) + ' per week'}</p><p class="small soft">Groceries, gas, and medicine. Your own estimate.</p><button class="btn alt" data-act="editAll" data-w="essentials">${ic('edit')}Change</button></div>` };
};
SCREENS.plan = p => {
  const d = p.data || {}; const kind = d.kind === 'loan' ? 'cash-advance' : d.kind;
  const plan = K.planPayment(S, today(), d.amount, kind, { jobCosts: d.jobCosts, tax: d.tax });
  const acct = S.accounts.find(a => a.id === d.accountId);
  const steps = plan.ok ? plan.steps.map(s => `<li><span class="ri b" style="width:40px;height:40px;border-radius:10px;display:grid;place-items:center;font-weight:700">${s.n}</span><span class="grow say">${esc(s.text)}</span><span class="amt">${s.amount === null ? 'Needs checking' : money(s.amount)}</span></li>`).join('') : '';
  return { title: 'Give it a job', html: `<h2>${money(d.amount)} came in</h2>
    ${plan.ok ? `<div class="card c-blue"><h3>${ic('env')} Give every dollar a job</h3><ul class="list">${steps}</ul>${plan.left > 0 ? `<p class="say">Not assigned yet: ${money(plan.left)}</p>` : ''}</div>` : `<div class="card c-yellow"><p class="lead say">${esc(plan.reason)}</p></div>`}
    <div class="card"><p class="say"><b>This is a plan. No money moved.</b> Move money yourself in your bank app.</p></div>
    ${acct ? `<button class="btn b-blue" data-act="addToBalance" data-id="${esc(acct.id)}" data-amt="${d.amount}">${ic('plus')}Add ${money(d.amount)} to ${esc(acct.name)} balance</button>` : ''}
    <button class="btn alt" data-act="nav" data-to="home">${ic('home')}Done</button>
    ${moreBox('About this order', '<p>1. Protect necessary bills, debt minimums, job costs, and taxes. 2. Keep a cash cushion. 3. Extra to the highest-interest debt. 4. Long-term savings and investing when affordable.</p><p>Check any employer retirement match separately before changing retirement contributions.</p>')}` };
};

SCREENS.goals = () => ({ title: 'Goals', html: `<h2>Goals</h2>
  ${S.goals.map(g => { const pr = K.goalProgress(g); return rowBtn('editAll', `data-w="goal" data-id="${esc(g.id)}"`, 'g', 'up', g.name + (g.main ? ' (on Home)' : ''), pr === null ? 'Needs checking' : `${Math.round(pr * 100)}% · ${g.kind === 'debt' ? money(g.current) + ' left' : money(g.current) + ' of ' + money(g.target)}`); }).join('') || '<div class="empty">No goals yet.</div>'}
  <button class="btn" data-act="newGoal">${ic('plus')}Add a goal</button>
  <p class="small soft say">A wishlist item you did not buy is not savings. Only money actually saved or paid counts.</p>
  ${S.goals.length ? moreBox('Remove one', S.goals.map(g => `<button class="btn alt" data-act="askDelete" data-kind="goals" data-id="${esc(g.id)}">Delete ${esc(g.name)}</button>`).join('')) : ''}` });

SCREENS.debts = () => {
  const dp = K.debtPlan(S);
  return { title: 'Debts', html: `<h2>Debts</h2>
    ${dp.focus ? `<div class="card c-blue"><div class="chead">${ic('env')}Focus first</div><p class="lead say">${esc(dp.focus.name)}</p><p class="say">${dp.focus.apr}% APR · ${money(dp.focus.balance)} owed</p><p class="small soft">Highest interest first. Keep paying every other minimum.</p></div>` : ''}
    ${dp.order.map((d, i) => `<div class="card"><b>${i + 1}. ${esc(d.name)}</b><dl class="kv"><dt>APR</dt><dd>${d.apr}%</dd><dt>Owed</dt><dd>${money(d.balance)}</dd><dt>Minimum</dt><dd>${money(d.minPayment)}</dd></dl></div>`).join('')}
    ${dp.missingApr.map(d => `<div class="card c-yellow"><b>${esc(d.name)}</b> ${tag('yellow', 'APR missing')}<p class="small">Owed: ${money(d.balance)}. Add the APR from your statement.</p><button class="btn alt" data-act="editField" data-w="account" data-id="${esc(d.id)}" data-k="apr">${ic('edit')}Add APR</button></div>`).join('')}
    ${!dp.order.length && !dp.missingApr.length ? '<div class="empty">No credit cards or loans added. Add them in Accounts.</div>' : ''}
    <p class="small soft">Total owed: ${money(dp.total)}</p>` };
};

SCREENS.spending = () => {
  const t = today(); const ws = K.weekStart(t); const pic = K.moneyPicture(S, t);
  const list = S.txns.slice(0, 40);
  const P = { essential: ['green', 'Necessary'], optional: ['red', 'Optional'], job: ['blue', 'Job'], unknown: ['yellow', 'Not sure'] };
  return { title: 'Spending record', html: `<h2>Spending record</h2>
    <div class="row2"><div class="card c-purple"><div class="small soft">A. What I spent this week</div><p class="lead">${money(K.spentTotal(S.txns.filter(x => K.isNum(x.amount)), ws, t))}</p></div>
    <div class="card c-blue"><div class="small soft">B. Cash leaving before payday</div><p class="lead">${pic.commitments === null || pic.essentials === null ? 'Needs checking' : money(pic.commitments + pic.essentials)}</p></div></div>
    <button class="btn" data-act="newSpend">${ic('plus')}Add spending</button>
    <div class="card"><ul class="list">${list.map(x => { const pp = x.kind === 'purchase' ? (P[x.purpose] || P.unknown) : null; return `<li><div class="grow"><b>${esc(x.desc)}</b><div class="small soft">${esc(niceDate(x.date))} · ${esc(x.kind === 'purchase' ? 'Purchase' : K.incomeKindLabel(x.kind) || x.kind)}${x.corrections ? ' · corrected' : ''}</div>${pp ? `<div style="margin-top:4px">${tag(pp[0], pp[1])}</div>` : ''}</div><div class="amt">${money(x.amount)}${x.kind === 'purchase' ? `<div><button class="hbtn" style="min-width:0" data-act="txnFix" data-id="${esc(x.id)}">${ic('edit')}Fix</button></div>` : ''}</div></li>`; }).join('') || '<li class="soft">Nothing recorded yet.</li>'}</ul></div>
    ${moreBox('How this is counted', '<p>A credit card purchase counts as spending once. Paying the card is cash leaving, not a second purchase. Transfers between your accounts are not spending or income. Refunds reduce spending.</p><p>Bank imports (CSV and connections) come in Stage 2. Imports will skip duplicates and replace pending charges with posted ones.</p>')}` };
};

SCREENS.wait = () => {
  const t = today(); const n = now(); const rs = K.resetInfo(S, t);
  const waiting = S.wait.filter(w => w.status === 'waiting'); const past = S.wait.filter(w => w.status !== 'waiting');
  return { title: 'WAIT list', html: `<h2>WAIT list</h2>
    <div class="card c-yellow"><p class="say">${rs.strict ? 'During your reset, optional items stay here.' : `After the reset, an item needs ${S.rules.waitHours} hours here, a weekly review, and a funded allowance.`}</p><p class="small say">A timer never approves a purchase by itself.</p></div>
    ${waiting.map(w => rowBtn('go', `data-to="waitItem" data-id="${esc(w.id)}"`, 'y', 'pause', w.item, `${money(w.price)} · ${K.waitView(w, S, t, n).label}`)).join('') || '<div class="empty">Nothing waiting.</div>'}
    <button class="btn alt" data-act="newWait">${ic('plus')}Add an item to WAIT</button>
    ${past.length ? moreBox('Past items', `<ul class="list">${past.map(w => `<li><span class="grow">${esc(w.item)}</span><span class="small">${esc(K.waitView(w, S, t, n).label)}</span></li>`).join('')}</ul>`) : ''}` };
};
SCREENS.waitItem = p => {
  const w = S.wait.find(x => x.id === p.id); if (!w) return SCREENS.wait();
  const t = today(); const v = K.waitView(w, S, t, now()); const rs = K.resetInfo(S, t);
  return { title: 'WAIT item', html: `<h2>${esc(w.item)}</h2>
    <div class="card c-yellow"><dl class="kv"><dt>Full price</dt><dd>${money(w.price)}</dd><dt>Added</dt><dd>${esc(niceDate(K.dateInTZ(w.addedAt)))}</dd><dt>Reason</dt><dd>${esc(w.reason || '—')}</dd><dt>Status</dt><dd>${esc(v.label)}</dd></dl></div>
    ${w.status === 'waiting' && !rs.strict ? `<button class="btn b-yellow" data-act="checkWait" data-id="${w.id}">${ic('bag')}Check if I can buy it</button>` : ''}
    ${w.status === 'waiting' ? `<button class="btn alt" data-act="waitStatus" data-id="${w.id}" data-v="decided-no">${ic('check')}I decided not to buy it</button>` : ''}
    ${moreBox('More', `<button class="btn alt" data-act="waitStatus" data-id="${w.id}" data-v="removed">Remove from the list</button>`)}` };
};

SCREENS.allowance = () => {
  const rs = K.resetInfo(S, today());
  return { title: 'Allowance', html: `<h2>Funded allowance</h2>
    ${rs.strict ? `<div class="card c-yellow"><p class="say">The allowance starts after your reset.</p></div>` : `<div class="card c-blue"><p class="lead say">${money(S.allowance.amount)}</p><p class="small soft">${S.allowance.fundedOn ? 'Funded ' + niceDate(S.allowance.fundedOn) : 'Not funded yet'}</p></div>
    <button class="btn" data-act="editAll" data-w="allowance">${ic('edit')}Record money moved into my allowance</button>
    <p class="small soft say">Only money already moved counts. Never bill money, protected savings, or borrowing.</p>`}` };
};

SCREENS.weekly = () => {
  const t = today(); const n = now(); const ws = K.weekStart(t); const rs = K.resetInfo(S, t);
  const next7 = S.bills.filter(b => b.status !== 'paid' && K.isDate(b.dueDate) && K.daysBetween(t, b.dueDate) <= 7).sort((a, b) => a.dueDate < b.dueDate ? -1 : 1);
  const outside = [...S.purchases.filter(p => p.at >= Date.parse(ws + 'T00:00:00') && (p.status === 'override')), ...S.checkins.filter(c => c.date >= ws && c.followed === 'not-fully')];
  const ready = S.wait.filter(w => K.waitView(w, S, t, n).ready);
  const g = S.goals.find(x => x.main) || S.goals[0]; const pr = g ? K.goalProgress(g) : null;
  const dp = K.debtPlan(S);
  const done = S.weekly.find(w => w.date >= ws);
  const wg = K.weeklyGoals(S, t);
  return { title: 'Weekly money check', html: `<h2>Weekly money check</h2>
    <p class="lead say">Goals this week: ${wg.done} of ${wg.total} on track.</p>${wg.goals.map(goalRow).join('')}
    <section class="card c-blue"><h3>${ic('env')} Necessary bills this week</h3><ul class="list">${next7.map(b => `<li><span class="grow">${esc(b.name)} · ${esc(K.billView(b, t).when)}</span><span class="amt">${money(b.amount)}</span></li>`).join('') || '<li class="soft">None in the next 7 days.</li>'}</ul></section>
    <section class="card c-red"><h3>${ic('stop')} Outside the plan this week</h3><p class="say">${outside.length ? outside.length + ' time' + (outside.length === 1 ? '' : 's') + '. Recorded and resumed.' : 'None recorded.'}</p></section>
    <section class="card c-green"><h3>${ic('up')} Progress</h3><p class="say">${g ? esc(g.name) + ': ' + (pr === null ? 'Needs checking' : Math.round(pr * 100) + '%') : 'No goal yet.'}</p><p class="say">Debt owed: ${money(dp.total)}</p><p class="say">${K.daysOnPlan(S)} days on plan.</p></section>
    ${!rs.strict && ready.length ? `<section class="card c-yellow"><h3>${ic('pause')} Ready for review</h3>${ready.map(w => `<div style="margin:8px 0"><b>${esc(w.item)}</b> · ${money(w.price)}<div class="row2" style="margin-top:6px"><button class="btn alt" data-act="review" data-id="${w.id}" data-v="ok">Reviewed. Check funding.</button><button class="btn alt" data-act="waitStatus" data-id="${w.id}" data-v="decided-no">Not buying</button></div></div>`).join('')}<p class="help">Reviewing does not approve it. It still needs your funded allowance.</p></section>` : ''}
    <section class="card c-purple"><h3>${ic('list')} One priority for next week</h3>
      ${done ? `<p class="lead say">${esc(done.priority)}</p><p class="small soft">Saved ${niceDate(done.date)}.</p>` : `<div class="field"><input id="prio" maxlength="120" aria-label="One priority for next week" placeholder="Example: Pay the phone bill on time"></div><button class="btn b-purple" data-act="saveWeekly">${ic('check')}Finish weekly check</button>`}</section>` };
};

SCREENS.rules = () => {
  const rs = K.resetInfo(S, today());
  const pol = S.history.filter(h => h.policy);
  return { title: 'My rules', html: `<h2>My rules</h2>
    <div class="rule"><span class="ico">${ic('stop')}</span><div><strong>IF IT IS OPTIONAL, IT WAITS.</strong><span>Your main rule.</span></div></div>
    <div class="card c-purple"><dl class="kv"><dt>Reset length</dt><dd>${S.rules.resetDays} days</dd><dt>Reset dates</dt><dd>${rs.start ? esc(niceDate(rs.start) + ' – ' + niceDate(rs.end)) : 'Not set'}</dd><dt>WAIT time after reset</dt><dd>${S.rules.waitHours} hours</dd></dl>
      <button class="btn alt" data-act="${rs.start ? 'changeRule' : 'go'}" data-to="reset">${ic('edit')}${rs.start ? 'Change a rule' : 'Confirm reset start'}</button></div>
    <p class="small soft">These are your personal rules. They are not medical or scientific rules.</p>
    <div class="card c-green"><h3>${ic('check')} Always allowed</h3><ul class="list">${['Housing and utilities', 'Basic groceries', 'Health care and medicine', "Children's basic needs", 'Essential transportation', 'Required debt payments', 'Materials for a confirmed, funded job'].map(x => `<li class="say">${x}</li>`).join('')}</ul></div>
    <div class="card c-red"><h3>${ic('stop')} Waits during the reset</h3><ul class="list">${['Trading-card packs, slabs, new collectibles', 'Hobby shopping and upgrades', 'Extra gifts', 'Convenience takeout and impulse buys', 'New optional subscriptions', 'New speculative trades or deposits', 'Borrowing or pay-later for wants'].map(x => `<li class="say">${x}</li>`).join('')}</ul><p class="small">A deal, auction deadline, resale profit, or "investment opportunity" does not make it necessary.</p></div>
    <div class="card"><h3>Review points</h3><p class="say">Days 1–30: spending reset. Days 31–60: consider a funded allowance. Days 61–90: set up automation when ready.</p><p class="small soft">Dates are review points. They never unlock spending by themselves.</p></div>
    <div class="card"><h3>Rule change history</h3><ul class="list">${pol.map(h => `<li><div class="grow"><b>${esc(h.text)}</b><div class="small soft">${esc(niceTime(h.at))}${h.reason ? ' · Reason: ' + esc(h.reason) : ''}${h.effective ? ' · Effective ' + esc(niceDate(h.effective)) : ''}</div></div></li>`).join('') || '<li class="soft">No changes yet.</li>'}</ul></div>` };
};

SCREENS.history = () => ({ title: 'History', html: `<h2>History</h2><div class="card"><ul class="list">${S.history.slice(0, 150).map(h => `<li><div class="grow"><b>${esc(h.text)}</b><div class="small soft">${esc(niceTime(h.at))}${h.reason ? ' · ' + esc(h.reason) : ''}</div></div></li>`).join('') || '<li class="soft">Nothing yet.</li>'}</ul></div>
  <div class="card"><h3>Check-ins</h3><ul class="list">${S.checkins.slice(0, 60).map(c => `<li><span class="grow">${esc(niceDate(c.date))}</span>${c.followed === 'yes' ? tag('green', 'Followed plan') : c.followed === 'not-fully' ? tag('purple', 'Recorded and resumed') : tag('yellow', 'Checked')}</li>`).join('') || '<li class="soft">No check-ins yet.</li>'}</ul></div>` });

SCREENS.settings = () => {
  const demo = prefs.slot === 'demo';
  const syncTxt = demo ? 'Demo data stays on this phone only.' : sync.status === 'synced' ? `Saved to your private server. Last sync ${niceTime(sync.last)}.` : sync.status === 'offline' ? 'Offline. Saved on this phone. Will sync later.' : sync.status === 'error' ? 'Sync problem. Saved on this phone.' : 'Saving…';
  const subs = push2.serverInfo || [];
  const lastOk = subs.map(x => x.last_ok).filter(Boolean).sort().pop();
  const remErr = subs.map(x => x.last_error).filter(Boolean)[0];
  const remOn = S.settings.remindersOn && push2.subscribed;
  return { title: 'Settings', html: `<h2>Settings</h2>
    ${installEvt ? `<button class="btn b-green" data-act="install">${ic('down')}Install the app on this device</button>` : (window.matchMedia && matchMedia('(display-mode: standalone)').matches ? '' : `<div class="card c-blue"><h3>${ic('down')} Put the app on your home screen</h3><p class="say">In Chrome, tap the 3 dots ⋮ at the top right. Then tap <b>Add to home screen</b> and <b>Install</b>.</p></div>`)}
    <section class="card"><h3>Text size</h3><p style="font-size:${S.settings.textSize}px">Sample: Your bill money is assigned.</p><div class="row2"><button class="btn alt" data-act="text" data-v="-1" aria-label="Smaller text">A−</button><button class="btn alt" data-act="text" data-v="1" aria-label="Bigger text">A+</button></div><p class="small soft">Now ${S.settings.textSize} px.</p></section>
    <section class="card ${remOn ? (remErr ? 'c-yellow' : 'c-green') : 'c-yellow'}"><h3>${ic(remOn ? 'check' : 'pause')} Reminders</h3>
      ${demo ? '<p class="say">Reminders work with your real data, not the demo.</p>' : !push2.supported ? '<p class="say">This browser cannot show reminders. Use Chrome on Android and install the app.</p>' :
      `<p class="say"><b>${remOn ? 'On' : 'Off'}.</b> ${remOn ? (remErr ? esc(remErr) : lastOk ? 'Last reminder delivered ' + esc(niceTime(lastOk)) + '.' : 'Tap Test to check it works.') : 'Turn on to get one evening check-in reminder.'}</p>
      <dl class="kv"><dt>Morning goals</dt><dd>${S.settings.morningOn !== false ? esc(S.settings.morningTime || '09:00') : 'Off'}</dd><dt>Check-in time</dt><dd>${esc(S.settings.reminderTime)}</dd><dt>Quiet hours</dt><dd>${esc(S.settings.quietStart)}–${esc(S.settings.quietEnd)}</dd><dt>Saturday review</dt><dd>${S.settings.weeklyReview ? 'On' : 'Off'}</dd></dl>
      ${remOn ? `<button class="btn alt" data-act="testPush">Send a test reminder</button><button class="btn alt" data-act="remOff">Turn reminders off</button>` : `<button class="btn b-green" data-act="remOn">${ic('check')}Turn reminders on</button>`}
      <button class="btn alt" data-act="editAll" data-w="reminders">${ic('edit')}Change times</button><button class="btn alt" data-act="toggleMorning">${S.settings.morningOn !== false ? 'Turn morning goals reminder off' : 'Turn morning goals reminder on'}</button><button class="btn alt" data-act="toggleWeekly">${S.settings.weeklyReview ? 'Turn Saturday review off' : 'Turn Saturday review on'}</button>
      <p class="small soft">At most a morning and an evening reminder. No extra follow-ups. Reminders never show money details.</p>`}</section>
    <section class="card"><h3>Read aloud</h3><p class="say">Tap Read at the top of any screen. You can pause and replay.</p><p class="small soft">${'speechSynthesis' in window ? 'Available.' : 'Not available on this device.'}</p></section>
    <section class="card"><h3>Voice entry</h3><p class="say">${V.d ? (V.denied ? 'Voice is off. You can type.' : S.settings.voiceOK ? 'Tap Speak next to a question. Amounts are always confirmed.' : 'Tap Speak next to a question to start.') : 'Voice entry is not available in this browser. Typing always works.'}</p>
      ${V.d && !V.denied ? `<button class="btn alt" data-act="toggleVoice">${S.settings.voice ? 'Turn voice entry off' : 'Turn voice entry on'}</button>` : ''}</section>
    ${demo ? '' : `<button class="btn alt" data-act="go" data-to="connect">${ic('lock')}Bank connections</button><button class="btn alt" data-act="go" data-to="devices">${ic('lock')}Devices and sign-in</button>`}
    <section class="card ${demo ? 'c-yellow' : ''}"><h3>Which data</h3><p class="say">${demo ? 'You are looking at the DEMO. Sample numbers only.' : 'You are using your real data.'}</p><button class="btn alt" data-act="${demo ? 'startReal' : 'startDemo'}">${demo ? 'Switch to my real data' : 'Look at the demo'}</button><p class="small soft">${esc(syncTxt)}</p></section>
    <section class="card"><h3>${ic('down')} Export and backup</h3><button class="btn alt" data-act="exportJSON">Save a full backup (.json)</button><button class="btn alt" data-act="exportCSV">Save spending and WAIT list (.csv)</button>
      <label class="btn alt" style="cursor:pointer">Restore from a backup file<input type="file" id="restore" accept=".json,application/json" class="sr"></label></section>
    <section class="card"><h3>Privacy</h3><p class="say">Sharing with Ashley or anyone else: <b>off</b>. Nothing is sent to anyone.</p><button class="btn alt" data-act="go" data-to="dataInfo">What is stored and where</button><button class="btn alt" data-act="go" data-to="deleteAll">Delete all my data</button></section>` };
};
SCREENS.dataInfo = () => ({ title: 'Your data', html: `<h2>What is stored and where</h2>
  <div class="card"><ul class="list"><li class="say">Your data lives on your own private server (your Cloudflare account) and on this phone.</li>
  <li class="say">Only your passkey can open it. Your fingerprint never leaves your phone.</li>
  <li class="say">Bank link: read-only through SimpleFIN. The link key stays on the server. It is never shown on the screen. No bank passwords are ever stored.</li>
  <li class="say">Demo data stays on this phone only and is kept apart from your real data.</li>
  <li class="say">Voice typing uses your phone's speech service. Only the text you keep is saved.</li>
  <li class="say">All money math uses fixed rules in the app. AI never changes your numbers.</li>
  <li class="say">Nothing is sent to other people. Accountability sharing is off.</li></ul></div>` });
SCREENS.deleteAll = p => ({ title: 'Delete all data', html: `<h2>Delete all my data</h2>
  ${p.sure ? `<div class="plate p-red"><div class="big">${ic('stop')}</div><strong>Are you sure?</strong><p>This removes your accounts, bills, goals, history, and check-ins. It cannot be undone.</p></div><button class="btn b-red" data-act="deleteNow">Delete everything now</button><button class="btn alt" data-act="back">No, keep my data</button>`
    : `<p class="say">Save a backup first if you might want it later.</p><button class="btn alt" data-act="exportJSON">Save a backup first</button><button class="btn b-red" data-act="go" data-to="deleteAll" data-sure="1">Yes, I want to delete everything</button><button class="btn alt" data-act="back">No, go back</button>`}` });
SCREENS.confirmDel = p => ({ title: 'Delete', html: `<div class="plate p-yellow"><div class="big">${ic('pause')}</div><strong>Delete ${esc(p.name)}?</strong><p>This cannot be undone.</p></div><button class="btn b-red" data-act="delNow" data-kind="${esc(p.kind)}" data-id="${esc(p.id)}">Yes, delete</button><button class="btn alt" data-act="back">No, keep it</button>` });
SCREENS.copy = p => ({ title: 'Copy your file', html: `<h2>Copy your file</h2><p class="say">Saving files is not available here. Copy this text and keep it somewhere safe.</p><p class="small soft">${esc(p.filename)}</p><textarea id="copytext" rows="10" readonly style="font:400 .7rem monospace">${esc(p.data)}</textarea><button class="btn" data-act="copyText">Copy</button>` });


/* ---------- Stage 2 screens ---------- */
const GSTATE = { done: ['green', 'check', 'Done'], open: ['yellow', 'pause', 'Not yet'], missed: ['red', 'stop', 'Outside plan'] };
function goalRow(g) {
  const [c, i, w] = GSTATE[g.state];
  const inner = `<span class="ri ${c[0]}">${ic(i)}</span><span class="grow">${esc(g.text)}${g.note ? `<small>${esc(g.note)}</small>` : ''}<span style="display:flex;margin-top:6px">${tag(c, w)}</span></span>`;
  return g.go && g.state !== 'done' ? `<button class="rowbtn" data-act="go" data-to="${esc(g.go)}" data-id="${esc(g.id2 || '')}">${inner}${ic('next')}</button>` : `<div class="rowbtn" style="cursor:default">${inner}</div>`;
}
SCREENS.goalsToday = () => {
  const t = today(); const d = K.dailyGoals(S, t); const w = K.weeklyGoals(S, t);
  return { title: 'My goals', html: `<h2>Today's goals</h2><p class="lead say">${d.done} of ${d.total} done.</p>
    ${d.goals.map(goalRow).join('')}
    <h2 style="margin-top:22px">This week's goals</h2><p class="lead say">${w.done} of ${w.total} on track.</p>
    ${w.priority ? `<div class="card c-purple"><div class="chead">${ic('list')}${esc(w.priorityFor)}'s priority</div><p class="lead say">${esc(w.priority)}</p></div>` : ''}
    ${w.goals.map(goalRow).join('')}
    ${moreBox('How goals work', '<p>The app checks these by itself from your check-ins, bank items, and bills. You do not tick them.</p><p>A missed day is recorded, never erased, and never punished. Your total days on plan always stay.</p>')}` };
};

const connected = () => S.accounts.some(a => a.connected);
SCREENS.loading = () => ({ title: "Kade's Money Rules", noBack: true, html: '<p class="lead">Opening…</p>' });
SCREENS.offline = () => ({ title: "Kade's Money Rules", noBack: true, html: `<div class="card c-yellow"><p class="lead say">You are offline.</p><p class="say">Connect to the internet, then try again.</p></div><button class="btn" data-act="retryAuth">Try again</button><button class="btn alt" data-act="startDemo">Look at the demo</button>` });
SCREENS.setup = p => ({ title: 'First setup', noBack: true, html: `<h2>Welcome, Kade.</h2>
  <div class="rule"><span class="ico">${ic('stop')}</span><div><strong>IF IT IS OPTIONAL, IT WAITS.</strong><span>Your main rule.</span></div></div>
  <p class="say">First, lock this app to your phone. You will use your fingerprint or screen lock to open it.</p>
  <label class="q" for="setupCode">Type your setup code</label><p class="help">The code you picked when the app was put online.</p>
  <div class="field"><input id="setupCode" inputmode="numeric" autocomplete="off" maxlength="64"></div>
  <div id="err" class="help" role="alert" style="color:var(--red);font-weight:700">${esc(p.err || '')}</div>
  <button class="btn b-green" data-act="doSetup">${ic('lock')}Lock the app to this phone</button>
  <button class="btn alt" data-act="startDemo">${ic('pause')}Look at the demo first</button>` });
SCREENS.login = p => ({ title: "Kade's Money Rules", noBack: true, html: `
  <div class="rule"><span class="ico">${ic('stop')}</span><div><strong>IF IT IS OPTIONAL, IT WAITS.</strong><span>Your main rule.</span></div></div>
  <button class="btn b-green big" data-act="doLogin">${ic('lock')}Unlock with fingerprint or screen lock</button>
  <div id="err" class="help" role="alert" style="color:var(--red);font-weight:700">${esc(p.err || '')}</div>
  <button class="btn alt" data-act="startDemo">${ic('pause')}Look at the demo</button>
  ${moreBox('Lost your phone?', `<p class="say">Use your recovery code to set up a new device.</p><div class="field"><input id="recCode" autocomplete="off" maxlength="40" aria-label="Recovery code" placeholder="XXXX-XXXX-XXXX-XXXX"></div><button class="btn alt" data-act="doRecover">Use recovery code</button>`)}` });
SCREENS.recoveryShow = p => ({ title: 'Recovery code', noBack: true, html: `<h2>Save your recovery code</h2>
  <div class="card c-yellow"><p class="lead" style="font-size:1.4rem;letter-spacing:.06em;text-align:center">${esc(p.code)}</p></div>
  <p class="say">If you lose your phone, this code lets you back in.</p><p class="say">Write it on paper, or take a photo and keep it safe. It is shown only now.</p>
  <button class="btn b-green" data-act="recoverySaved">${ic('check')}I saved it</button>` });
SCREENS.voiceOK = () => ({ title: 'Voice typing', html: `<h2>Use voice typing?</h2><p class="say">Voice typing uses your phone's speech service, usually Google. Your voice is sent there and turned into text.</p><p class="say">You always see the text and can fix it. Amounts are always confirmed.</p>
  <button class="btn b-green" data-act="voiceAllow">${ic('check')}Yes, use voice</button><button class="btn alt" data-act="voiceDeny">No, I will type</button>` });

SCREENS.connect = () => {
  const st = bank.status || {};
  const conn = S.accounts.filter(a => a.connected);
  return { title: 'Bank connections', html: `<h2>Bank connections</h2>
    ${st.connected ? `<div class="card ${st.error || (st.bankMessages || []).length ? 'c-yellow' : 'c-green'}"><div class="chead">${ic(st.error || (st.bankMessages || []).length ? 'pause' : 'check')}SimpleFIN ${st.error ? tag('yellow', 'Needs checking') : (st.bankMessages || []).length ? tag('yellow', 'A bank needs attention') : tag('green', 'Connected')}</div>
      <dl class="kv"><dt>Last good update</dt><dd>${esc(niceTime(st.lastSuccess))}</dd><dt>Last try</dt><dd>${esc(niceTime(st.lastAttempt))}</dd><dt>Accounts</dt><dd>${conn.length}</dd></dl>
      ${st.error ? `<p class="say"><b>${esc(st.error)}</b></p>` : ''}${(st.bankMessages || []).map(m => `<p class="small">Bank message: ${esc(m)}</p>`).join('')}
      <p class="small soft">Read-only. This app cannot move money. Bank data usually updates once a day.</p></div>
      <button class="btn b-blue" data-act="bankSync">${ic('replay')}Check for new bank data</button>
      ${moreBox('Disconnect', '<p class="help">Your accounts stay in the app as typed-in accounts. Also remove the app inside SimpleFIN.</p><button class="btn alt" data-act="bankDisconnect">Disconnect SimpleFIN</button>')}`
    : `<div class="card c-blue"><p class="lead say">Connect your banks (read-only).</p><ol class="say" style="padding-left:1.2em;margin:.4em 0"><li>Open bridge.simplefin.org and sign in.</li><li>Tap <b>New connection</b> or <b>Apps</b>, then make a <b>setup token</b>.</li><li>Copy it, then paste it below.</li></ol></div>
      <label class="q" for="sfToken">Paste your setup token</label><p class="help">It is used once. Never paste a bank password here.</p>
      <div class="field"><input id="sfToken" autocomplete="off" spellcheck="false" aria-label="SimpleFIN setup token"></div>
      <div id="err" class="help" role="alert" style="color:var(--red);font-weight:700"></div>
      <button class="btn b-green" data-act="bankConnect">${ic('lock')}Connect</button>`}
    ${moreBox('What the app can and cannot do', '<p>It can read balances and purchases, flag spending against your rules, and remind you.</p><p>It cannot block a checkout, freeze a card, cancel a subscription, move money, or trade.</p><p>New purchases can take a day or more to show up.</p>')}` };
};
SCREENS.review = () => {
  const items = K.reviewItems(S, today());
  if (!items.length) return { title: 'Review', html: `<div class="done"><div class="big">${ic('check')}</div><h2>All bank items are labeled.</h2></div><button class="btn" data-act="nav" data-to="home">${ic('home')}Home</button>` };
  const t = items[0]; const a = S.accounts.find(x => x.id === t.accountId);
  const money_in = t.kind === 'unclassified';
  const opts = money_in
    ? [['income', 'Earned pay', 'g'], ['contract', 'Contract payment', 'g'], ['transfer', 'Moved from my own account', 'b'], ['refund', 'A refund', 'b'], ['cash-advance', 'Borrowed (loan or cash advance)', 'y'], ['investment-sale', 'Investment sale', 'y'], ['other', 'Something else', 'y']]
    : [['essential', 'Necessary', 'g'], ['optional', 'Optional', 'r'], ['job', 'For a job', 'b'], ['transfer', 'Moving my own money', 'b'], ['card-payment', 'Paying a credit card', 'b']];
  return { title: 'Review bank items', html: `<div class="steps">Item 1 of ${items.length}</div>
    <h2>${money_in ? 'What is this money?' : 'Was this necessary?'}</h2>
    <div class="card ${t.status === 'pending' ? 'c-yellow' : ''}"><p class="lead say">${esc(t.desc)}</p><dl class="kv"><dt>Amount</dt><dd>${money_in ? '+' : ''}${money(t.amount)}</dd><dt>Date</dt><dd>${esc(niceDate(t.date))}</dd><dt>Account</dt><dd>${esc(a ? a.name : '—')}</dd>${t.status === 'pending' ? '<dt>Status</dt><dd>Pending</dd>' : ''}</dl>
    ${money_in ? '' : '<p class="small soft">A store name does not tell us what it was. You decide.</p>'}</div>
    <div class="choices">${opts.map(([v, l, c]) => `<button class="choice" data-act="label" data-id="${esc(t.id)}" data-v="${v}"><span class="ci ${c}">${ic(CI[c])}</span><span>${esc(l)}</span></button>`).join('')}</div>
    <button class="link" data-act="labelLater">Skip for now</button>` };
};
SCREENS.devices = () => ({ title: 'Devices and sign-in', html: `<h2>Devices and sign-in</h2><div id="devlist" class="card"><p class="soft">Loading…</p></div>
  <button class="btn alt" data-act="addDevice">${ic('plus')}Add this device</button>
  <button class="btn alt" data-act="newRecovery">${ic('lock')}Make a new recovery code</button>
  <button class="btn alt" data-act="signOut">Sign out on this device</button>`,
  after: () => { apiCall('GET', '/auth/devices').then(r => { const el = $('#devlist'); if (!el) return; el.innerHTML = r.ok ? `<ul class="list">${r.data.map(d => `<li><div class="grow"><b>${esc(d.label || 'Device')}</b><div class="small soft">Added ${esc(niceTime(d.created))} · Last used ${esc(niceTime(d.last_used))}</div></div>${r.data.length > 1 ? `<button class="hbtn" data-act="rmDevice" data-id="${esc(d.id)}">Remove</button>` : ''}</li>`).join('')}</ul>` : '<p>Could not load.</p>'; }); } });

/* ================= render ================= */
function render() {
  if (reading.state !== 'idle') readStop();
  const scr = SCREENS[S.ui.screen] || SCREENS.home;
  let out; try { out = scr(S.ui.params || {}); } catch (e) { console.error(e); S.ui.screen = 'home'; S.ui.wiz = null; out = SCREENS.home(); }
  $('#title').textContent = out.title;
  $('#back').hidden = !!out.noBack;
  $('#main').innerHTML = out.html;
  $('#demo').hidden = prefs.slot !== 'demo';
  document.documentElement.style.setProperty('--fs', S.settings.textSize + 'px');
  const sec = section();
  document.querySelectorAll('nav.bot button').forEach(b => { if (b.dataset.to === sec) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  document.querySelector('nav.bot').hidden = ['welcome', 'loading', 'setup', 'login', 'offline', 'recoveryShow'].includes(S.ui.screen);
  if (out.after) out.after(); else $('#title').focus({ preventScroll: true });
  const r = $('#restore'); if (r) r.addEventListener('change', restoreFile);
}

/* ================= demo ================= */
function makeDemo() {
  const t = today(); const n = now(); const s = K.blankState(); s.demo = true;
  s.reset.startDate = K.addDays(t, -5);
  s.accounts = [
    { id: 'd1', name: 'Sample checking', type: 'checking', owner: 'personal', balance: 1620, balanceDate: t, source: 'Sample', lastUpdated: n },
    { id: 'd2', name: 'Sample savings', type: 'savings', owner: 'personal', locked: false, balance: 300, balanceDate: K.addDays(t, -2), source: 'Sample', lastUpdated: n },
    { id: 'd3', name: 'Sample card A', type: 'credit', owner: 'personal', balance: 1850, balanceDate: t, apr: 29.99, minPayment: 55, minDue: K.addDays(t, 6), source: 'Sample', lastUpdated: n },
    { id: 'd4', name: 'Sample card B', type: 'credit', owner: 'personal', balance: 640, balanceDate: K.addDays(t, -3), apr: null, minPayment: 30, minDue: K.addDays(t, 15), source: 'Sample', lastUpdated: n },
    { id: 'd5', name: "Sample child's savings", type: 'savings', owner: 'child', balance: 500, balanceDate: t, source: 'Sample', lastUpdated: n },
    { id: 'd6', name: 'Sample brokerage', type: 'brokerage', owner: 'personal', balance: 220, balanceDate: K.addDays(t, -1), source: 'Sample', lastUpdated: n }];
  s.bills = [
    { id: 'b1', name: 'Rent', type: 'bill', essential: true, amount: 950, confirmed: true, dueDate: K.addDays(t, 4), repeat: 'monthly', accountId: 'd1', status: 'unpaid', source: 'Sample', sourceDate: t },
    { id: 'b2', name: 'Phone', type: 'bill', essential: true, amount: 65, confirmed: true, dueDate: K.addDays(t, 1), repeat: 'monthly', accountId: 'd1', status: 'unpaid', source: 'Sample', sourceDate: t },
    { id: 'b6', name: 'Car insurance', type: 'bill', essential: true, amount: 140, confirmed: true, dueDate: K.addDays(t, 3), repeat: 'monthly', accountId: 'd1', status: 'scheduled', source: 'Sample', sourceDate: t },
    { id: 'b4', name: 'Sample card A payment', type: 'debt', essential: true, amount: 55, confirmed: true, dueDate: K.addDays(t, 6), repeat: 'monthly', status: 'unpaid', debtId: 'd3', accountId: 'd1', source: 'Sample', sourceDate: t },
    { id: 'b3', name: 'Electric', type: 'bill', essential: true, amount: null, confirmed: false, dueDate: K.addDays(t, 10), repeat: 'monthly', accountId: 'd1', status: 'unpaid', source: 'Sample', sourceDate: t },
    { id: 'b7', name: 'Sample card B payment', type: 'debt', essential: true, amount: 30, confirmed: true, dueDate: K.addDays(t, 15), repeat: 'monthly', status: 'unpaid', debtId: 'd4', source: 'Sample', sourceDate: t },
    { id: 'b5', name: 'Streaming service', type: 'subscription', essential: false, amount: 15.49, confirmed: false, dueDate: K.addDays(t, 12), repeat: 'monthly', accountId: 'd1', status: 'unpaid', source: 'Sample', sourceDate: t }];
  s.reserves = [{ id: 'r1', name: 'Emergency savings', kind: 'emergency', amount: 300, accountId: 'd2' }, { id: 'r2', name: 'Tax set-aside', kind: 'tax', amount: 120, accountId: 'd1' }];
  s.income = { nextDate: K.addDays(t, 7), nextAmount: 1350, dependable: 'yes', accountId: 'd1' };
  s.essentials = { perWeek: 150 };
  s.goals = [{ id: 'g1', name: 'Emergency savings', kind: 'emergency', target: 1000, current: 300, main: true }, { id: 'g2', name: 'Pay off sample card A', kind: 'debt', target: 2400, current: 1850, main: false }];
  s.wait = [{ id: 'w1', item: 'Booster box', price: 145, addedAt: n - 2 * 864e5, reason: 'Saw a deal', status: 'waiting' }, { id: 'w2', item: 'Graded card slab', price: 80, addedAt: n - 4 * 864e5, reason: 'Auction ending', status: 'waiting' }];
  s.checkins = [-1, -2, -4, -5].map(i => ({ date: K.addDays(t, i), at: n, followed: i === -2 ? 'not-fully' : 'yes', trigger: i === -2 ? 'deal' : null }));
  s.txns = [{ id: 'x1', date: K.addDays(t, -1), amount: 48.2, desc: 'Grocery store', accountId: 'd3', kind: 'purchase', status: 'posted', purpose: 'essential', source: 'Sample' }, { id: 'x2', date: K.addDays(t, -2), amount: 22, desc: 'Card shop', accountId: 'd1', kind: 'purchase', status: 'posted', purpose: 'optional', source: 'Sample' }];
  s.history = [{ at: n - 5 * 864e5, type: 'rule', text: `Reset start confirmed: ${niceDate(s.reset.startDate)}.`, policy: true, reason: 'First setup' }];
  return s;
}

/* ================= actions ================= */
async function exportJSON() {
  if (prefs.slot === 'real' && auth.loggedIn) { try { const r = await apiCall('GET', '/export'); if (r.ok) { download(`kades-money-rules-backup-${today()}.json`, JSON.stringify(r.data, null, 2)); return; } } catch (e) { } }
  const st = stripUI(S); download(`kades-money-rules-${prefs.slot === 'demo' ? 'DEMO-' : ''}backup-${today()}.json`, JSON.stringify({ app: "Kade's Money Rules", exported: new Date().toISOString(), demo: prefs.slot === 'demo', state: st }, null, 2));
}
function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function exportCSV() {
  const rows = [['section', 'date', 'description', 'amount', 'kind', 'purpose_or_status', 'account']];
  S.txns.forEach(t => rows.push(['spending', t.date, t.desc, t.amount ?? '', t.kind, t.purpose || '', S.accounts.find(a => a.id === t.accountId)?.name || '']));
  S.wait.forEach(w => rows.push(['wait', K.dateInTZ(w.addedAt), w.item, w.price ?? '', 'wait', w.status, '']));
  download(`kades-money-rules-${prefs.slot === 'demo' ? 'DEMO-' : ''}${today()}.csv`, rows.map(r => r.map(csvCell).join(',')).join('\n'));
}
function restoreFile(e) {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const j = JSON.parse(rd.result); if (!j || !j.state || j.app !== "Kade's Money Rules") throw 0;
      if (j.demo && prefs.slot !== 'demo') { toast('That is a DEMO backup. It was not loaded into your real data.'); return; }
      const ui = S.ui; S = migrate(j.state); S.ui = { ...ui, screen: 'home', stack: [], wiz: null }; log('restore', 'Restored from a backup file.'); save(); render(); toast('Backup restored.');
    } catch (err) { toast('That file is not a backup from this app.'); }
  };
  rd.readAsText(f);
}
async function deleteAll() {
  const r = await apiCall('POST', '/delete-all', { confirm: 'DELETE' }).catch(() => ({ ok: false }));
  if (!r.ok) { toast('Could not delete. Check your internet and try again.'); return; }
  try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch (e) { }
  LS.del('kmr.real'); LS.del('kmr.serverAt'); real = null; auth.loggedIn = false; auth.setupDone = false;
  prefs.slot = null; savePrefs(); S = K.blankState(); S.ui.screen = 'setup'; render(); toast('All data deleted.');
}
function switchSlot(slot) {
  persist();
  prefs.slot = slot; savePrefs();
  if (slot === 'demo') { demoS = demoS && demoS.updatedAt ? demoS : makeDemo(); if (!demoS.updatedAt) demoS.updatedAt = now(); S = demoS; }
  else { prefs.slot = 'real'; savePrefs(); S = K.blankState(); S.ui.screen = 'loading'; render(); checkAuth(true); return; }
  S.ui = { ...S.ui, screen: 'home', stack: [], params: {} }; saveUI(); render();
  toast(slot === 'demo' ? 'Demo: sample numbers only.' : 'Your real data.');
}
function delEntity(kind, id) {
  const list = S[kind]; const it = list.find(x => x.id === id); if (!it) return;
  S[kind] = list.filter(x => x.id !== id);
  if (kind === 'accounts') S.bills = S.bills.filter(b => b.debtId !== id);
  log('delete', `Deleted: ${it.name}`); save();
  S.ui.stack = [{ screen: 'money', params: {} }]; S.ui.screen = kind; S.ui.params = {}; saveUI(); render();
}

const A = {
  nav: el => navTo(el.dataset.to),
  back: () => back(),
  go: el => { if (el.dataset.sure) return go('deleteAll', { sure: 1 }, false); doGo(el.dataset.to, el.dataset.id || null); },
  doNext: () => { const na = K.nextAction(S, today(), now()); if (na.go) doGo(na.go, na.id); },
  fixMissing: () => { const pic = K.moneyPicture(S, today()); const m = pic.missing[0]; if (m) doGo(m.go, m.id); },
  read: () => readAloud(), readPause: () => readPause(), readStop: () => readStop(), readReplay: () => { readStop(); readAloud(); },
  startReal: () => switchSlot('real'),
  retryAuth: () => { S.ui.screen = 'loading'; render(); checkAuth(true); },
  doSetup: async () => { const code = ($('#setupCode') || {}).value || ''; if (!code.trim()) { $('#err').textContent = 'Type your setup code.'; return; }
    const r = await passkeyRegister({ setupCode: code.trim() }); if (r.error) { $('#err').textContent = r.error; return; }
    auth.setupDone = true; auth.loggedIn = true; prefs.slot = 'real'; savePrefs(); real = real || K.blankState(); S = real; S.ui.screen = 'recoveryShow'; S.ui.params = { code: r.recoveryCode }; render(); },
  doLogin: async () => { const r = await passkeyLogin(); if (r.error) { const e = $('#err'); if (e) e.textContent = r.error; return; } auth.loggedIn = true; await enterReal(); },
  doRecover: async () => { const code = ($('#recCode') || {}).value || ''; if (!code.trim()) return; const r = await passkeyRegister({ recoveryCode: code.trim() }); if (r.error) { const e = $('#err'); if (e) e.textContent = r.error; return; }
    auth.loggedIn = true; prefs.slot = 'real'; savePrefs(); real = real || K.blankState(); S = real; S.ui.screen = 'recoveryShow'; S.ui.params = { code: r.recoveryCode }; render(); },
  recoverySaved: () => enterReal('home'),
  addDevice: async () => { const r = await passkeyRegister({}); if (r.error) toast(r.error); else { toast('This device was added.'); render(); } },
  rmDevice: async el => { const r = await apiCall('DELETE', '/auth/devices/' + encodeURIComponent(el.dataset.id)); toast(r.ok ? 'Removed.' : (r.data.error || 'Could not remove.')); render(); },
  newRecovery: async () => { const r = await apiCall('POST', '/auth/recovery', {}); if (r.ok) go('recoveryShow', { code: r.data.recoveryCode }); },
  signOut: () => signOut(),
  bankConnect: async el => { const tok = ($('#sfToken') || {}).value || ''; if (!tok.trim()) { $('#err').textContent = 'Paste your setup token first.'; return; }
    el.disabled = true; el.textContent = 'Connecting…';
    const r = await apiCall('POST', '/bank/connect', { token: tok.trim() }).catch(() => ({ ok: false, data: { error: 'No internet. Try again.' } }));
    if (!r.ok) { el.disabled = false; render(); const e = $('#err'); if (e) e.textContent = r.data.error || 'Could not connect.'; return; }
    log('bank', 'SimpleFIN connected (read-only).'); save(); await loadFeed(); toast('Connected. Checking your accounts.'); go('home', {}, false); },
  bankSync: async el => { el.disabled = true; el.textContent = 'Checking…'; const r = await apiCall('POST', '/bank/sync', {}).catch(() => ({ ok: false, data: {} }));
    if (r.ok && r.data.waited) toast('Checked a few minutes ago. Try again later.'); await loadFeed(); render(); },
  bankDisconnect: async () => { const r = await apiCall('DELETE', '/bank'); if (!r.ok) { toast('Could not disconnect. Try again.'); return; }
    S.accounts.forEach(a => { if (a.link) { a.connected = false; a.link = null; a.source = 'Typed in (was connected)'; a.connProblem = null; } });
    log('bank', 'SimpleFIN disconnected.'); save(); bank.status = { connected: false }; render(); toast('Disconnected. Also remove the app inside SimpleFIN.'); },
  label: el => { const t = S.txns.find(x => x.id === el.dataset.id); if (!t) return; const v = el.dataset.v;
    const from = t.kind === 'purchase' ? t.purpose : t.kind;
    if (['essential', 'optional', 'job'].includes(v)) { t.kind = 'purchase'; t.purpose = v; } else { t.kind = v; delete t.purpose; }
    t.kindSet = true; t.corrections = [...(t.corrections || []), { at: now(), from, to: v, reason: 'Labeled in review' }];
    save(); render(); window.scrollTo(0, 0); },
  labelLater: () => navTo('home'),
  remOn: () => enableReminders(), remOff: () => disableReminders(),
  testPush: async () => { const r = await apiCall('POST', '/push/test', {}); toast(r.ok && r.data.sent ? 'Test sent. Check your notifications.' : 'The test did not send. Try turning reminders off and on.'); setTimeout(() => pushState().then(render), 4000); },
  toggleMorning: () => { S.settings.morningOn = S.settings.morningOn === false; save(); render(); },
  toggleWeekly: () => { S.settings.weeklyReview = !S.settings.weeklyReview; save(); render(); },
  install: async () => { if (!installEvt) return; installEvt.prompt(); try { await installEvt.userChoice; } catch (e) { } installEvt = null; render(); },
  voiceAllow: () => { S.settings.voiceOK = true; save(); back(); toast('Tap Speak again to start.'); },
  voiceDeny: () => { S.settings.voice = false; save(); back(); },
  startDemo: () => switchSlot('demo'),
  wizPick: el => { const w = S.ui.wiz, st = WZ[w.id].steps[w.step]; const o = optList(st, w.data)[+el.dataset.i]; if (!o) return; w.data[st.key] = o.v; advance(); },
  wizNext: () => wizNext(),
  wizUnknown: () => { const w = S.ui.wiz, st = WZ[w.id].steps[w.step]; w.data[st.key] = null; advance(); },
  wizSkip: () => { const w = S.ui.wiz, st = WZ[w.id].steps[w.step]; w.data[st.key] = ''; advance(); },
  wizQuick: el => { const i = $('#wizInput'); if (i) i.value = el.dataset.v; wizNext(); },
  wizEdit: el => { const w = S.ui.wiz; w.summary = false; w.fromSummary = true; w.step = +el.dataset.i; saveUI(); render(); },
  wizFinish: () => finishWiz(),
  wizRestart: () => { S.ui.wiz = null; startWiz('buy', {}); },
  urgent: () => { const w = S.ui.wiz; const i = $('#wizInput'); if (i && i.value.trim()) w.data.item = i.value.trim(); w.data.urgent = true; if (w.data.item) advance(); else { saveUI(); render(); } },
  voiceYes: () => { const w = S.ui.wiz, st = WZ[w.id].steps[w.step]; w.data[st.key] = w.voiceAmount; advance(); },
  voiceFix: () => { S.ui.wiz.voiceAmount = null; render(); const i = $('#wizInput'); if (i) { i.value = ''; i.focus(); } },
  mic: () => {
    if (!V.d) return;
    if (!S.settings.voiceOK) { S.ui.stack.push({ screen: 'wiz', params: {} }); S.ui.screen = 'voiceOK'; saveUI(); render(); return; }
    if (V.listening) { V.d.stop().catch(() => { }); return; }
    V.d.start().catch(e => { if (e && e.code === 'not_granted') { V.denied = true; toast('Voice is off. You can type.'); render(); } });
  },
  addWait: el => { const e = S.purchases.find(x => x.id === el.dataset.id); if (!e) return; const w = { id: uid(), item: e.input.item, price: e.input.cost ?? null, addedAt: now(), reason: e.input.why || K.NEED_LABEL[e.input.need] || '', status: 'waiting', fromCheck: e.id }; S.wait.unshift(w); e.waitItemId = w.id; e.status = 'waiting'; if (S.ui.wiz && S.ui.wiz.id === 'buy') S.ui.wiz = null; log('wait', `Added to WAIT: ${w.item}`); save(); render(); toast('Added to WAIT.'); },
  trigger: el => { const e = S.purchases.find(x => x.id === el.dataset.id); if (e) { e.trigger = el.dataset.v; save(); render(); toast('Noted.'); } },
  recordNeed: el => { const e = S.purchases.find(x => x.id === el.dataset.id); if (e) { e.status = 'need-recorded'; log('need', `Necessary need recorded: ${e.input.item} ${money(e.input.cost)}${e.result.shortfall ? ' · shortfall ' + money(e.result.shortfall) : ''}`); save(); render(); } },
  bought: el => { const e = S.purchases.find(x => x.id === el.dataset.id); if (!e) return; e.status = 'bought';
    S.txns.unshift({ id: uid(), date: today(), amount: e.input.cost ?? null, desc: e.input.item, accountId: null, kind: 'purchase', status: 'posted', purpose: K.ESSENTIAL.includes(e.input.need) ? 'essential' : e.input.need === 'job' ? 'job' : 'optional', source: 'Purchase check' });
    if (e.input.waitId) { const w = S.wait.find(x => x.id === e.input.waitId); if (w) w.status = 'bought'; }
    if (e.input.source === 'allowance' && K.isNum(S.allowance.amount) && K.isNum(e.input.cost)) S.allowance.amount = K.r2(S.allowance.amount - e.input.cost);
    log('purchase', `Bought: ${e.input.item} ${money(e.input.cost)}`); save(); render(); },
  recheck: el => { const e = S.purchases.find(x => x.id === el.dataset.id); if (e) startWiz('buy', e.answers, { summary: true }); },
  override: el => startWiz('override', {}, { editId: el.dataset.id }),
  fixCheckin: () => { const c = S.checkins.find(x => x.date === today()); if (c) { startWiz('checkin', { ...c.answers, date: c.date }, { summary: true }); S.ui.wiz.allowSummary = true; S.ui.wiz.finishLabel = 'Save check-in'; saveUI(); render(); } },
  newAccount: () => startWiz('account', {}), newBill: () => startWiz('bill', {}), newReserve: () => startWiz('reserve', {}), newGoal: () => startWiz('goal', { main: !S.goals.length }),
  newReceived: () => startWiz('received', {}), newSpend: () => startWiz('spend', { date: today() }), newWait: () => startWiz('waitAdd', {}),
  editField: el => {
    const w = el.dataset.w, id = el.dataset.id, k = el.dataset.k;
    const src = w === 'account' || w === 'balance' ? S.accounts.find(a => a.id === id) : S.bills.find(b => b.id === id);
    if (!src) return;
    startWiz(w, { ...src }, { editId: id, only: k || null });
  },
  editAll: el => {
    const w = el.dataset.w, id = el.dataset.id;
    if (w === 'payday') return startWiz('payday', { ...S.income }, { summary: true });
    if (w === 'essentials') return startWiz('essentials', { ...S.essentials });
    if (w === 'reminders') return startWiz('reminders', { morningTime: S.settings.morningTime || '09:00', reminderTime: S.settings.reminderTime, quietStart: S.settings.quietStart, quietEnd: S.settings.quietEnd }, { summary: true });
    if (w === 'allowance') return startWiz('allowance', {});
    const coll = { reserve: 'reserves', goal: 'goals' }[w];
    const src = S[coll].find(x => x.id === id); if (src) startWiz(w, { ...src }, { editId: id, summary: true });
  },
  billPaid: el => { const b = S.bills.find(x => x.id === el.dataset.id); if (!b) return; const nb = K.markBillPaid(b, today()); Object.assign(b, nb); log('bill', `Paid: ${b.name}. ${nb.status === 'unpaid' ? 'Next due ' + niceDate(nb.dueDate) + '.' : ''}`); save(); render(); toast('Recorded as paid. No money was moved by this app.'); },
  billStatus: el => { const b = S.bills.find(x => x.id === el.dataset.id); if (b) { b.status = el.dataset.v; log('bill', `${b.name}: ${el.dataset.v}`); save(); render(); } },
  cancelReq: el => { const b = S.bills.find(x => x.id === el.dataset.id); if (b) { b.cancel = 'requested'; b.cancelRequestedOn = today(); log('bill', `Cancellation requested: ${b.name}`); save(); render(); } },
  cancelConf: el => startWiz('cancelNote', {}, { editId: el.dataset.id }),
  ret: el => { const r = S.returns.find(x => x.id === el.dataset.id); if (r) { r.status = el.dataset.v; log('return', `${r.item}: ${el.dataset.v === 'done' ? 'refund received' : 'returned'}`); save(); render(); } },
  addToBalance: el => { const a = S.accounts.find(x => x.id === el.dataset.id); if (!a) return; const amt = Number(el.dataset.amt);
    if (K.balanceStatus(a, today()) === 'Verified' && a.balanceDate === today()) { a.balance = K.r2(a.balance + amt); a.lastUpdated = now(); log('balance', `${a.name} +${money(amt)} (money came in)`); save(); toast('Balance updated.'); go('account', { id: a.id }); }
    else startWiz('balance', { ...a }, { editId: a.id }); },
  checkWait: el => { const w = S.wait.find(x => x.id === el.dataset.id); if (!w) return; startWiz('buy', { item: w.item, needGroup: 'want', wantKind: 'other', cost: w.price, why: w.reason, when: 'later', waitId: w.id }, { summary: true }); },
  waitStatus: el => { const w = S.wait.find(x => x.id === el.dataset.id); if (w) { w.status = el.dataset.v; log('wait', `${w.item}: ${el.dataset.v === 'decided-no' ? 'decided not to buy' : 'removed'}`); save(); toast(el.dataset.v === 'decided-no' ? 'Good call. Saved.' : 'Removed.'); if (S.ui.screen === 'waitItem') back(); else render(); } },
  review: el => { const w = S.wait.find(x => x.id === el.dataset.id); if (w) { w.reviewedAt = now(); log('wait', `Reviewed at weekly check: ${w.item}`); save(); render(); } },
  saveWeekly: () => { const v = ($('#prio') || {}).value; if (!v || !v.trim()) { toast('Type one priority.'); return; } S.weekly.unshift({ date: today(), at: now(), priority: v.trim() }); log('weekly', `Weekly check done. Priority: ${v.trim()}`); save(); render(); toast('Weekly check done.'); },
  changeRule: () => startWiz('rule', {}),
  text: el => { S.settings.textSize = Math.max(18, Math.min(30, S.settings.textSize + Number(el.dataset.v))); save(); render(); },
  toggleVoice: () => { S.settings.voice = !S.settings.voice; save(); render(); },
  exportJSON: () => exportJSON(), exportCSV: () => exportCSV(),
  deleteNow: () => deleteAll(),
  askDelete: el => { const it = S[el.dataset.kind].find(x => x.id === el.dataset.id); if (it) go('confirmDel', { kind: el.dataset.kind, id: it.id, name: it.name }); },
  delNow: el => delEntity(el.dataset.kind, el.dataset.id),
  txnFix: el => { const t = S.txns.find(x => x.id === el.dataset.id); if (t) startWiz('txnFix', { purpose: t.purpose }, { editId: t.id }); },
  copyText: () => { const tx = $('#copytext'); if (!tx) return; navigator.clipboard.writeText(tx.value).then(() => toast('Copied.'), () => { tx.select(); toast('Press and hold to copy.'); }); }
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const fn = A[el.dataset.act]; if (!fn) return;
  e.preventDefault(); fn(el);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 'wizInput') { e.preventDefault(); if (S.ui.wiz && S.ui.wiz.voiceAmount == null) wizNext(); }
  if (e.key === 'Enter' && e.target.id === 'prio') { e.preventDefault(); A.saveWeekly(); }
});
document.addEventListener('input', e => {
  if (e.target.id === 'wizInput' && S.ui.wiz && S.ui.wiz.voiceAmount != null && e.isTrusted) {
    const keep = e.target.value; S.ui.wiz.voiceAmount = null; render();
    const i = $('#wizInput'); if (i) { i.value = keep; i.focus(); }
  }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').then(() => pushState()).catch(() => { });
render();
if (prefs.slot === 'demo') checkAuth(false); else checkAuth(true);
}
