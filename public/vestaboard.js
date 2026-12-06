// Text -> Vestaboard character codes. Used by the server (require) and the web page (window.VB).
// The iPhone app has the same rules in Shared/Vestaboard.swift; keep the two in step.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VB = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIZES = { note: { rows: 3, cols: 15 }, flagship: { rows: 6, cols: 22 } };

  // {red} {orange} {yellow} {green} {blue} {violet} {white} {black} {heart}, or a raw code like {63}
  const NAMES = {
    red: 63, orange: 64, yellow: 65, green: 66, blue: 67, violet: 68, purple: 68,
    white: 69, black: 70, heart: 62, degree: 62, blank: 0,
  };
  const PUNCT = {
    '!': 37, '@': 38, '#': 39, '$': 40, '(': 41, ')': 42, '-': 44, '+': 46, '&': 47, '=': 48,
    ';': 49, ':': 50, "'": 52, '"': 53, '%': 54, ',': 55, '.': 56, '/': 59, '?': 60,
  };
  // Code 62 is a degree sign on the Flagship and a heart on the Note.
  const SPECIAL = { flagship: { '°': 62 }, note: { '❤': 62, '♥': 62 } };
  // Phone keyboards type curly quotes and long dashes; the board only has straight ones.
  const SWAP = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...' };
  const VALID = new Set([0].concat(Array.from({ length: 42 }, (_, i) => i + 1),
    [44, 46, 47, 48, 49, 50, 52, 53, 54, 55, 56, 59, 60, 62, 63, 64, 65, 66, 67, 68, 69, 70]));

  const COLORS = { 63: '#E2412F', 64: '#F28A1E', 65: '#F5C518', 66: '#2FAE55', 67: '#2B6FDB', 68: '#8A4FD0', 69: '#F2F2F2', 70: '#0B0B0B' };

  function codeOf(ch, size) {
    const c = ch.toUpperCase();
    if (c >= 'A' && c <= 'Z') return c.charCodeAt(0) - 64;
    if (c >= '1' && c <= '9') return c.charCodeAt(0) - 48 + 26;
    if (c === '0') return 36;
    if (c === ' ' || c === '\t') return 0;
    if (PUNCT[ch] !== undefined) return PUNCT[ch];
    const sp = SPECIAL[size] || SPECIAL.note;
    return sp[ch] !== undefined ? sp[ch] : -1;
  }

  // One line of text -> cells. Characters the board can't show are left out and reported.
  function cells(line, size, bad) {
    const out = [];
    let s = '';
    for (const ch of line) s += SWAP[ch] !== undefined ? SWAP[ch] : ch;
    for (let i = 0; i < s.length;) {
      if (s[i] === '{') {
        const end = s.indexOf('}', i);
        if (end > i) {
          const tag = s.slice(i + 1, end).trim().toLowerCase();
          const code = /^\d{1,2}$/.test(tag) ? Number(tag) : NAMES[tag];
          if (code !== undefined && VALID.has(code)) { out.push({ c: code, sp: false }); i = end + 1; continue; }
        }
      }
      const ch = String.fromCodePoint(s.codePointAt(i));
      i += ch.length;
      if (/[\u200d\ufe0f]/.test(ch)) continue;           // emoji joiners and variation selectors
      const code = codeOf(ch, size);
      if (code < 0) bad.add(ch);
      else out.push({ c: code, sp: ch === ' ' || ch === '\t' });
    }
    return out;
  }

  function wrap(cs, cols) {
    const words = [];
    let w = [];
    for (const x of cs) {
      if (x.sp) { if (w.length) words.push(w); w = []; } else w.push(x.c);
    }
    if (w.length) words.push(w);
    const lines = [];
    let cur = null;
    for (let word of words) {
      if (word.length > cols) {                       // too long for a row: break it up
        if (cur) { lines.push(cur); cur = null; }
        while (word.length > cols) { lines.push(word.slice(0, cols)); word = word.slice(cols); }
        if (word.length) cur = word;
        continue;
      }
      if (!cur) cur = word.slice();
      else if (cur.length + 1 + word.length <= cols) cur = cur.concat([0], word);
      else { lines.push(cur); cur = word.slice(); }
    }
    lines.push(cur || []);
    return lines;
  }

  /**
   * layout("Dinner is ready {red}", 'note') ->
   *   { rows: [[..15],[..15],[..15]], overflow: false, unsupported: [], empty: false }
   * Lines are word-wrapped, then centered (or left-aligned) and centered top to bottom.
   */
  function layout(text, size, align) {
    if (!SIZES[size]) size = 'note';
    const dims = SIZES[size];
    const bad = new Set();
    let lines = [];
    String(text || '').replace(/\r/g, '').split('\n').forEach(p => { lines = lines.concat(wrap(cells(p, size, bad), dims.cols)); });
    while (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();
    while (lines.length > 1 && !lines[0].length) lines.shift();
    const overflow = lines.length > dims.rows;
    if (overflow) lines = lines.slice(0, dims.rows);
    const rows = [];
    const top = Math.floor((dims.rows - lines.length) / 2);
    for (let r = 0; r < dims.rows; r++) {
      const row = new Array(dims.cols).fill(0);
      const line = lines[r - top];
      if (line) {
        const left = align === 'left' ? 0 : Math.floor((dims.cols - line.length) / 2);
        line.forEach((c, i) => { row[left + i] = c; });
      }
      rows.push(row);
    }
    return { rows, overflow, unsupported: Array.from(bad), empty: rows.every(r => r.every(c => c === 0)) };
  }

  // Code -> the character shown in the preview ('' for blanks and colors).
  function charOf(code, size) {
    if (code >= 1 && code <= 26) return String.fromCharCode(64 + code);
    if (code >= 27 && code <= 35) return String(code - 26);
    if (code === 36) return '0';
    if (code === 62) return size === 'flagship' ? '°' : '♥';
    for (const k in PUNCT) if (PUNCT[k] === code) return k;
    return '';
  }

  return { SIZES, COLORS, layout, charOf };
}));
