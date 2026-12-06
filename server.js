'use strict';
// vb0ard: a standalone Vestaboard app on /hydrocloud.
// One port (8080) behind a Cloudflare Tunnel + Cloudflare Access (Microsoft Entra): every request must carry
// a valid Access token, checked here too. The board connection (local or cloud API, keys, size) and the
// message library folder come from the hydrocloud console (or environment variables until it exists).
// Users write, save, generate, schedule and send messages; the server runs schedules and the 20s break.

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CFG_FILE = path.join(DATA_DIR, 'config.json');
const PUBLIC = path.join(__dirname, 'public');
const VERSION = require('./package.json').version;
const BUILD = readText(path.join(__dirname, 'build.txt')) || 'dev';
const VB = require('./public/vestaboard.js');

if (!process.env.VB0ARD_LIBRARY_DIR && fs.existsSync('/library')) process.env.VB0ARD_LIBRARY_DIR = '/library';

// Cloudflare Access
const CF_TEAM_RAW = String(process.env.CF_TEAM_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
const CF_TEAM_HOST = CF_TEAM_RAW && CF_TEAM_RAW.indexOf('.') < 0 ? CF_TEAM_RAW + '.cloudflareaccess.com' : CF_TEAM_RAW;
const CF_AUD = String(process.env.CF_AUD || '').trim();
const CF_ON = !!(CF_TEAM_HOST && CF_AUD);
const CF_CERTS_URL = process.env.CF_CERTS_URL || (CF_TEAM_HOST ? 'https://' + CF_TEAM_HOST + '/cdn-cgi/access/certs' : '');
const OPEN = /^(1|true|yes)$/i.test(process.env.VB0ARD_OPEN || '');            // testing on your own network only
const LAUNCHER = /^(1|true|yes)$/i.test(process.env.VB0ARD_LAUNCHER || '');    // vb0ard.com: only the connect screen
const CONSOLE_TOKEN = String(process.env.HYDROCLOUD_TOKEN || process.env.CONSOLE_TOKEN || '').trim();   // shared with the hydrocloud console
const HC = require('./lib/hydrocloud.js')({ dataDir: DATA_DIR });        // board API settings come from the console

function readText(f) { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return ''; } }

// ---------------- config (/data/config.json) ----------------
// { vestaboard: { mode, host, key, cloudKey, size (set by the console), saved: [...] (set by users) } }

function loadCfg() {
  try { return JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) || {}; } catch (e) { return {}; }
}

function saveCfg(c) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(CFG_FILE)) fs.copyFileSync(CFG_FILE, CFG_FILE + '.bak');
  fs.writeFileSync(CFG_FILE + '.tmp', JSON.stringify(c, null, 2));
  fs.renameSync(CFG_FILE + '.tmp', CFG_FILE);
}

// ---------------- the board ----------------
const VB_CLOUD_URL = String(process.env.VB_CLOUD_URL || 'https://cloud.vestaboard.com').replace(/\/+$/, '');
// The connection (mode, address, keys, size) comes only from the hydrocloud console (lib/hydrocloud.js).
// /data/config.json keeps what users make: saved messages (schedules are in their own file).
function vbSettings(c) {
  const v = c.vestaboard || {};
  const b = HC.board() || {};
  const out = {
    mode: b.mode === 'cloud' ? 'cloud' : 'local',
    host: b.host || '',
    key: b.key || '',
    cloudKey: b.cloudKey || '',
    size: VB.SIZES[b.size] ? b.size : 'note',
    saved: Array.isArray(v.saved) ? v.saved : [],
  };
  out.ready = out.mode === 'cloud' ? !!out.cloudKey : !!(out.host && out.key);
  return out;
}

function notReady() {
  const st = HC.status();
  if (st.problem) return st.problem;
  if (!st.source) {
    const e = Object.entries(st.errors).map(x => x[0] + ': ' + x[1]).join(' · ');
    return 'waiting for the hydrocloud console' + (e ? ' · ' + e : '');
  }
  return 'the hydrocloud console has no board connection for this app yet';
}

