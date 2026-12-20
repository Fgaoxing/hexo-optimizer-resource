'use strict';

// CSS: self-implemented (compression/splitting/pruning helpers are in optimizer).
// JS: external implementation (uglify-js).

let _uglify;
function getUglify() {
  if (_uglify !== undefined) return _uglify;
  try { _uglify = require('uglify-js'); } catch (e) { _uglify = null; }
  return _uglify;
}

function minifyCSS(css) {
  const s = String(css || '');
  let out = '';
  let i = 0;
  let quote = '';
  let comment = false;
  let paren = 0;
  const len = s.length;
  const last = () => out[out.length - 1] || '';
  const lastNonWs = () => { for (let k = out.length - 1; k >= 0; k--) { const c = out[k]; if (!/\s/.test(c)) return c; } return ''; };
  const trimEndWs = () => { while (out.length && /[ \t\n\r\f]/.test(out[out.length - 1])) out = out.slice(0, -1); };

  while (i < len) {
    const ch = s[i];
    const next = s[i + 1];

    if (comment) {
      if (ch === '*' && next === '/') { comment = false; i += 2; continue; }
      i++; continue;
    }
    if (quote) {
      out += ch;
      if (ch === '\\') { if (i + 1 < len) { out += s[i + 1]; i += 2; continue; } }
      if (ch === quote) quote = '';
      i++; continue;
    }
    if (ch === '/' && next === '*') {
      // keep /*! license */ comments? no, remove for size; simple.
      comment = true; i += 2; continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; i++; continue; }
    if (ch === '(') paren++;
    if (ch === ')') paren = Math.max(0, paren - 1);

    if (/\s/.test(ch)) {
      let j = i;
      while (j < len && /\s/.test(s[j])) j++;
      const prev = lastNonWs();
      const nxt = s[j] || '';
      // preserve space when needed
      const needSpace = (
        (/[a-zA-Z0-9_%\)\]]/.test(prev) && /[a-zA-Z0-9_\(\[#.\-*]/.test(nxt)) ||
        // calc binary + - needs spaces
        (paren > 0 && (nxt === '+' || nxt === '-') && /[0-9.%\)]/.test(prev)) ||
        (paren > 0 && (prev === '+' || prev === '-') && /[0-9.(\-]/.test(nxt)) ||
        // / in some cases
        (prev === '/' && /[a-zA-Z0-9_(]/.test(nxt))
      );
      // but avoid breaking custom property names: --foo-bar (letter-letter around -)
      const badIdentSplit = (prev && nxt && /[a-zA-Z_]/.test(prev) && (nxt === '-' ) && /[a-zA-Z_]/.test(s[j+1]||''));
      const badIdentSplit2 = ((prev === '-') && /[a-zA-Z_]/.test(nxt) && /[a-zA-Z_]/.test(out[out.length-2]||''));
      if (needSpace && !badIdentSplit && !badIdentSplit2) {
        if (last() !== ' ') out += ' ';
      }
      i = j;
      continue;
    }

    // remove space around punctuation
    if (ch === '{' || ch === '}' || ch === ';' || ch === ',') {
      trimEndWs();
      out += ch;
      i++;
      while (i < len && /\s/.test(s[i])) i++;
      if (ch === ';' && s[i] === '}') { out = out.slice(0, -1); }
      continue;
    }
    if (ch === ':') {
      trimEndWs();
      out += ch;
      i++;
      if (paren === 0) { while (i < len && /[ \t\n\r\f]/.test(s[i])) i++; }
      continue;
    }
    if ((ch === '>' || ch === '~') && paren === 0) {
      trimEndWs(); out += ch; i++; while (i < len && /\s/.test(s[i])) i++; continue;
    }

    out += ch;
    i++;
  }
  return out.replace(/;}/g, '}').trim();
}

function minifyJS(js) {
  const s = String(js || '');
  const uglify = getUglify();
  if (uglify && typeof uglify.minify === 'function') {
    const res = uglify.minify(s, { compress: false, mangle: false, output: { comments: false } });
    if (res && !res.error && typeof res.code === 'string') return res.code;
  }
  // minimal safe fallback: trim lines/comments only
  return s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/^[ \t]+/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

module.exports = { minifyCSS, minifyJS };
