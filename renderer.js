'use strict';

/**
 * Render acceleration core (independent module)
 * - Hijacks EJS rendering via public-ish ejs.compile hook (cached compiled functions)
 * - Precompiles/merges static includes with bounded concurrency
 * - Caches template compilation across generation lifecycle
 *
 * Public Hexo interfaces used:
 * - hexo.extend.filter.register('before_generate', ...)
 * - hexo.extend.filter.register('template_locals', ...)
 * - hexo.extend.filter.register('after_generate', ...)
 */

const fs = require('fs');
const path = require('path');

const STORE = global.__JIAN_RENDER_ACCEL__ || (global.__JIAN_RENDER_ACCEL__ = {
  tpl: new Map(), // file -> { src, mergedSrc, fn, ts }
  stats: { compiled: 0, reused: 0, errors: 0 }
});

function pMap(items, mapper, concurrency) {
  const list = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Number(concurrency) || 8);
  const out = new Array(list.length);
  let i = 0;
  const workers = new Array(Math.min(limit, list.length)).fill(0).map(async () => {
    while (i < list.length) {
      const idx = i++;
      out[idx] = await mapper(list[idx], idx);
    }
  });
  return Promise.all(workers).then(() => out);
}

function cfgOf(hexo) {
  const site = (hexo && hexo.config) || {};
  const theme = (hexo && hexo.theme && hexo.theme.config) || {};
  const isJian = /jian/i.test(String((hexo && hexo.config && hexo.config.theme) || ''));
  const fromSite = site.accelerator || {};
  const fromTheme = (isJian ? (theme.accelerator || {}) : {});
  return Object.assign({}, fromTheme, fromSite);
}

function walkEjs(dir, fsp) {
  return fsp.readdir(dir, { withFileTypes: true }).then((entries) => {
    return pMap(entries, async (ent) => {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) return walkEjs(p, fsp);
      if (ent.isFile() && /\.ejs$/.test(ent.name)) return [p];
      return [];
    }, 8).then(r => r.flat());
  }).catch(() => []);
}

function resolveInclude(layoutDir, fromFile, rel) {
  let p = String(rel || '').trim();
  if (!p) return null;
  if (!p.endsWith('.ejs')) p += '.ejs';
  const candidates = [];
  if (p.startsWith('/')) candidates.push(path.join(layoutDir, p.replace(/^\/+/, '')));
  else candidates.push(path.resolve(path.dirname(fromFile), p));
  candidates.push(path.resolve(layoutDir, p));
  for (const cand of candidates) if (fs.existsSync(cand)) return cand;
  return null;
}

function mergeSource(layoutDir, file, src, stack) {
  // Merge static includes only: <% include path %> and <%- include('path') %>
  stack = stack || [];
  if (stack.length > 8) return src;
  let out = String(src || '');
  out = out.replace(/<%[-_=]?\s*include\s+([^\s%'"()]+)\s*[-_]?%>/g, function (m, rel) {
    const target = resolveInclude(layoutDir, file, rel);
    if (!target || stack.indexOf(target) !== -1) return m;
    try { return mergeSource(layoutDir, target, fs.readFileSync(target, 'utf8'), stack.concat([file])); } catch (e) { return m; }
  });
  out = out.replace(/<%[-_=]?\s*include\(\s*(['"])([^'"()]+)\1\s*\)\s*[-_]?%>/g, function (m, q, rel) {
    const target = resolveInclude(layoutDir, file, rel);
    if (!target || stack.indexOf(target) !== -1) return m;
    try { return mergeSource(layoutDir, target, fs.readFileSync(target, 'utf8'), stack.concat([file])); } catch (e) { return m; }
  });
  out = out.replace(/include\(\s*(['"])([^'"]+)\1\s*\)(?!\s*,)/g, function (m, q, rel) {
    const target = resolveInclude(layoutDir, file, rel);
    if (!target || stack.indexOf(target) !== -1) return m;
    try {
      const merged = mergeSource(layoutDir, target, fs.readFileSync(target, 'utf8'), stack.concat([file]));
      return `(function(){%>${merged}<%})()`;
    } catch (e) { return m; }
  });
  // partial('path') with no extra args (static only)
  out = out.replace(/<%[-_=]?\s*partial\(\s*(['"])([^'"()]+)\1\s*\)\s*[-_]?%>/g, function (m, q, rel) {
    const target = resolveInclude(layoutDir, file, rel);
    if (!target || stack.indexOf(target) !== -1) return m;
    try { return mergeSource(layoutDir, target, fs.readFileSync(target, 'utf8'), stack.concat([file])); } catch (e) { return m; }
  });
  return out;
}

function attach(hexo) {
  if (!hexo || hexo.__jianRenderAcceleratorAttached) return;
  hexo.__jianRenderAcceleratorAttached = true;

  hexo.extend.filter.register('before_generate', async function () {
    const c = cfgOf(this);
    if (c.enable === false || c.precompile === false) return;
    const _t0 = Date.now();
    const engines = Array.isArray(c.engines) ? c.engines : (c.template_engine ? [c.template_engine] : ['ejs']);
    if (engines.length && engines.indexOf('ejs') === -1) {
      if (c.log_stats !== false) this.log.info('[accelerator] precompile paused for non-ejs engine');
      return;
    }
    try {
      const ejs = require('ejs');
      const fsp = fs.promises;
      const themeDir = (this.theme_dir) || path.join(this.base_dir, 'themes', (this.config && this.config.theme) || 'Jian');
      const layoutDir = path.join(themeDir, 'layout');
      if (!fs.existsSync(layoutDir)) return;

      const files = await walkEjs(layoutDir, fsp);
      const concurrency = Math.max(1, Number(c.concurrency || 8));
      const results = await pMap(files, async (file) => {
        try {
          const src = await fsp.readFile(file, 'utf8');
          const prev = STORE.tpl.get(file);
          if (prev && prev.src === src && prev.fn) return { hit: true };
          const merged = mergeSource(layoutDir, file, src, []);
          const fn = ejs.compile(merged, { filename: file, async: false, cache: false });
          STORE.tpl.set(file, { src, mergedSrc: merged, fn, ts: Date.now() });
          return { compiled: true };
        } catch (e) {
          return { error: true };
        }
      }, concurrency);

      // Wrap ejs.compile once to reuse in-memory compiled templates (public module hook).
      if (!ejs.__jianWrapped) {
        const orig = ejs.compile;
        ejs.compile = function (template, opts) {
          try {
            const filename = opts && opts.filename;
            if (filename && STORE.tpl && STORE.tpl.has(filename)) {
              const rec = STORE.tpl.get(filename);
              if (rec && rec.src === template && rec.fn) return rec.fn;
            }
            const fn = orig.call(this, template, opts);
            if (filename && STORE.tpl) STORE.tpl.set(filename, { src: template, fn, ts: Date.now() });
            return fn;
          } catch (e) {
            return orig.call(this, template, opts);
          }
        };
        ejs.__jianWrapped = true;
      }

      const compiled = results.filter(r => r && r.compiled).length;
      const hits = results.filter(r => r && r.hit).length;
      STORE.stats = { compiled, reused: hits, errors: results.filter(r => r && r.error).length, ms: Date.now() - _t0 };
      if ((compiled || hits) && c.log_stats !== false) {
        this.log.info(`[accelerator] templates precompiled=${compiled} reused=${hits} (${STORE.stats.ms}ms)`);
      }
    } catch (e) {
      // optional
    }
  }, 2);
}

function register(hexo) { attach(hexo); }
module.exports = { attach, register, STORE };