function vbPublic(c, brief) {
  const v = vbSettings(c);
  const saved = v.saved.map(m => brief ? { id: m.id, name: m.name } : m);
  if (brief) return { ready: v.ready, size: v.size, saved, mode: v.mode };
  return {
    mode: v.mode, host: v.host, hasKey: !!v.key, hasCloudKey: !!v.cloudKey,
    ready: v.ready, console: HC.status().source, why: v.ready ? '' : notReady(),
    size: v.size, rows: VB.SIZES[v.size].rows, cols: VB.SIZES[v.size].cols, saved,
  };
}

function cleanSaved(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).slice(0, 50).map(m => {
    m = m && typeof m === 'object' ? m : {};
    let id = typeof m.id === 'string' && /^[a-z0-9]{6,24}$/.test(m.id) ? m.id : crypto.randomBytes(6).toString('hex');
    while (seen.has(id)) id = crypto.randomBytes(6).toString('hex');
    seen.add(id);
    const text = String(m.text || '').slice(0, 400);
    const name = String(m.name || '').trim().slice(0, 40) || text.replace(/\{[^}]*\}/g, '').trim().split('\n')[0].slice(0, 24) || 'message';
    return { id, name, text, align: m.align === 'left' ? 'left' : 'center' };
  }).filter(m => m.text.trim());
}

// "192.168.1.60" -> http://192.168.1.60:7000
function vbBase(host) {
  let h = String(host || '').trim().replace(/\/+$/, '');
  if (!h) throw new Error('add your vestaboard\'s address first');
  if (!/^https?:\/\//i.test(h)) h = 'http://' + h;
  let u;
  try { u = new URL(h); } catch (e) { throw new Error('that vestaboard address doesn\'t look right'); }
  if (!u.port) u.port = '7000';
  return u.origin;
}

function vbRequest(host, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(vbBase(host) + p); } catch (e) { return reject(e); }
    const req = http.request(u, {
      method, timeout: 8000,
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not json */ }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => reject(new Error("can't reach the vestaboard at " + u.host + (e.message === 'timeout' ? ' (timed out)' : ''))));
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

// Vestaboard's Cloud API. The cloud key only ever goes to VB_CLOUD_URL.
function vbCloudRequest(key, method, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(VB_CLOUD_URL + '/');
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method, timeout: 10000,
      headers: { 'Content-Type': 'application/json', 'X-Vestaboard-Token': key },
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not json */ }
        resolve({ status: res.statusCode, text, json, cloud: true });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => reject(new Error("can't reach vestaboard's cloud" + (e.message === 'timeout' ? ' (timed out)' : ' · is the internet up?'))));
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

function vbError(r) {
  const who = r.cloud ? 'vestaboard\'s cloud' : 'the vestaboard';
  if (r.status === 401 || r.status === 403) return who + ' rejected the ' + (r.cloud ? 'cloud ' : '') + 'key (' + r.status + ')';
  if (r.status === 423) return 'the board is muted or in quiet hours';
  if (r.status === 429) return 'vestaboard\'s cloud says too many messages · try again in a moment';
  return who + ' returned http ' + r.status;
}

// The board's current message as rows of codes (the reply can be a bare array or wrapped).
function vbRows(j) {
  if (Array.isArray(j)) return j;
  if (j && Array.isArray(j.message)) return j.message;
  if (j && j.message && typeof j.message.layout === 'string') { try { return JSON.parse(j.message.layout); } catch (e) { /* bad */ } }
  if (j && j.currentMessage && typeof j.currentMessage.layout === 'string') { try { return JSON.parse(j.currentMessage.layout); } catch (e) { /* bad */ } }
  return null;
}

async function vbRead(v) {
  const r = v.mode === 'cloud'
    ? await vbCloudRequest(v.cloudKey, 'GET')
    : await vbRequest(v.host, 'GET', '/local-api/message', { 'X-Vestaboard-Local-Api-Key': v.key });
  if (r.status !== 200) throw new Error(vbError(r));
  const rows = vbRows(r.json);
  if (!rows) throw new Error('the vestaboard sent back something unexpected');
  return rows;
}

