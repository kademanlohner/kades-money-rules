/* Kade's Money Rules — private server (Cloudflare Worker).
   Holds: login passkeys, the app state, the read-only SimpleFIN link, bank data, and reminder subscriptions.
   Never logs secrets or money details. Never moves money. */
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import KMR from '../public/engine.js';

const DAY = 864e5;
const SESSION_DAYS = 90;
const enc = new TextEncoder();

/* ---------- small helpers ---------- */
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
const err = (status, message, extra = {}) => json({ error: message, ...extra }, status);
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const randHex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha256(s) { return b64u(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
function safeEqual(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function pbkdf2(secret, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  return b64u(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256));
}
const clean = s => String(s || '').replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200);

/* ---------- database ---------- */
let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)',
    'CREATE TABLE IF NOT EXISTS creds (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports TEXT, label TEXT, created INTEGER, last_used INTEGER)',
    'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, created INTEGER, expires INTEGER)',
    'CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, challenge TEXT, kind TEXT, mode TEXT, expires INTEGER)',
    'CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK (id = 1), updated_at INTEGER NOT NULL, json TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS feed_accounts (id TEXT PRIMARY KEY, org TEXT, name TEXT, currency TEXT, balance TEXT, available TEXT, balance_date INTEGER, last_seen INTEGER)',
    'CREATE TABLE IF NOT EXISTS feed_txns (acct TEXT NOT NULL, id TEXT NOT NULL, posted INTEGER, amount TEXT, description TEXT, transacted_at INTEGER, pending INTEGER DEFAULT 0, removed INTEGER DEFAULT 0, first_seen INTEGER, last_seen INTEGER, PRIMARY KEY (acct, id))',
    'CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, p256dh TEXT, auth TEXT, created INTEGER, last_ok INTEGER, last_error TEXT)',
    'CREATE TABLE IF NOT EXISTS attempts (k TEXT PRIMARY KEY, n INTEGER, reset INTEGER)'
  ].map(q => env.DB.prepare(q)));
  schemaReady = true;
}
async function getMeta(env, k) { const r = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first(); return r ? r.v : null; }
async function setMeta(env, k, v) { await env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v === null ? null : String(v)).run(); }
async function delMeta(env, k) { await env.DB.prepare('DELETE FROM meta WHERE k = ?').bind(k).run(); }
/* Slow down guessing: at most `max` tries per hour per key. */
async function limited(env, key, max) {
  const now = Date.now();
  const r = await env.DB.prepare('SELECT n, reset FROM attempts WHERE k = ?').bind(key).first();
  if (!r || r.reset < now) { await env.DB.prepare('INSERT INTO attempts (k, n, reset) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = 1, reset = excluded.reset').bind(key, now + 3600e3).run(); return false; }
  if (r.n >= max) return true;
  await env.DB.prepare('UPDATE attempts SET n = n + 1 WHERE k = ?').bind(key).run(); return false;
}

