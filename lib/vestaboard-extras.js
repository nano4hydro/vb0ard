'use strict';
// Vestaboard engine for the vb0ard server (shared with h0me):
//   - the 20 second break between messages (every send goes through here, whoever sends it)
//   - the holiday message library on an NFS share (one .txt per holiday, one message per line)
//   - the scheduler (schedules from everyone, kept in /data/schedules.json, run even with no app open)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const VB = require('../public/vestaboard.js');

const COOLDOWN_MS = 20000;
const REPEATS = ['once', 'daily', 'weekdays', 'weekly', 'yearly'];
const REPEAT_LIMIT_MIN = { once: Infinity, daily: 1440, weekdays: 1440, weekly: 10080, yearly: 525600 };
const MIN_MS = Number(process.env.H0ME_TEST_MINUTE_MS) || 60000;   // tests only: shorten a minute
const LATE_WINDOW_MS = 10 * MIN_MS;         // a schedule with no end still goes up if the server was down < 10 min

module.exports = function extras(d) {
  // d = { dataDir, loadCfg, saveCfg, vbSettings, vbRead, vbWriteRaw, vbCompose, send, readBody, log }
  const log = d.log || ((...a) => console.log('[vestaboard]', ...a));

  // ---------------- one message at a time, 20s apart ----------------
  let lastSend = 0;
  let lastRows = null;                     // what vb0ard last put on the board
  const waitMs = () => Math.max(0, lastSend + COOLDOWN_MS - Date.now());

  function busyError(w) {
    const e = new Error('the vestaboard needs a 20s break between messages · try again in ' + Math.ceil(w / 1000) + 's');
    e.code = 429;
    e.waitMs = w;
    return e;
  }

  /** Every write to the board. kind: manual (a person or a button), schedule, revert, clock. */
  async function write(v, rows, kind) {
    const w = waitMs();
    if (w > 0) throw busyError(w);
    const before = lastSend;
    lastSend = Date.now();                 // claim the slot first, so two sends at once can't both go
    try {
      await d.vbWriteRaw(v, rows);
    } catch (e) {
      lastSend = before;                   // the board didn't change, so no wait
      // already showing exactly this: fine for schedules and the clock; a person gets asked about clear & resend
      if (e.sameMessage && kind !== 'manual') { lastRows = rows; return rows; }
      throw e;
    }
    lastRows = rows;
    if (kind === 'manual' && (S.active || S.clock)) {
      // someone sent something: a running schedule won't put the old message back over it
      S.active = null;
      S.clock = false;
      persist();
    }
    return rows;
  }

  const RESET_GAP_MS = 15000;
  let resetting = 0;                       // when a clear & resend will send the message again

  /**
   * Clear & resend: the board said 409 (already showing this), but a flap stuck on the wrong character.
   * Blank the board now, and send the message again 15s later in the background (so phones don't hold a
   * request open). Busy for everyone until then; the 20s break starts after the resend.
   */
  async function resetAndSend(v, body, by) {
    const c = d.vbCompose(v, body);
    if (c.error) { const e = new Error(c.error); e.code = 400; throw e; }
    const w = waitMs();
    if (w > 0) throw busyError(w);
    const blank = c.rows.map(r => r.map(() => 0));
    const sendsAt = Date.now() + RESET_GAP_MS;
    lastSend = sendsAt;                    // busy until the message is back up
    resetting = sendsAt;
    try { await d.vbWriteRaw(v, blank); } catch (e) {
      if (!e.sameMessage) { lastSend = 0; resetting = 0; throw e; }   // already blank is fine
    }
    lastRows = blank;
    if (S.active || S.clock) { S.active = null; S.clock = false; persist(); }
    log('cleared the board' + (by ? ' for ' + by : '') + ' · sending the message again in 15s');
    setTimeout(async () => {
      try {
        await d.vbWriteRaw(d.vbSettings(d.loadCfg()), c.rows);
        lastRows = c.rows;
        log('resent the message');
      } catch (e) {
        if (!e.sameMessage) log('! resend failed: ' + e.message);
      } finally {
        lastSend = Date.now();
        resetting = 0;
      }
    }, RESET_GAP_MS);
    return { rows: c.rows, sendsAt };
  }

  /** A person's (or a panel button's) message. */
  async function sendMessage(v, body) {
    const c = d.vbCompose(v, body);
    if (c.error) { const e = new Error(c.error); e.code = 400; throw e; }
    return write(v, c.rows, 'manual');
  }

  // ---------------- holiday library ----------------
  const FIXED_DIR = process.env.VB0ARD_LIBRARY_DIR || process.env.H0ME_LIBRARY_DIR || '';      // a folder mapped into the container instead of NFS
  const MOUNT_DIR = FIXED_DIR || '/mnt/h0me-library';
  const lib = { mounted: false, error: '', since: 0 };

  const validServer = s => /^[A-Za-z0-9.\-:[\]]{1,253}$/.test(s);
  const validExport = s => /^\/[A-Za-z0-9._\-/ ]{0,250}$/.test(s) && s.split('/').indexOf('..') < 0;

  function run(cmd, args, timeout) {
    return new Promise(resolve => {
      execFile(cmd, args, { timeout: timeout || 15000 }, (err, stdout, stderr) => {
        resolve({ ok: !err, code: err && err.code, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') });
      });
    });
  }

  function isMounted() {
    if (FIXED_DIR) return fs.existsSync(FIXED_DIR);
    try {
      return fs.readFileSync('/proc/mounts', 'utf8').split('\n').some(l => l.split(' ')[1] === MOUNT_DIR);
    } catch (e) { return false; }
  }

  function mountMessage(r) {
    const t = (r.err + ' ' + r.out).toLowerCase();
    if (r.code === 'ENOENT') return 'this h0me image has no NFS tools · update the container to 1.5.0 or newer';
    if (/permission denied|not permitted|must be superuser|only root|are you root/.test(t)) {
      return "the container isn't allowed to mount shares · on Unraid, add --cap-add SYS_ADMIN to Extra Parameters and apply";
    }
    if (/access denied|not exported|no such file/.test(t)) return 'the NFS server refused that export · check the path and that NFS is on for that share';
    if (/timed out|timeout|no route|unreachable|connection refused/.test(t)) return "can't reach the NFS server";
    if (/unknown filesystem type|bad option|helper program/.test(t)) return 'this h0me image has no NFS tools · update the container to 1.5.0 or newer';
    // otherwise the first real line, without mount's own prefix and its dmesg hint
    const line = (r.err || 'mount failed').split('\n').map(x => x.trim()).filter(x => x && !/dmesg/.test(x))[0] || 'mount failed';
    return line.replace(/^mount(\.nfs)?:\s*/, '').replace(new RegExp('^' + MOUNT_DIR.replace(/[/.]/g, '\\$&') + ':\\s*'), '').slice(0, 160);
  }

  async function mount(server, exp) {
    if (FIXED_DIR) {
      lib.mounted = isMounted();
      lib.error = lib.mounted ? '' : 'the folder ' + FIXED_DIR + " isn't there";
      return lib;
    }
    if (!validServer(server)) { lib.mounted = false; lib.error = 'enter the NFS server address, like 192.168.1.10'; return lib; }
    if (!validExport(exp)) { lib.mounted = false; lib.error = 'enter the export path, like /mnt/user/vestaboard'; return lib; }
    try { fs.mkdirSync(MOUNT_DIR, { recursive: true }); } catch (e) { /* mount will say */ }
    if (isMounted()) await run('umount', ['-l', MOUNT_DIR], 10000);
    const r = await run('mount', ['-t', 'nfs', '-o', 'ro,soft,nolock,timeo=50,retrans=2', server + ':' + exp, MOUNT_DIR], 20000);
    lib.mounted = r.ok && isMounted();
    lib.error = lib.mounted ? '' : mountMessage(r);
    lib.since = lib.mounted ? Date.now() : 0;
    log(lib.mounted ? 'library mounted ' + server + ':' + exp : 'library mount failed: ' + lib.error);
    return lib;
  }

  async function unmount() {
    if (!FIXED_DIR && isMounted()) await run('umount', ['-l', MOUNT_DIR], 10000);
    lib.mounted = FIXED_DIR ? isMounted() : false;
    lib.error = '';
    return lib;
  }

  function libSettings(cfg) {
    const l = (cfg.vestaboard || {}).library || {};
    return { server: String(l.server || ''), export: String(l.export || ''), enabled: l.enabled !== false && !!(l.server && l.export) };
  }

  // Holidays = the .txt files on the share. Lines starting with # are notes, blank lines are skipped.
  function readHoliday(file, size) {
    let text = '';
    try {
      const st = fs.statSync(file);
      if (st.size > 512 * 1024) return null;
      text = fs.readFileSync(file, 'utf8');
    } catch (e) { return null; }
    const lines = [];
    text.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, i) => {
      const t = raw.trim();
      if (!t || t[0] === '#') return;
      const l = VB.layout(t.replace(/\\n/g, '\n'), size);
      lines.push({ text: t.replace(/\\n/g, '\n'), line: i + 1, fits: !l.overflow && !l.empty });
    });
    return lines;
  }

  function holidayFiles() {
    lib.mounted = isMounted();
    if (!lib.mounted) return [];
    let names = [];
    try { names = fs.readdirSync(MOUNT_DIR).filter(n => /\.txt$/i.test(n) && n[0] !== '.'); } catch (e) { lib.error = 'can\'t read the share: ' + e.code; return []; }
    return names.sort((a, b) => a.localeCompare(b)).map(n => ({ name: n.replace(/\.txt$/i, ''), file: path.join(MOUNT_DIR, n) }));
  }

  function holidays(size) {
    return holidayFiles().map(h => {
      const lines = readHoliday(h.file, size) || [];
      return { name: h.name, file: path.basename(h.file), total: lines.length, fits: lines.filter(l => l.fits).length };
    });
  }

  /** A random message from a holiday that fits the board (not the same line as `exclude`, if there's a choice). */
  function pickHoliday(name, size, exclude) {
    const h = holidayFiles().find(x => x.name.toLowerCase() === String(name || '').toLowerCase());
    if (!h) return { error: lib.mounted ? 'no ' + name + '.txt on the share' : 'the message library isn\'t mounted' };
    const lines = readHoliday(h.file, size) || [];
    let ok = lines.filter(l => l.fits);
    if (!ok.length) return { error: 'nothing in ' + h.name + '.txt fits the board' };
    if (ok.length > 1 && exclude) ok = ok.filter(l => l.line !== Number(exclude));
    const p = ok[crypto.randomInt(ok.length)];
    // line: the file's line number (to skip it next time); index: which message it is, counting messages only
    return { holiday: h.name, text: p.text, line: p.line, index: lines.indexOf(p) + 1, total: lines.length, skipped: lines.length - lines.filter(l => l.fits).length };
  }

  // ---------------- scheduler ----------------
  const FILE = path.join(d.dataDir, 'schedules.json');
  let S = load();

  function load() {
    for (const f of [FILE, FILE + '.bak']) {
      try {
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (j && Array.isArray(j.list)) return { list: j.list, active: j.active || null, clock: !!j.clock, clockKey: j.clockKey || '' };
      } catch (e) { /* next */ }
    }
    return { list: [], active: null, clock: false, clockKey: '' };
  }

  function persist() {
    try {
      fs.mkdirSync(d.dataDir, { recursive: true });
      if (fs.existsSync(FILE)) fs.copyFileSync(FILE, FILE + '.bak');
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(S, null, 2));
      fs.renameSync(tmp, FILE);
    } catch (e) { log('could not save schedules: ' + e.message); }
  }

  const pad = n => String(n).padStart(2, '0');
  const localDate = t => { const x = new Date(t); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()); };
  const localTime = t => { const x = new Date(t); return pad(x.getHours()) + ':' + pad(x.getMinutes()); };

  function parseLocal(date, time) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
    const tm = /^(\d{1,2}):(\d{2})$/.exec(String(time || ''));
    if (!dm || !tm) return null;
    const x = new Date(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2], 0, 0);   // the server's time zone (TZ)
    if (isNaN(x) || x.getDate() !== +dm[3] || +tm[1] > 23) return null;
    return x.getTime();
  }

  const isWeekday = t => { const g = new Date(t).getDay(); return g >= 1 && g <= 5; };

  function nextAfter(item, t) {
    const x = new Date(t);
    switch (item.repeat) {
      case 'daily': x.setDate(x.getDate() + 1); break;
      case 'weekdays': do { x.setDate(x.getDate() + 1); } while (!isWeekday(x.getTime())); break;
      case 'weekly': x.setDate(x.getDate() + 7); break;
      case 'yearly': x.setFullYear(x.getFullYear() + 1); break;
      default: return null;
    }
    return x.getTime();
  }

  function fmtLen(m) {
    const dd = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    return [dd ? dd + 'd' : '', h ? h + 'h' : '', mm ? mm + 'm' : ''].filter(Boolean).join(' ');
  }

  function who(auth) {
    if (!auth) return 'home network';
    if (auth.mode === 'cloudflare') return auth.service ? 'widget token' : (auth.user || 'signed in');
    if (auth.mode === 'admin') return 'admin';
    return 'home network';
  }

  const plain = t => String(t || '').replace(/\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();

  /** Checks a schedule from an app; returns { item } or { error, field }. */
  function validate(b, v, existing) {
    const src = b.source && typeof b.source === 'object' ? b.source : {};
    const kind = ['saved', 'text', 'holiday'].indexOf(src.kind) >= 0 ? src.kind : '';
    if (!kind) return { error: 'pick a message', field: 'message' };
    let label, source;
    if (kind === 'saved') {
      const m = v.saved.find(x => x.id === src.saved);
      if (!m) return { error: 'pick a saved message', field: 'message' };
      label = m.name; source = { kind, saved: m.id };
    } else if (kind === 'text') {
      const text = String(src.text || '').slice(0, 400);
      const l = VB.layout(text, v.size, src.align);
      if (l.empty) return { error: 'type a message', field: 'message' };
      if (l.overflow) return { error: 'message is too long · ' + VB.SIZES[v.size].rows + ' lines of ' + VB.SIZES[v.size].cols + ' max', field: 'message' };
      label = plain(text).slice(0, 40) || 'message'; source = { kind, text, align: src.align === 'left' ? 'left' : 'center' };
    } else {
      const name = String(src.holiday || '').trim().slice(0, 80);
      if (!name) return { error: 'pick a category', field: 'message' };
      label = name + ' (random)'; source = { kind, holiday: name };
    }
    const repeat = REPEATS.indexOf(b.repeat) >= 0 ? b.repeat : 'once';
    let start = parseLocal(b.startDate, b.startTime);
    if (!start) return { error: 'pick a start date and time', field: 'start' };
    if (repeat === 'once' && start < Date.now() - 60000 && !(existing && existing.next === start)) {
      return { error: 'the start is in the past', field: 'start' };
    }
    let durationMin = null;
    if (b.until) {
      const end = parseLocal(b.endDate, b.endTime);
      if (!end) return { error: 'pick an end date and time', field: 'end' };
      durationMin = Math.round((end - start) / 60000);
      if (durationMin <= 0) return { error: 'the end has to be after the start', field: 'end' };
      if (durationMin >= REPEAT_LIMIT_MIN[repeat]) {
        return { error: 'a ' + repeat + ' schedule repeats before it would end · keep it under ' + fmtLen(REPEAT_LIMIT_MIN[repeat]), field: 'end' };
      }
    }
    if (repeat === 'weekdays') while (!isWeekday(start)) { const x = new Date(start); x.setDate(x.getDate() + 1); start = x.getTime(); }
    // a repeating schedule whose first start has passed begins at its next turn
    if (repeat !== 'once') while (start < Date.now() - 60000) start = nextAfter({ repeat }, start);
    return {
      item: {
        source, label, repeat, next: start, durationMin,
        after: durationMin ? (b.after === 'clock' ? 'clock' : 'prev') : null,
      },
    };
  }

  function view(item, me, v) {
    let label = item.label;
    if (item.source.kind === 'saved') { const m = v.saved.find(x => x.id === item.source.saved); label = m ? m.name : item.label + ' (deleted)'; }
    const end = item.durationMin ? item.next + item.durationMin * 60000 : null;
    return {
      id: item.id, label, by: item.by, mine: item.by === me, repeat: item.repeat, source: item.source,
      next: item.next, end, durationMin: item.durationMin, after: item.after,
      startDate: localDate(item.next), startTime: localTime(item.next),
      endDate: end ? localDate(end) : '', endTime: end ? localTime(end) : '',
      createdAt: item.createdAt, updatedBy: item.updatedBy || null,
    };
  }

  function status() {
    return {
      waitMs: waitMs(),
      active: S.active ? { id: S.active.id, label: S.active.label, by: S.active.by, endsAt: S.active.endsAt, after: S.active.after } : null,
      clock: !!S.clock,
      resetting: resetting > Date.now(),
    };
  }

  // the date-and-time message, e.g. FRI NOV 27 / 7:30 PM
  function clockRows(size) {
    const x = new Date();
    const day = x.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');
    const time = x.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return VB.layout(day + '\n' + time, size).rows;
  }
  const minuteKey = () => { const x = new Date(); return localDate(x) + ' ' + localTime(x); };

  function composeItem(item, v) {
    if (item.source.kind === 'holiday') {
      const p = pickHoliday(item.source.holiday, v.size, item.lastLine);
      if (p.error) return { error: p.error };
      item.lastLine = p.line;
      return { rows: VB.layout(p.text, v.size).rows };
    }
    return d.vbCompose(v, item.source.kind === 'saved' ? { saved: item.source.saved } : { text: item.source.text, align: item.source.align });
  }

  function finish(item) {
    const n = nextAfter(item, item.next);
    if (n == null) S.list = S.list.filter(x => x.id !== item.id);
    else { item.next = n; while (item.next < Date.now() - 60000) item.next = nextAfter(item, item.next); }
  }

  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const v = d.vbSettings(d.loadCfg());
      if (!v.ready) return;
      const now = Date.now();

      // 1. a timed message has ended: put the old one back, or show the date and time
      if (S.active && now >= S.active.endsAt) {
        if (waitMs() > 0) return;
        const a = S.active;
        try {
          if (a.after === 'clock') {
            await write(v, clockRows(v.size), 'clock');
            S.clock = true; S.clockKey = minuteKey();
          } else if (a.prevRows) {
            await write(v, a.prevRows, 'revert');
          }
          log('schedule ended: ' + a.label + (a.after === 'clock' ? ' · showing date and time' : ' · previous message back'));
        } catch (e) { log('could not end ' + a.label + ': ' + e.message); if (e.code === 429) return; }
        S.active = null;
        persist();
        return;
      }

      // 2. keep the date and time current, once a minute
      if (S.clock && !S.active && minuteKey() !== S.clockKey) {
        if (waitMs() > 0) return;
        try { await write(v, clockRows(v.size), 'clock'); S.clockKey = minuteKey(); persist(); } catch (e) { /* next minute */ }
        return;
      }

      // 3. the next schedule that's due (it waits out the 20s break; it's never skipped for that)
      const due = S.list.filter(x => x.next <= now).sort((a, b) => a.next - b.next)[0];
      if (!due) return;
      const window = due.durationMin ? due.durationMin * MIN_MS : LATE_WINDOW_MS;
      if (now - due.next > window) {
        log('missed (server was off): ' + due.label);
        finish(due); persist();
        return;
      }
      if (waitMs() > 0) return;
      const c = composeItem(due, v);
      if (c.error) { log('skipped ' + due.label + ': ' + c.error); finish(due); persist(); return; }
      let prev = S.active ? S.active.prevRows : lastRows;
      if (!S.active) { try { prev = await d.vbRead(v); } catch (e) { /* keep what vb0ard last sent */ } }
      try {
        await write(v, c.rows, 'schedule');
      } catch (e) {
        if (e.code !== 429) { log('could not send ' + due.label + ': ' + e.message); }
        return;                                               // try again on the next tick
      }
      S.clock = false;
      S.active = due.durationMin
        ? { id: due.id, label: due.label, by: due.by, endsAt: due.next + due.durationMin * MIN_MS, after: due.after, prevRows: prev }
        : null;
      log('scheduled message up: ' + due.label);
      finish(due);
      persist();
    } catch (e) {
      log('scheduler: ' + e.message);
    } finally {
      ticking = false;
    }
  }

  setInterval(tick, 2000).unref();

  // remount the library when the server starts
  (async () => {
    const l = libSettings(d.loadCfg());
    if (FIXED_DIR) { lib.mounted = isMounted(); return; }
    if (l.enabled) await mount(l.server, l.export);
  })();

  // ---------------- HTTP ----------------
  // admin: everything. users: just whether there's a library and what's in it (no server, path or mount errors).
  function libInfo(cfg, admin) {
    const v = d.vbSettings(cfg), l = libSettings(cfg);
    if (!admin) {
      return { fixedDir: null, server: '', export: '', enabled: l.enabled || !!FIXED_DIR, mounted: isMounted(),
        error: lib.error ? 'the message library folder isn\'t there · set it up in the hydrocloud console' : '', holidays: holidays(v.size) };
    }
    return {
      fixedDir: FIXED_DIR || null, server: l.server, export: l.export, enabled: l.enabled,
      mounted: isMounted(), error: lib.error, holidays: holidays(v.size),
    };
  }

  /** Returns true when it answered the request. */
  async function handle(req, res, p, cfg, auth, admin) {
    const v = d.vbSettings(cfg);
    const me = who(auth);
    const fail = (e, code) => d.send(res, e.code || code || 502, Object.assign({ error: e.message }, e.waitMs ? { waitMs: e.waitMs } : {}));

    if (p === '/api/vestaboard/status' && req.method === 'GET') { d.send(res, 200, status()); return true; }

    if (p === '/api/vestaboard/library' && req.method === 'GET') { d.send(res, 200, libInfo(cfg, admin)); return true; }
    // mounting and unmounting the share is for the admin page only
    if (!admin && p.startsWith('/api/vestaboard/library/')) { d.send(res, 403, { error: 'the message library is set up in the hydrocloud console' }); return true; }
    if (p === '/api/vestaboard/library/mount' && req.method === 'POST') {
      const b = await d.readBody(req);
      const server = String(b.server || '').trim(), exp = String(b.export || '').trim().replace(/\/+$/, '') || '/';
      if (!FIXED_DIR) {
        const next = Object.assign({}, cfg, { vestaboard: Object.assign({}, cfg.vestaboard || {}, { library: { server, export: exp, enabled: true } }) });
        d.saveCfg(next);
        await mount(server, exp);
        d.send(res, 200, libInfo(next, true));
      } else {
        await mount();
        d.send(res, 200, libInfo(cfg, true));
      }
      return true;
    }
    if (p === '/api/vestaboard/library/unmount' && req.method === 'POST') {
      await unmount();
      const l = libSettings(cfg);
      const next = Object.assign({}, cfg, { vestaboard: Object.assign({}, cfg.vestaboard || {}, { library: { server: l.server, export: l.export, enabled: false } }) });
      d.saveCfg(next);
      d.send(res, 200, libInfo(next, true));
      return true;
    }
    if (p === '/api/vestaboard/holiday' && req.method === 'GET') {
      const u = new URL(req.url, 'http://x');
      const r = pickHoliday(u.searchParams.get('name'), v.size, u.searchParams.get('exclude'));
      d.send(res, r.error ? 404 : 200, r);
      return true;
    }

    if (p === '/api/vestaboard/schedules' && req.method === 'GET') {
      d.send(res, 200, {
        list: S.list.slice().sort((a, b) => a.next - b.next).map(x => view(x, me, v)),
        me, now: Date.now(), tz: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
        status: status(),
      });
      return true;
    }
    if (p === '/api/vestaboard/schedules' && req.method === 'POST') {
      const b = await d.readBody(req);
      if (S.list.length >= 200) { d.send(res, 400, { error: 'that\'s a lot of schedules · delete some first' }); return true; }
      const r = validate(b, v);
      if (r.error) { d.send(res, 400, r); return true; }
      const item = Object.assign({ id: crypto.randomBytes(6).toString('hex'), by: me, createdAt: Date.now() }, r.item);
      S.list.push(item);
      persist();
      log(me + ' scheduled ' + item.label + ' for ' + new Date(item.next).toString());
      d.send(res, 200, view(item, me, v));
      return true;
    }
    if (p === '/api/vestaboard/schedules/end' && req.method === 'POST') {
      if (S.active) { S.active.endsAt = Date.now(); persist(); log(me + ' ended ' + S.active.label + ' early'); }
      setTimeout(tick, 50);
      d.send(res, 200, status());
      return true;
    }
    const m = /^\/api\/vestaboard\/schedules\/([a-f0-9]{12})$/.exec(p);
    if (m) {
      const item = S.list.find(x => x.id === m[1]);
      if (!item) { d.send(res, 404, { error: 'that schedule is gone' }); return true; }
      if (req.method === 'DELETE') {
        S.list = S.list.filter(x => x.id !== item.id);
        persist();
        log(me + ' deleted ' + item.label + ' (made by ' + item.by + ')');
        d.send(res, 200, { ok: true });
        return true;
      }
      if (req.method === 'PUT') {
        const r = validate(await d.readBody(req), v, item);
        if (r.error) { d.send(res, 400, r); return true; }
        Object.assign(item, r.item, { updatedBy: me, updatedAt: Date.now() });
        delete item.lastLine;
        persist();
        log(me + ' changed ' + item.label + ' (made by ' + item.by + ')');
        d.send(res, 200, view(item, me, v));
        return true;
      }
    }
    return false;
  }

  return { write, sendMessage, resetAndSend, waitMs, status, handle, pickHoliday, libInfo, COOLDOWN_MS };
};