async function vbWrite(v, rows) {
  if (!v.ready) throw new Error('set up your vestaboard first');
  const r = v.mode === 'cloud'
    ? await vbCloudRequest(v.cloudKey, 'POST', { characters: rows })
    : await vbRequest(v.host, 'POST', '/local-api/message', { 'X-Vestaboard-Local-Api-Key': v.key }, rows);
  // 409: the board says this exact message is already up (even if a flap stuck on the wrong character)
  if (r.status === 409) throw Object.assign(new Error('that message is already on the board'), { code: 409, sameMessage: true });
  if (r.status < 200 || r.status >= 300) throw new Error(vbError(r));
}

// text (or a saved message's id) -> laid-out rows, or an error message for the person
function vbCompose(v, b) {
  let text = b.text, align = b.align;
  if (b.saved || b.message) {
    const m = v.saved.find(x => x.id === (b.saved || b.message));
    if (!m) return { error: 'that saved message is gone' };
    text = m.text; align = m.align;
  }
  if (Array.isArray(b.characters)) {
    const dims = VB.SIZES[v.size];
    const ok = b.characters.length === dims.rows && b.characters.every(row => Array.isArray(row) && row.length === dims.cols &&
      row.every(c => Number.isInteger(c) && c >= 0 && c <= 70));
    return ok ? { rows: b.characters } : { error: 'characters must be ' + dims.rows + ' rows of ' + dims.cols };
  }
  const l = VB.layout(text, v.size, align);
  if (l.empty) return { error: 'the message is blank' };
  if (l.overflow) return { error: 'too long for the board · ' + VB.SIZES[v.size].rows + ' lines of ' + VB.SIZES[v.size].cols + ' max' };
  return { rows: l.rows };
}


const clamp = (v, lo, hi, d) => { v = parseInt(v, 10); return isNaN(v) ? d : Math.max(lo, Math.min(hi, v)); };


// ---------------- http plumbing ----------------

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', d => {
      size += d.length;
      if (size > 1e6) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(d);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

// ---------------- Cloudflare Access ----------------
// Every request through the tunnel carries a token Cloudflare signed after the Entra sign-in.
// We check it ourselves (signature, audience, issuer, expiry) so nothing gets in without it.
let jwks = { at: 0, keys: new Map() };
let jwksLoading = null;

function loadJwks(force) {
  if (!force && jwks.keys.size && Date.now() - jwks.at < 3600e3) return Promise.resolve(jwks.keys);
  if (!jwksLoading) {
    jwksLoading = (async () => {
      const r = await fetch(CF_CERTS_URL);
      if (!r.ok) throw new Error('cloudflare certs http ' + r.status);
      const j = await r.json();
      const m = new Map();
      for (const k of j.keys || []) {
        try { m.set(k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })); } catch (e) { /* skip odd keys */ }
      }
      jwks = { at: Date.now(), keys: m };
      return m;
    })().finally(() => { jwksLoading = null; });
  }
  return jwksLoading;
}

const b64url = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

async function verifyAccess(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('no token');
  let header, payload;
  try {
    header = JSON.parse(b64url(parts[0]).toString('utf8'));
    payload = JSON.parse(b64url(parts[1]).toString('utf8'));
  } catch (e) { throw new Error('malformed token'); }
  if (header.alg !== 'RS256') throw new Error('unexpected algorithm');
  let keys = await loadJwks(false);
  let key = keys.get(header.kid);
  if (!key && Date.now() - jwks.at > 60e3) { keys = await loadJwks(true); key = keys.get(header.kid); }   // keys rotate
  if (!key) throw new Error('unknown signing key');
  if (!crypto.verify('sha256', Buffer.from(parts[0] + '.' + parts[1]), key, b64url(parts[2]))) throw new Error('bad signature');
  const now = Date.now() / 1000;
  if (typeof payload.exp !== 'number' || payload.exp < now - 30) throw new Error('expired');
  if (typeof payload.nbf === 'number' && payload.nbf > now + 30) throw new Error('not valid yet');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (aud.indexOf(CF_AUD) < 0) throw new Error('wrong audience');
  if (payload.iss !== 'https://' + CF_TEAM_HOST) throw new Error('wrong issuer');
  return { email: payload.email || null, service: payload.common_name || null };
}

