'use strict';
// The board's API settings come from the hydrocloud console. vb0ard asks the primary console, falls back to the
// backup console, and keeps the last good answer in /data so a restart still works while both are down.
//
//   GET <console>/api/apps/<app>/settings      Authorization: Bearer <HYDROCLOUD_TOKEN>
//   -> { "board": { "mode": "local"|"cloud", "host": "192.168.1.50", "key": "…", "cloudKey": "…", "size": "note"|"flagship" } }
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const SIZES = ['note', 'flagship'];

function normUrl(s) {
  s = String(s || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;           // a bare IP or host:port
  try {
    const u = new URL(s);
    if (!u.hostname) return '';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch (e) { return ''; }
}

function cleanBoard(b) {
  b = b && typeof b === 'object' ? (b.board && typeof b.board === 'object' ? b.board : b) : {};
  const mode = String(b.mode || '').toLowerCase() === 'cloud' ? 'cloud' : 'local';
  return {
    mode,
    host: String(b.host || '').trim(),
    key: String(b.key || b.localKey || '').trim(),
    cloudKey: String(b.cloudKey || '').trim(),
    size: SIZES.includes(b.size) ? b.size : 'note',
  };
}

module.exports = function hydrocloud({ dataDir, log }) {
  const say = log || (m => console.log('[hydrocloud] ' + m));
  const RAW_PRIMARY = String(process.env.HYDROCLOUD_CONSOLE || '').trim();
  const RAW_BACKUP = String(process.env.HYDROCLOUD_CONSOLE_BACKUP || '').trim();
  const primary = normUrl(RAW_PRIMARY), backup = normUrl(RAW_BACKUP);
  const TOKEN = String(process.env.HYDROCLOUD_TOKEN || process.env.CONSOLE_TOKEN || '').trim();
  const APP = (String(process.env.HYDROCLOUD_APP || 'vb0ard').trim().replace(/[^a-zA-Z0-9._-]/g, '') || 'vb0ard');
  const EVERY = Math.max(15, Number(process.env.HYDROCLOUD_POLL) || 60) * 1000;
  const TIMEOUT = 5000;
  const INSECURE = /^(1|true|yes)$/i.test(process.env.HYDROCLOUD_INSECURE || '');   // self-signed console certificate
  const CACHE = path.join(dataDir, 'console-cache.json');

  const consoles = [['primary', primary], ['backup', backup]].filter(c => c[1]);
  let problem = '';
  if (!RAW_PRIMARY) problem = 'set HYDROCLOUD_CONSOLE (the primary hydrocloud console address) on the container';
  else if (!primary) problem = 'HYDROCLOUD_CONSOLE isn\'t a valid address: ' + RAW_PRIMARY;
  else if (RAW_BACKUP && !backup) problem = 'HYDROCLOUD_CONSOLE_BACKUP isn\'t a valid address: ' + RAW_BACKUP;
  else if (backup && backup === primary) problem = 'the backup console is the same as the primary';

  const state = {
    board: null,          // the settings in use
    source: '',           // primary | backup | cache
    from: '',             // console address the settings came from
    at: 0,                // when they were fetched (ms)
    checked: 0,           // when we last asked
    errors: {},           // { primary: '…', backup: '…' }
  };

  // last good answer, so the board works after a restart while the consoles are down
  try {
    const c = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (c && c.board) Object.assign(state, { board: cleanBoard(c.board), source: 'cache', from: c.from || '', at: c.at || 0 });
  } catch (e) { /* none yet */ }

  function get(base) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(base + '/api/apps/' + encodeURIComponent(APP) + '/settings'); } catch (e) { return reject(new Error('bad address')); }
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request(u, {
        method: 'GET', timeout: TIMEOUT,
        headers: Object.assign({ Accept: 'application/json', 'User-Agent': 'vb0ard' }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}),
        rejectUnauthorized: !INSECURE,
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', d => { text += d; if (text.length > 65536) req.destroy(new Error('answer too large')); });
        res.on('end', () => {
          if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error('the console refused the token (' + res.statusCode + ')'));
          if (res.statusCode === 404) return reject(new Error('the console has no settings for "' + APP + '" (404)'));
          if (res.statusCode !== 200) return reject(new Error('the console returned http ' + res.statusCode));
          let j;
          try { j = JSON.parse(text); } catch (e) { return reject(new Error('the console didn\'t answer with json')); }
          if (!j || typeof j !== 'object' || (!j.board && !j.mode)) return reject(new Error('the console\'s answer has no board settings'));
          resolve(j);
        });
      });
      req.on('timeout', () => req.destroy(new Error('no answer in ' + TIMEOUT / 1000 + 's')));
      req.on('error', e => reject(new Error(e.code === 'ECONNREFUSED' ? 'connection refused' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'can\'t reach it' : e.code === 'ENOTFOUND' ? 'unknown host' : e.message)));
      req.end();
    });
  }

  let running = null;
  function refresh() {
    if (problem || !consoles.length) return Promise.resolve(status());
    if (running) return running;
    running = (async () => {
      state.checked = Date.now();
      for (const [name, base] of consoles) {
        try {
          const j = await get(base);
          const board = cleanBoard(j);
          const changed = JSON.stringify(board) !== JSON.stringify(state.board);
          const switched = state.source !== name;
          Object.assign(state, { board, source: name, from: base, at: Date.now() });
          delete state.errors[name];
          if (switched) say('board settings from the ' + name + ' console (' + base + ')');
          else if (changed) say('board settings changed on the ' + name + ' console');
          if (changed || switched) {
            try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify({ board, from: base, at: state.at }, null, 2), { mode: 0o600 }); }
            catch (e) { say('couldn\'t save the settings cache: ' + e.message); }
          }
          return status();
        } catch (e) {
          if (state.errors[name] !== e.message) say(name + ' console (' + base + '): ' + e.message);
          state.errors[name] = e.message;
        }
      }
      // both down: keep what we had, and say where it came from
      if (state.board && state.source !== 'cache') { state.source = 'cache'; say('no console answered · using the last settings (' + new Date(state.at).toISOString() + ')'); }
      return status();
    })().finally(() => { running = null; });
    return running;
  }

  function status() {
    return {
      ok: !problem && !!state.board,
      problem,
      app: APP,
      primary, backup: backup || null, token: !!TOKEN,
      source: state.source || null, from: state.from || null,
      fetchedAt: state.at ? new Date(state.at).toISOString() : null,
      checkedAt: state.checked ? new Date(state.checked).toISOString() : null,
      errors: Object.assign({}, state.errors),
    };
  }

  function start() {
    if (problem) { say(problem); return; }
    refresh();
    setInterval(refresh, EVERY).unref();
  }

  return {
    start, refresh, status,
    board: () => state.board,              // null until a console (or the cache) has answered
    problem: () => problem,
    describe: () => problem ? problem : 'primary ' + primary + (backup ? ' · backup ' + backup : ' · no backup') + (TOKEN ? '' : ' · no token'),
  };
};
