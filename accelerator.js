/**
 * Jian build accelerator (independent component)
 * - In-process (generation-time) memory cache for network fetches and computed blobs
 * - Optional disk cache (disabled by default; useful for local repeated builds)
 * Config:
 * accelerator:
 *   enable: true
 *   memory: true
 *   disk: false
 *   disk_ttl_ms: 86400000
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');

const STORE = global.__JIAN_BUILD_CACHE__ || (global.__JIAN_BUILD_CACHE__ = {
  mem: new Map(), // key -> { value, ts }
  stats: { memHit: 0, diskHit: 0, miss: 0 }
});

function cfgOf(hexo) {
  const site = (hexo && hexo.config) || {};
  const theme = (hexo && hexo.theme && hexo.theme.config) || {};
  const isJian = /jian/i.test(String((hexo && hexo.config && hexo.config.theme) || ''));
  const fromSite = site.accelerator || {};
  const fromTheme = (isJian ? (theme.accelerator || {}) : {});
  return Object.assign({}, fromTheme, fromSite);
}

function enabled(hexo) {
  const c = cfgOf(hexo);
  return c.enable !== false;
}

function memoryEnabled(hexo) {
  const c = cfgOf(hexo);
  return c.memory !== false;
}

function diskEnabled(hexo) {
  const c = cfgOf(hexo);
  return !!c.disk;
}

function diskTtl(hexo) {
  const c = cfgOf(hexo);
  return Number(c.disk_ttl_ms || 24 * 3600 * 1000);
}

function cacheDir(hexo) {
  const base = (hexo && hexo.base_dir) || process.cwd();
  return path.join(base, 'node_modules', '.cache', 'jian');
}

function keyFor(url) {
  return crypto.createHash('sha1').update(String(url)).digest('hex');
}

function memGet(key) {
  const v = STORE.mem.get(key);
  return v ? v.value : null;
}
function memSet(key, value) {
  STORE.mem.set(key, { value, ts: Date.now() });
}

function readDisk(hexo, url, ttlMs) {
  try {
    const file = path.join(cacheDir(hexo), keyFor(url));
    if (!fs.existsSync(file)) return null;
    const stat = fs.statSync(file);
    if (ttlMs && (Date.now() - stat.mtimeMs) > ttlMs) return null;
    return fs.readFileSync(file);
  } catch (e) { return null; }
}
function writeDisk(hexo, url, buf) {
  try {
    const dir = cacheDir(hexo);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, keyFor(url)), buf);
  } catch (e) {}
}

function fetchBufferRaw(url, timeout = 15000, redirects = 0) {
  return new Promise((resolve) => {
    try {
      if (redirects > 5) return resolve(null);
      const lib = url.startsWith('https:') ? https : http;
      const req = lib.get(url, { timeout, headers: { 'User-Agent': 'Hexo-jian-accelerator' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return resolve(fetchBufferRaw(next, timeout, redirects + 1));
        }
        if (res.statusCode !== 200) { res.resume(); return resolve(null); }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { try { req.destroy(); } catch(e) {} resolve(null); });
    } catch (e) { resolve(null); }
  });
}

function hexoCacheEnabled(hexo) {
  const c = cfgOf(hexo);
  return c.hexo_cache !== false; // default on, cleaned by hexo clean
}
function hexoCacheGet(hexo, key) {
  try {
    if (!hexo || !hexo.cache || !hexoCacheEnabled(hexo)) return null;
    const v = hexo.cache.get('jian:' + key);
    if (!v) return null;
    if (v && v.type === 'buffer' && Array.isArray(v.data)) return Buffer.from(v.data);
    if (v && v.type === 'string') return Buffer.from(String(v.data || ''), 'utf8');
    if (typeof v === 'string') return Buffer.from(v, 'utf8');
    return null;
  } catch (e) { return null; }
}
function hexoCacheSet(hexo, key, buf) {
  try {
    if (!hexo || !hexo.cache || !hexoCacheEnabled(hexo)) return;
    hexo.cache.set('jian:' + key, { type: 'buffer', data: Array.from(buf) });
  } catch (e) {}
}

async function fetchBufferCached(hexo, url, timeout = 15000, opts = {}) {
  if (!enabled(hexo)) return fetchBufferRaw(url, timeout);
  const key = opts.key || ('buf:' + url);
  if (memoryEnabled(hexo)) {
    const m = memGet(key);
    if (m) { STORE.stats.memHit++; return m; }
  }
  const hc = hexoCacheGet(hexo, key);
  if (hc) {
    STORE.stats.diskHit++;
    if (memoryEnabled(hexo)) memSet(key, hc);
    return hc;
  }
  const useDisk = opts.disk != null ? opts.disk : diskEnabled(hexo);
  const ttl = opts.ttlMs != null ? opts.ttlMs : diskTtl(hexo);
  if (useDisk) {
    const d = readDisk(hexo, key, ttl);
    if (d) {
      STORE.stats.diskHit++;
      if (memoryEnabled(hexo)) memSet(key, d);
      hexoCacheSet(hexo, key, d);
      return d;
    }
  }
  STORE.stats.miss++;
  const buf = await fetchBufferRaw(url, timeout);
  if (buf && buf.length) {
    if (memoryEnabled(hexo)) memSet(key, buf);
    hexoCacheSet(hexo, key, buf);
    if (useDisk) writeDisk(hexo, key, buf);
  }
  return buf;
}

async function fetchTextCached(hexo, url, timeout = 15000, opts = {}) {
  const buf = await fetchBufferCached(hexo, url, timeout, opts);
  return buf ? buf.toString('utf8') : '';
}

function getStore() { return STORE; }

// Hexo integration (independent): log stats at end
function memoKey(name, args) {
  try { return name + ':' + JSON.stringify(args); } catch (e) { return name + ':' + String(args && args.length); }
}

function attach(hexo) {
  if (!hexo || hexo.__jianAcceleratorAttached) return;
  hexo.__jianAcceleratorAttached = true;

  // Deep mode: cache repeated locals/helper computations during one generation cycle.
  hexo.extend.filter.register('before_generate', function () {
    const c = cfgOf(this);
    if (c.enable === false || c.deep === false) return;
    STORE.gen = STORE.gen || { locals: new Map(), helpers: new Map(), calls: 0, hits: 0 };
    STORE.gen.locals.clear();
    STORE.gen.helpers.clear();
    STORE.gen.calls = 0;
    STORE.gen.hits = 0;

    // Cache locals.get results per generation (Hexo locals are usually cached, but this avoids repeated getter work/plugins).
    if (!this.locals.__jianWrapped) {
      const origGet = this.locals.get.bind(this.locals);
      this.locals.get = function (name) {
        const g = STORE.gen;
        if (!g) return origGet(name);
        if (g.locals.has(name)) { g.hits++; return g.locals.get(name); }
        g.calls++;
        const val = origGet(name);
        g.locals.set(name, val);
        return val;
      };
      const origInvalidate = this.locals.invalidate && this.locals.invalidate.bind(this.locals);
      if (origInvalidate) {
        this.locals.invalidate = function () {
          if (STORE.gen) STORE.gen.locals.clear();
          return origInvalidate();
        };
      }
      this.locals.__jianWrapped = true;
    }
  }, 1);

  // Provide memoized helper cache to templates (opt-in by templates/helpers)
  hexo.extend.filter.register('template_locals', function (locals) {
    const c = cfgOf(this);
    if (c.enable === false || c.deep === false) return locals;
    locals.__jianMemo = function (name, fn) {
      const g = STORE.gen;
      const key = String(name);
      if (g && g.helpers.has(key)) { g.hits++; return g.helpers.get(key); }
      const val = typeof fn === 'function' ? fn() : fn;
      if (g) { g.calls++; g.helpers.set(key, val); }
      return val;
    };
    return locals;
  }, 1);

  // Warm/pre-merge template compilation cache (best-effort).
  hexo.extend.filter.register('before_generate', async function () {
    const c = cfgOf(this);
    if (c.enable === false || c.precompile === false) return;
    const engines = Array.isArray(c.engines) ? c.engines : (c.template_engine ? [c.template_engine] : ['ejs']);
    if (engines.length && engines.indexOf('ejs') === -1) {
      if (c.log_stats !== false) this.log.info('[accelerator] precompile paused for non-ejs engine');
      return;
    }
    try {
      const ejs = require('ejs');
      const fs = require('fs');
      const path = require('path');
      const fsp = fs.promises;
      const themeDir = (this.theme_dir) || path.join(this.base_dir, 'themes', (this.config && this.config.theme) || 'Jian');
      const layoutDir = path.join(themeDir, 'layout');
      STORE.tpl = STORE.tpl || new Map();

      async function walk(dir) {
        let entries = [];
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return []; }
        const out = await Promise.all(entries.map(async (ent) => {
          const p = path.join(dir, ent.name);
          if (ent.isDirectory()) return walk(p);
          if (ent.isFile() && /\.ejs$/.test(ent.name)) return [p];
          return [];
        }));
        return out.flat();
      }

      function resolveInclude(fromFile, rel) {
        let p = String(rel || '').trim();
        if (!p) return null;
        if (!p.endsWith('.ejs')) p += '.ejs';
        let candidates = [];
        if (p.startsWith('/')) candidates.push(path.join(layoutDir, p.replace(/^\/+/, '')));
        else candidates.push(path.resolve(path.dirname(fromFile), p));
        candidates.push(path.resolve(layoutDir, p));
        for (const cand of candidates) if (fs.existsSync(cand)) return cand;
        return null;
      }

      function mergeSource(file, src, stack) {
        // Merge static includes only: <% include path %> and <%- include('path') %>
        stack = stack || [];
        if (stack.length > 8) return src;
        let out = String(src || '');
        // <% include xxx %>
        out = out.replace(/<%[-_=]?\s*include\s+([^\s%'"()]+)\s*[-_]?%>/g, function (m, rel) {
          const target = resolveInclude(file, rel);
          if (!target || stack.indexOf(target) !== -1) return m;
          try { return mergeSource(target, fs.readFileSync(target, 'utf8'), stack.concat([file])); } catch (e) { return m; }
        });
        // <%- include('xxx') %> / <%- include("xxx") %> (static literal only)
        out = out.replace(/<%[-_=]?\s*include\(\s*(['"])([^'"()]+)\1\s*\)\s*[-_]?%>/g, function (m, q, rel) {
          const target = resolveInclude(file, rel);
          if (!target || stack.indexOf(target) !== -1) return m;
          try { return mergeSource(target, fs.readFileSync(target, 'utf8'), stack.concat([file])); } catch (e) { return m; }
        });
        // include('path') / include("path")
        out = out.replace(/include\(\s*(['"])([^'"]+)\1\s*\)/g, function (m, q, rel) {
          const target = resolveInclude(file, rel);
          if (!target || stack.indexOf(target) !== -1) return m;
          try {
            const merged = mergeSource(target, fs.readFileSync(target, 'utf8'), stack.concat([file]));
            // keep as literal EJS block by inlining; wrap to preserve expression context
            return `(function(){%>${merged}<%})()`;
          } catch (e) { return m; }
        });
        return out;
      }

      if (fs.existsSync(layoutDir)) {
        const files = await walk(layoutDir);
        const results = await Promise.all(files.map(async (file) => {
          try {
            const src = await fsp.readFile(file, 'utf8');
            const key = file;
            const prev = STORE.tpl.get(key);
            if (prev && prev.src === src && prev.fn) return { hit: true };
            const merged = mergeSource(file, src, []);
            const fn = ejs.compile(merged, { filename: file, async: false, cache: false });
            STORE.tpl.set(key, { src, mergedSrc: merged, fn, ts: Date.now() });
            return { compiled: true };
          } catch (e) {
            return { error: true };
          }
        }));

        // Wrap ejs.compile once to reuse in-memory compiled templates.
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
        if ((compiled || hits) && c.log_stats !== false) this.log.info(`[accelerator] templates precompiled=${compiled} reused=${hits}`);
      }
    } catch (e) {
      // optional
    }
  }, 2);

  hexo.extend.filter.register('after_generate', function () {
    const c = cfgOf(this);
    if (c.log_stats === false) return;
    const s = STORE.stats;
    if ((s.memHit + s.diskHit + s.miss) > 0) {
      this.log.info(`[accelerator] memHit=${s.memHit} diskHit=${s.diskHit} miss=${s.miss}`);
    }
    const g = STORE.gen;
    if (g && (g.calls + g.hits) > 0) {
      this.log.info(`[accelerator] deep locals/helpers calls=${g.calls} hits=${g.hits}`);
      g.locals.clear();
      g.helpers.clear();
    }
  }, 9999);
}

try { if (typeof hexo !== 'undefined') attach(hexo); } catch (e) {}

function register(hexo){ attach(hexo); }
module.exports = { fetchBufferCached, fetchTextCached, readDisk, writeDisk, getStore, attach, register, STORE };