function cookie(req, name) {
  const m = String(req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : '';
}



// ---------------- who's asking ----------------

async function vestaboardApi(req, res, p, cfg, auth, admin) {
  const v = vbSettings(cfg);
  const fail = (e, code) => send(res, e.code || code || 502, Object.assign({ error: e.message }, e.waitMs ? { waitMs: e.waitMs } : {}, e.sameMessage ? { sameMessage: true } : {}));
  const userView = c => Object.assign(vbPublic(c), { host: '', managed: true });   // no address for users

  if (p === '/api/vestaboard' && req.method === 'GET') return send(res, 200, admin ? vbPublic(cfg) : userView(cfg));

  // users can only change saved messages; the connection (mode, address, keys, size) is set in /admin
  if (!admin && p === '/api/vestaboard' && req.method === 'PUT') {
    const b = await readBody(req);
    if (!Array.isArray(b.saved)) return send(res, 403, { error: 'the board connection is set up in the hydrocloud console' });
    const next = Object.assign({}, cfg, { vestaboard: Object.assign({}, cfg.vestaboard || {}, { saved: cleanSaved(b.saved) }) });
    saveCfg(next);
    return send(res, 200, userView(next));
  }
  if (!admin && (p === '/api/vestaboard/enable' || p === '/api/vestaboard/test')) {
    return send(res, 403, { error: 'the board connection is set up in the hydrocloud console' });
  }

  if (p === '/api/vestaboard' && req.method === 'PUT') {
    const b = await readBody(req);
    const cur = Object.assign({}, cfg.vestaboard || {});
    if (typeof b.host === 'string' && b.host.trim() !== (cur.host || '')) {
      try { if (b.host.trim()) vbBase(b.host); } catch (e) { return fail(e, 400); }
      cur.host = b.host.trim();
      if (typeof b.key !== 'string' || !b.key.trim()) cur.key = '';   // a new board needs its own key
    }
    if (typeof b.key === 'string' && b.key.trim()) cur.key = b.key.trim();
    if (b.clearKey === true) cur.key = '';
    if (b.mode === 'local' || b.mode === 'cloud') cur.mode = b.mode;
    if (typeof b.cloudKey === 'string' && b.cloudKey.trim()) cur.cloudKey = b.cloudKey.trim();
    if (b.clearCloudKey === true) cur.cloudKey = '';
    if (VB.SIZES[b.size]) cur.size = b.size;
    if (Array.isArray(b.saved)) cur.saved = cleanSaved(b.saved);
    const next = Object.assign({}, cfg, { vestaboard: cur });
    saveCfg(next);
    return send(res, 200, vbPublic(next));
  }

  // One-time: trade the enablement token Vestaboard emailed you for the Local API key, and keep it.
  if (p === '/api/vestaboard/enable' && req.method === 'POST') {
    const b = await readBody(req);
    const host = String(b.host || v.host || '').trim();
    const token = String(b.token || '').trim();
    if (!token) return send(res, 400, { error: 'paste the enablement token from vestaboard\'s email' });
    let r;
    try { r = await vbRequest(host, 'POST', '/local-api/enablement', { 'X-Vestaboard-Local-Api-Enablement-Token': token }); }
    catch (e) { return fail(e); }
    const key = r.json && (r.json.apiKey || r.json.api_key);
    if (r.status >= 300 || !key) return send(res, 502, { error: r.status === 401 || r.status === 403 ? 'the vestaboard didn\'t accept that enablement token' : r.status >= 300 ? vbError(r) : 'the vestaboard didn\'t send back a key' });
    const next = Object.assign({}, cfg, { vestaboard: Object.assign({}, cfg.vestaboard || {}, { host, key }) });
    saveCfg(next);
    return send(res, 200, vbPublic(next));
  }

  // Test typed details before saving. The saved key is only ever sent to the saved board.
  if (p === '/api/vestaboard/test' && req.method === 'POST') {
    const b = await readBody(req);
    if (v.mode === 'cloud') {
      const key = v.cloudKey;
      if (!key) return send(res, 200, { ok: false, error: 'add the cloud api key' });
      try {
        const rows = await vbRead({ mode: 'cloud', cloudKey: key });
        return send(res, 200, { ok: true, rows: rows.length, cols: (rows[0] || []).length });
      } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
    }
    const host = v.host, key = v.key;
    if (!host) return send(res, 200, { ok: false, error: 'add the vestaboard\'s address' });
    if (!key) return send(res, 200, { ok: false, error: 'add the local api key' });
    try {
      const rows = await vbRead({ host, key });
      return send(res, 200, { ok: true, rows: rows.length, cols: (rows[0] || []).length });
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }

  // library, holidays, schedules, status (lib/vestaboard-extras.js)
  if (await VBX.handle(req, res, p, cfg, auth, admin)) return;

  if (!v.ready) return send(res, 503, { error: notReady() });

  if (p === '/api/vestaboard/current' && req.method === 'GET') {
    try { return send(res, 200, Object.assign({ characters: await vbRead(v) }, VBX.status())); } catch (e) { return fail(e); }
  }

  // every message goes through VBX: one message every 20 seconds, whoever sends it
  // "clear & resend": blank the board, wait 15s, send the message again (fixes a flap that stuck)
  if (p === '/api/vestaboard/reset' && req.method === 'POST') {
    try {
      const r = await VBX.resetAndSend(v, await readBody(req), auth.user || (auth.mode === 'key' ? 'access key' : ''));
      return send(res, 200, { ok: true, resetting: true, characters: r.rows, sendsInMs: Math.max(0, r.sendsAt - Date.now()), waitMs: VBX.waitMs() });
    } catch (e) { return fail(e); }
  }

  if (p === '/api/vestaboard/send' && req.method === 'POST') {
    try {
      const rows = await VBX.sendMessage(v, await readBody(req));
      return send(res, 200, { ok: true, characters: rows, waitMs: VBX.waitMs() });
    } catch (e) { return fail(e); }
  }

  return send(res, 404, { error: 'not found' });
}

async function authenticate(req) {
  if (!CF_ON) return OPEN ? { ok: true, mode: 'open', user: 'home network' } : { ok: false, mode: 'off', reason: 'cloudflare access is not set up' };
  const token = req.headers['cf-access-jwt-assertion'] || cookie(req, 'CF_Authorization');
  try {
    const who = await verifyAccess(token);
    if (!who.email) return { ok: false, mode: 'cloudflare', reason: 'service tokens can\'t use vb0ard' };
    return { ok: true, mode: 'cloudflare', user: who.email };
  } catch (e) {
    return { ok: false, mode: 'cloudflare', reason: e.message };
  }
}

function consoleOk(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  const given = Buffer.from(m ? m[1].trim() : ''), want = Buffer.from(CONSOLE_TOKEN);
  return want.length >= 16 && given.length === want.length && crypto.timingSafeEqual(given, want);
}

// ---------------- API ----------------

async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') return send(res, 200, { ok: true, version: VERSION });
  if (LAUNCHER) {
    if (p === '/api/info') return send(res, 200, { launcher: true, version: VERSION, build: BUILD });
    return send(res, 404, { error: 'this is the vb0ard launcher · connect to your own board' });
  }

  // hydrocloud console: the board connection and its status, with the console's token
  if (p === '/api/console' || p.startsWith('/api/console/')) {
    if (!CONSOLE_TOKEN) return send(res, 503, { error: 'set HYDROCLOUD_TOKEN on the container to manage vb0ard from the hydrocloud console' });
    if (!consoleOk(req)) { await new Promise(r => setTimeout(r, 500)); return send(res, 401, { error: 'wrong console token' }); }
    const cfg = loadCfg();
    const auth = { ok: true, mode: 'admin', user: 'hydrocloud console' };
    if (p === '/api/console' && req.method === 'GET') {
      return send(res, 200, { app: 'vb0ard', version: VERSION, build: BUILD, cloudflare: CF_ON, console: HC.status(), board: vbPublic(cfg), library: VBX.libInfo(cfg, true), status: VBX.status() });
    }
    // the console changed this app's settings: fetch them now instead of at the next minute
    if (p === '/api/console/refresh' && req.method === 'POST') {
      const st = await HC.refresh();
      console.log('[console] refresh · ' + (st.source || 'no answer'));
      return send(res, 200, { console: st, board: vbPublic(loadCfg()) });
    }
    const map = { '/api/console/test': '/api/vestaboard/test' };
    if (map[p]) { console.log('[console] ' + req.method + ' ' + p); return vestaboardApi(req, res, map[p], cfg, auth, true); }
    return send(res, 404, { error: 'not found' });
  }

  const auth = await authenticate(req);
  if (!auth.ok) {
    if (auth.mode === 'off') return send(res, 503, { error: 'vb0ard needs CF_TEAM_DOMAIN and CF_AUD (Cloudflare Access) on the container' });
    return send(res, 401, { error: 'sign in again', reauth: true });
  }
  const cfg = loadCfg();

  if (p === '/api/info' && req.method === 'GET') {
    const v = vbSettings(cfg);
    return send(res, 200, {
      version: VERSION, build: BUILD, user: auth.user, mode: auth.mode,
      logout: auth.mode === 'cloudflare' ? '/cdn-cgi/access/logout' : null,
      board: { ready: v.ready, size: v.size, api: v.mode, console: HC.status().source, why: v.ready ? '' : notReady() },
    });
  }

  if (p.startsWith('/api/vestaboard')) return vestaboardApi(req, res, p, cfg, auth, false);
  return send(res, 404, { error: 'not found' });
}

// ---------------- files ----------------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      if (!path.extname(rel)) return serveStatic(req, res, '/');   // the app handles its own screens
      res.writeHead(404); return res.end('not found');
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url.pathname);
    else { res.writeHead(405); res.end(); }
  } catch (e) {
    console.log('[error] ' + (e && e.stack || e));
    if (!res.headersSent) send(res, e.message === 'bad json' || e.message === 'too large' ? 400 : 500, { error: e.message === 'bad json' ? 'bad request' : e.message === 'too large' ? 'too large' : 'something went wrong' });
  }
});