/* ---------- sessions ---------- */
function getCookie(req, name) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? m[1] : null; }
async function loggedIn(req, env) {
  const tok = getCookie(req, 'kmr_s'); if (!tok) return false;
  const r = await env.DB.prepare('SELECT expires FROM sessions WHERE hash = ?').bind(await sha256(tok)).first();
  return !!(r && r.expires > Date.now());
}
async function newSession(env) {
  const tok = randHex(32);
  await env.DB.prepare('INSERT INTO sessions (hash, created, expires) VALUES (?, ?, ?)').bind(await sha256(tok), Date.now(), Date.now() + SESSION_DAYS * DAY).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()).run();
  return `kmr_s=${tok}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
}
function makeRecoveryCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; const b = crypto.getRandomValues(new Uint8Array(16));
  const c = [...b].map(x => A[x % A.length]).join('');
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}-${c.slice(12, 16)}`;
}
const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/* ---------- passkeys ---------- */
async function userId(env) {
  let u = await getMeta(env, 'user_id'); if (!u) { u = b64u(crypto.getRandomValues(new Uint8Array(16))); await setMeta(env, 'user_id', u); } return fromB64u(u);
}
async function regOptions(req, env, body, url) {
  const setupDone = (await getMeta(env, 'setup_done')) === '1';
  let mode;
  if (!setupDone) {
    if (!env.SETUP_CODE) return err(500, 'The setup code is missing on the server.');
    if (await limited(env, 'setup', 10)) return err(429, 'Too many tries. Wait one hour.');
    if (!safeEqual(String(body.setupCode || '').trim(), String(env.SETUP_CODE).trim())) return err(401, 'That setup code is not right.');
    mode = 'setup';
  } else if (await loggedIn(req, env)) mode = 'add';
  else if (body.recoveryCode) {
    if (await limited(env, 'recovery', 5)) return err(429, 'Too many tries. Wait one hour.');
    const salt = await getMeta(env, 'recovery_salt'); const hash = await getMeta(env, 'recovery_hash');
    if (!salt || !hash || !safeEqual(await pbkdf2(normCode(body.recoveryCode), salt), hash)) return err(401, 'That recovery code is not right.');
    mode = 'recover';
  } else return err(401, 'Please sign in first.');
  const creds = (await env.DB.prepare('SELECT id, transports FROM creds').all()).results;
  const options = await generateRegistrationOptions({
    rpName: "Kade's Money Rules", rpID: url.hostname, userName: 'kade', userDisplayName: 'Kade', userID: await userId(env),
    attestationType: 'none', excludeCredentials: creds.map(c => ({ id: c.id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' }
  });
  const cid = randHex(16);
  await env.DB.prepare('INSERT INTO challenges (id, challenge, kind, mode, expires) VALUES (?, ?, ?, ?, ?)').bind(cid, options.challenge, 'reg', mode, Date.now() + 300e3).run();
  return json({ cid, options });
}
async function takeChallenge(env, cid, kind) {
  const c = await env.DB.prepare('SELECT * FROM challenges WHERE id = ? AND kind = ?').bind(String(cid || ''), kind).first();
  await env.DB.prepare('DELETE FROM challenges WHERE id = ? OR expires < ?').bind(String(cid || ''), Date.now()).run();
  return c && c.expires > Date.now() ? c : null;
}
async function newRecovery(env) {
  const code = makeRecoveryCode(); const salt = randHex(16);
  await setMeta(env, 'recovery_salt', salt); await setMeta(env, 'recovery_hash', await pbkdf2(normCode(code), salt));
  return code;
}
async function regVerify(req, env, body, url) {
  const c = await takeChallenge(env, body.cid, 'reg'); if (!c) return err(400, 'That took too long. Please try again.');
  let v;
  try { v = await verifyRegistrationResponse({ response: body.response, expectedChallenge: c.challenge, expectedOrigin: url.origin, expectedRPID: url.hostname, requireUserVerification: false }); }
  catch (e) { return err(400, 'The passkey could not be checked. Please try again.'); }
  if (!v.verified) return err(400, 'The passkey could not be checked.');
  const cr = v.registrationInfo.credential;
  await env.DB.prepare('INSERT INTO creds (id, public_key, counter, transports, label, created) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(cr.id, b64u(cr.publicKey), cr.counter || 0, JSON.stringify(cr.transports || []), clean(body.label || 'Device').slice(0, 40), Date.now()).run();
  let recoveryCode = null;
  if (c.mode === 'setup') { await setMeta(env, 'setup_done', '1'); recoveryCode = await newRecovery(env); }
  if (c.mode === 'recover') recoveryCode = await newRecovery(env);
  await setMeta(env, 'host', url.hostname);
  const cookie = await newSession(env);
  return json({ ok: true, recoveryCode }, 200, { 'set-cookie': cookie });
}
async function loginOptions(env, url) {
  const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: 'preferred' });
  const cid = randHex(16);
  await env.DB.prepare('INSERT INTO challenges (id, challenge, kind, mode, expires) VALUES (?, ?, ?, ?, ?)').bind(cid, options.challenge, 'auth', '', Date.now() + 300e3).run();
  return json({ cid, options });
}
async function loginVerify(env, body, url) {
  if (await limited(env, 'login', 30)) return err(429, 'Too many tries. Wait one hour.');
  const c = await takeChallenge(env, body.cid, 'auth'); if (!c) return err(400, 'That took too long. Please try again.');
  const id = body.response && body.response.id;
  const cred = id ? await env.DB.prepare('SELECT * FROM creds WHERE id = ?').bind(id).first() : null;
  if (!cred) return err(401, 'This passkey is not set up for this app.');
  let v;
  try {
    v = await verifyAuthenticationResponse({ response: body.response, expectedChallenge: c.challenge, expectedOrigin: url.origin, expectedRPID: url.hostname, requireUserVerification: false,
      credential: { id: cred.id, publicKey: fromB64u(cred.public_key), counter: cred.counter, transports: cred.transports ? JSON.parse(cred.transports) : undefined } });
  } catch (e) { return err(401, 'Sign in did not work. Please try again.'); }
  if (!v.verified) return err(401, 'Sign in did not work.');
  await setMeta(env, 'host', url.hostname);
  await env.DB.prepare('UPDATE creds SET counter = ?, last_used = ? WHERE id = ?').bind(v.authenticationInfo.newCounter, Date.now(), cred.id).run();
  return json({ ok: true }, 200, { 'set-cookie': await newSession(env) });
}

/* ---------- SimpleFIN (read-only) ---------- */
const devHttpOK = (env, u) => env.SF_ALLOW_HTTP === '1' && u.protocol === 'http:' && u.hostname === '127.0.0.1';
function decodeSetupToken(env, token) {
  let u;
  try { u = new URL(atob(String(token).trim())); } catch (e) { return null; }
  return u.protocol === 'https:' || devHttpOK(env, u) ? u.toString() : null;
}
async function sfConnect(env, body) {
  if (await limited(env, 'sfconnect', 10)) return err(429, 'Too many tries. Wait one hour.');
  const claimUrl = decodeSetupToken(env, body.token);
  if (!claimUrl) return err(400, 'That does not look like a SimpleFIN setup token. Copy it again.');
  let r;
  try { r = await fetch(claimUrl, { method: 'POST', headers: { 'content-length': '0' } }); } catch (e) { return err(502, 'SimpleFIN could not be reached. Try again soon.'); }
  if (r.status === 403) return err(400, 'That token was already used or is not valid. Make a new one in SimpleFIN.');
  if (!r.ok) return err(502, 'SimpleFIN said no. Try again soon.');
  const access = (await r.text()).trim();
  let au; try { au = new URL(access); } catch (e) { return err(502, 'SimpleFIN sent something unexpected.'); }
  if ((au.protocol !== 'https:' && !devHttpOK(env, au)) || !au.username) return err(502, 'SimpleFIN sent something unexpected.');
  await setMeta(env, 'sf_access', access);
  await setMeta(env, 'sf_connected_at', Date.now());
  await delMeta(env, 'sf_error');
  const s = await sfSync(env, 'connect');
  return json({ ok: true, status: s });
}
async function sfSync(env, why) {
  const access = await getMeta(env, 'sf_access');
  if (!access) return { connected: false };
  const now = Date.now();
  await setMeta(env, 'sf_last_attempt', now);
  const u = new URL(access);
  const auth = 'Basic ' + btoa(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password));
  u.username = ''; u.password = '';
  const first = !(await getMeta(env, 'sf_last_success'));
  const start = Math.floor((now - (first ? 90 : 35) * DAY) / 1000);
  const base = u.toString().replace(/\/$/, '');
  let r;
  try { r = await fetch(`${base}/accounts?start-date=${start}&pending=1`, { headers: { authorization: auth } }); }
  catch (e) { await setMeta(env, 'sf_error', 'SimpleFIN could not be reached.'); return sfStatus(env); }
  if (r.status === 403) { await setMeta(env, 'sf_error', 'Access was turned off or the link expired. Reconnect in Settings.'); return sfStatus(env); }
  if (r.status === 402) { await setMeta(env, 'sf_error', 'SimpleFIN says payment is needed on your SimpleFIN account.'); return sfStatus(env); }
  if (!r.ok) { await setMeta(env, 'sf_error', `SimpleFIN error (${r.status}). Will try again later.`); return sfStatus(env); }
  let data; try { data = await r.json(); } catch (e) { await setMeta(env, 'sf_error', 'SimpleFIN sent data that could not be read.'); return sfStatus(env); }
  const stmts = [];
  for (const a of (data.accounts || [])) {
    if (!a || !a.id) continue;
    const org = a.org ? (a.org.name || a.org.domain || '') : '';
    stmts.push(env.DB.prepare('INSERT INTO feed_accounts (id, org, name, currency, balance, available, balance_date, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET org=excluded.org, name=excluded.name, currency=excluded.currency, balance=excluded.balance, available=excluded.available, balance_date=excluded.balance_date, last_seen=excluded.last_seen')
      .bind(String(a.id), clean(org), clean(a.name), clean(a.currency || 'USD'), String(a.balance ?? ''), a['available-balance'] == null ? null : String(a['available-balance']), Number(a['balance-date']) || null, now));
    for (const t of (a.transactions || [])) {
      if (!t || !t.id) continue;
      stmts.push(env.DB.prepare('INSERT INTO feed_txns (acct, id, posted, amount, description, transacted_at, pending, removed, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT(acct, id) DO UPDATE SET posted=excluded.posted, amount=excluded.amount, description=excluded.description, transacted_at=excluded.transacted_at, pending=excluded.pending, removed=0, last_seen=excluded.last_seen')
        .bind(String(a.id), String(t.id), Number(t.posted) || 0, String(t.amount ?? ''), clean(t.description), Number(t.transacted_at) || null, t.pending ? 1 : 0, now, now));
    }
    /* A pending item that vanished from the window was dropped or replaced by the bank. */
    stmts.push(env.DB.prepare('UPDATE feed_txns SET removed = 1 WHERE acct = ? AND pending = 1 AND last_seen < ? AND COALESCE(NULLIF(posted, 0), transacted_at, 0) > ?').bind(String(a.id), now, start + 86400));
  }
  for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
  const errs = (data.errors || data.errlist || []).map(e => clean(typeof e === 'string' ? e : (e && (e.msg || e.message)) || '')).filter(Boolean).slice(0, 10);
  await setMeta(env, 'sf_errors', JSON.stringify(errs));
  await setMeta(env, 'sf_last_success', now);
  await delMeta(env, 'sf_error');
  console.log(JSON.stringify({ event: 'sync_ok', why, accounts: (data.accounts || []).length }));
  return sfStatus(env);
}
async function sfStatus(env) {
  const access = await getMeta(env, 'sf_access');
  return { connected: !!access, connectedAt: Number(await getMeta(env, 'sf_connected_at')) || null, lastAttempt: Number(await getMeta(env, 'sf_last_attempt')) || null,
    lastSuccess: Number(await getMeta(env, 'sf_last_success')) || null, error: await getMeta(env, 'sf_error'), bankMessages: JSON.parse((await getMeta(env, 'sf_errors')) || '[]') };
}
async function feed(env) {
  const status = await sfStatus(env);
  const accounts = (await env.DB.prepare('SELECT * FROM feed_accounts').all()).results.map(a => ({ id: a.id, org: a.org, name: a.name, currency: a.currency, balance: a.balance, available: a.available, balanceDate: a.balance_date, lastSeen: a.last_seen }));
  const since = Math.floor((Date.now() - 120 * DAY) / 1000);
  const txns = (await env.DB.prepare('SELECT * FROM feed_txns WHERE COALESCE(NULLIF(posted, 0), transacted_at, 0) >= ? OR removed = 1').bind(since).all()).results
    .map(t => ({ acct: t.acct, id: t.id, posted: t.posted, amount: t.amount, description: t.description, transactedAt: t.transacted_at, pending: !!t.pending, removed: !!t.removed }));
  return { ...status, accounts, txns };
}

/* ---------- Web Push (no payload, so nothing private reaches the lock screen) ---------- */
async function vapid(env) {
  let pub = await getMeta(env, 'vapid_pub'), priv = await getMeta(env, 'vapid_priv');
  if (!pub || !priv) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey)); priv = JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey));
    await setMeta(env, 'vapid_pub', pub); await setMeta(env, 'vapid_priv', priv);
  }
  return { pub, priv: JSON.parse(priv) };
}
async function sendPush(env, sub, host) {
  const { pub, priv } = await vapid(env);
  const aud = new URL(sub.endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: `https://${host}` })));
  const key = await crypto.subtle.importKey('jwk', priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`)));
  let r;
  try { r = await fetch(sub.endpoint, { method: 'POST', headers: { authorization: `vapid t=${head}.${body}.${sig}, k=${pub}`, ttl: '3600', urgency: 'normal', 'content-length': '0' } }); }
  catch (e) { await env.DB.prepare('UPDATE push_subs SET last_error = ? WHERE endpoint = ?').bind('Could not reach the phone service.', sub.endpoint).run(); return false; }
  if (r.status === 404 || r.status === 410) { await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(sub.endpoint).run(); return false; }
  if (!r.ok) { await env.DB.prepare('UPDATE push_subs SET last_error = ? WHERE endpoint = ?').bind(`Phone service error ${r.status}.`, sub.endpoint).run(); return false; }
  await env.DB.prepare('UPDATE push_subs SET last_ok = ?, last_error = NULL WHERE endpoint = ?').bind(Date.now(), sub.endpoint).run();
  return true;
}
async function pushAll(env, kind, host) {
  await setMeta(env, 'notice', JSON.stringify({ kind, at: Date.now() }));
  const subs = (await env.DB.prepare('SELECT * FROM push_subs').all()).results;
  let ok = 0; for (const s of subs) if (await sendPush(env, s, host)) ok++;
  return { sent: ok, total: subs.length };
}
const NOTICE = {
  morning: { title: "Kade's Money Rules", body: "Good morning. Check today's goals. If it is optional, it waits.", url: '/#goals' },
  checkin: { title: "Kade's Money Rules", body: 'Time for your daily check-in.', url: '/#checkin' },
  weekly: { title: "Kade's Money Rules", body: 'Time for your check-in and weekly money check.', url: '/#weekly' },
  test: { title: "Kade's Money Rules", body: 'Test reminder. Reminders are working.', url: '/' }
};

/* ---------- scheduled work ---------- */
function laParts(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute), wd: p.weekday };
}
const toMin = s => { const m = /^(\d{2}):(\d{2})$/.exec(s || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
function inQuiet(min, qs, qe) { if (qs === null || qe === null || qs === qe) return false; return qs < qe ? (min >= qs && min < qe) : (min >= qs || min < qe); }
async function scheduled(env, host) {
  await ensureSchema(env);
  const now = Date.now();
  const last = Number(await getMeta(env, 'sf_last_success')) || 0, tried = Number(await getMeta(env, 'sf_last_attempt')) || 0;
  if (await getMeta(env, 'sf_access') && now - last > 6 * 3600e3 && now - tried > 3600e3) { try { await sfSync(env, 'schedule'); } catch (e) { console.log(JSON.stringify({ event: 'sync_fail' })); } }
  const row = await env.DB.prepare('SELECT json FROM app_state WHERE id = 1').first(); if (!row) return;
  let st; try { st = JSON.parse(row.json); } catch (e) { return; }
  const set = st.settings || {}; if (!set.remindersOn) return;
  const t = laParts(now);
  if (inQuiet(t.min, toMin(set.quietStart), toMin(set.quietEnd))) return;
  const mm = toMin(set.morningTime || '09:00');
  if (set.morningOn !== false && mm !== null && t.min - mm >= 0 && t.min - mm < 15 && (await getMeta(env, 'notified_morning')) !== t.date) {
    await setMeta(env, 'notified_morning', t.date); await pushAll(env, 'morning', host); return;
  }
  const rm = toMin(set.reminderTime); if (rm === null) return;
  const since = t.min - rm; if (since < 0 || since >= 15) return;
  if ((await getMeta(env, 'notified_day')) === t.date) return;
  const doneToday = (st.checkins || []).some(c => c.date === t.date);
  const ws = KMR.weekStart(t.date);
  const weeklyDue = set.weeklyReview && t.wd === 'Sat' && !(st.weekly || []).some(w => w.date >= ws);
  if (doneToday && !weeklyDue) return;
  await setMeta(env, 'notified_day', t.date);
  await pushAll(env, weeklyDue ? 'weekly' : 'checkin', host);
}

/* ---------- router ---------- */
async function api(req, env, url) {
  await ensureSchema(env);
  const path = url.pathname.replace(/^\/api/, '');
  const m = req.method;
  if (m !== 'GET') {
    if (req.headers.get('x-kmr') !== '1') return err(403, 'Blocked.');
    const o = req.headers.get('origin'); if (o && o !== url.origin) return err(403, 'Blocked.');
  }
  let body = {};
  if (m === 'POST' || m === 'PUT') { try { body = await req.json(); } catch (e) { body = {}; } }

  if (path === '/auth/status' && m === 'GET') return json({ setupDone: (await getMeta(env, 'setup_done')) === '1', loggedIn: await loggedIn(req, env), serverTime: Date.now() });
  if (path === '/auth/register/options' && m === 'POST') return regOptions(req, env, body, url);
  if (path === '/auth/register/verify' && m === 'POST') return regVerify(req, env, body, url);
  if (path === '/auth/login/options' && m === 'POST') return loginOptions(env, url);
  if (path === '/auth/login/verify' && m === 'POST') return loginVerify(env, body, url);
  if (path === '/notice' && m === 'GET') { const n = JSON.parse((await getMeta(env, 'notice')) || '{}'); return json(NOTICE[n.kind] || NOTICE.checkin); }

  if (!(await loggedIn(req, env))) return err(401, 'Please sign in.');

  if (path === '/auth/logout' && m === 'POST') { const tok = getCookie(req, 'kmr_s'); if (tok) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha256(tok)).run(); return json({ ok: true }, 200, { 'set-cookie': 'kmr_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' }); }
  if (path === '/auth/devices' && m === 'GET') return json((await env.DB.prepare('SELECT id, label, created, last_used FROM creds ORDER BY created').all()).results);
  if (path.startsWith('/auth/devices/') && m === 'DELETE') {
    const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM creds').first()).n;
    if (n <= 1) return err(400, 'Keep at least one device.');
    await env.DB.prepare('DELETE FROM creds WHERE id = ?').bind(decodeURIComponent(path.slice(14))).run(); return json({ ok: true });
  }
  if (path === '/auth/recovery' && m === 'POST') return json({ recoveryCode: await newRecovery(env) });

  if (path === '/state' && m === 'GET') { const r = await env.DB.prepare('SELECT updated_at, json FROM app_state WHERE id = 1').first(); return json(r ? { updatedAt: r.updated_at, json: r.json } : { updatedAt: 0, json: null }); }
  if (path === '/state' && m === 'PUT') {
    if (typeof body.json !== 'string' || body.json.length > 1500000) return err(400, 'Data too large.');
    try { JSON.parse(body.json); } catch (e) { return err(400, 'Bad data.'); }
    const cur = await env.DB.prepare('SELECT updated_at, json FROM app_state WHERE id = 1').first();
    if (cur && cur.updated_at > Number(body.base || 0) && !body.force) return json({ conflict: true, updatedAt: cur.updated_at, json: cur.json }, 409);
    const at = Math.max(Date.now(), Number(body.updatedAt || 0), cur ? cur.updated_at + 1 : 0);
    await env.DB.prepare('INSERT INTO app_state (id, updated_at, json) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, json = excluded.json').bind(at, body.json).run();
    return json({ ok: true, updatedAt: at });
  }

  if (path === '/bank/status' && m === 'GET') return json(await sfStatus(env));
  if (path === '/bank/feed' && m === 'GET') return json(await feed(env));
  if (path === '/bank/connect' && m === 'POST') return sfConnect(env, body);
  if (path === '/bank/sync' && m === 'POST') {
    const tried = Number(await getMeta(env, 'sf_last_attempt')) || 0;
    if (Date.now() - tried < 15 * 60e3) return json({ ...(await sfStatus(env)), waited: true });
    return json(await sfSync(env, 'manual'));
  }
  if (path === '/bank' && m === 'DELETE') {
    await env.DB.batch(['DELETE FROM feed_txns', 'DELETE FROM feed_accounts', "DELETE FROM meta WHERE k LIKE 'sf_%'"].map(q => env.DB.prepare(q)));
    return json({ ok: true });
  }

  if (path === '/push/key' && m === 'GET') return json({ key: (await vapid(env)).pub });
  if (path === '/push/subs' && m === 'GET') return json((await env.DB.prepare('SELECT created, last_ok, last_error FROM push_subs').all()).results);
  if (path === '/push/sub' && m === 'POST') {
    const s = body.sub || {}; if (!s.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys) return err(400, 'Bad subscription.');
    await env.DB.prepare('INSERT INTO push_subs (endpoint, p256dh, auth, created) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth').bind(s.endpoint, String(s.keys.p256dh || ''), String(s.keys.auth || ''), Date.now()).run();
    return json({ ok: true });
  }
  if (path === '/push/sub' && m === 'DELETE') { await env.DB.prepare('DELETE FROM push_subs').run(); return json({ ok: true }); }
  if (path === '/push/test' && m === 'POST') return json(await pushAll(env, 'test', url.hostname));

  if (path === '/export' && m === 'GET') {
    const r = await env.DB.prepare('SELECT updated_at, json FROM app_state WHERE id = 1').first();
    return json({ app: "Kade's Money Rules", exported: new Date().toISOString(), demo: false, state: r ? JSON.parse(r.json) : null, bank: await feed(env) });
  }
  if (path === '/delete-all' && m === 'POST') {
    if (body.confirm !== 'DELETE') return err(400, 'Not confirmed.');
    await env.DB.batch(['DELETE FROM app_state', 'DELETE FROM feed_txns', 'DELETE FROM feed_accounts', 'DELETE FROM push_subs', 'DELETE FROM sessions', 'DELETE FROM creds', 'DELETE FROM challenges', 'DELETE FROM meta'].map(q => env.DB.prepare(q)));
    return json({ ok: true }, 200, { 'set-cookie': 'kmr_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
  }
  return err(404, 'Not found.');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await api(req, env, url); }
      catch (e) { console.log(JSON.stringify({ event: 'api_error', path: url.pathname, name: e && e.name })); return err(500, 'Something went wrong. Please try again.'); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => { await ensureSchema(env); const host = (await getMeta(env, 'host')) || 'localhost'; await scheduled(env, host); })().catch(() => console.log(JSON.stringify({ event: 'cron_error' }))));
  }
};