const VBX = require('./lib/vestaboard-extras.js')({
  dataDir: DATA_DIR, loadCfg, saveCfg, vbSettings, vbRead, vbWriteRaw: vbWrite, vbCompose, send, readBody,
});

server.listen(PORT, () => {
  const v = vbSettings(loadCfg());
  console.log('vb0ard ' + VERSION + ' (build ' + BUILD + ') · data ' + DATA_DIR + (LAUNCHER ? ' · LAUNCHER (connect screen only)' : ''));
  if (!LAUNCHER) {
    console.log('  :' + PORT + (CF_ON ? ' · Cloudflare Access required (team ' + CF_TEAM_HOST + ')' : OPEN ? ' · OPEN (VB0ARD_OPEN, no sign-in): home testing only' : ' · NOT READY: set CF_TEAM_DOMAIN and CF_AUD'));
    console.log('  hydrocloud console · ' + HC.describe());
    console.log('  board · ' + (v.ready ? v.mode + ' api · ' + v.size + ' (cached from ' + HC.status().from + ')' : 'waiting for the console'));
    console.log('  library · ' + (process.env.VB0ARD_LIBRARY_DIR || 'none'));
    console.log('  console token · ' + (CONSOLE_TOKEN ? (CONSOLE_TOKEN.length >= 16 ? 'set' : 'too short (16+ characters)') : 'not set (HYDROCLOUD_TOKEN)'));
    HC.start();
  }
});
const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
