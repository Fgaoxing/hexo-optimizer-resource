/**
 * Hexo optimizer / bundler plugin (dependency-graph based, per-page)
 * - scans HTML for local CSS/JS deps (no DOM parser)
 * - expands CSS @import
 * - builds dependency graph (page -> assets)
 * - bundles local CSS/JS per page into hashed files and rewrites HTML
 * - optional CSS pruning using HTML+local JS+external JS haystack
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
function fetchText(url, timeout = 5000) {
  return new Promise((resolve) => {
    try {
      const lib = url.startsWith('https:') ? https : http;
      const req = lib.get(url, { timeout }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(fetchText(res.headers.location, timeout));
        }
        if (res.statusCode !== 200) { res.resume(); return resolve(''); }
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { data += c; if (data.length > 800000) { try { req.destroy(); } catch (e) {} } });
        res.on('end', () => resolve(data));
      });
      req.on('error', () => resolve(''));
      req.on('timeout', () => { try { req.destroy(); } catch (e) {} resolve(''); });
    } catch (e) { resolve(''); }
  });
}

function minifyHTML(html) {
  var stash = [];
  html = html.replace(/<(pre|textarea|script|style)(\b[^>]*)>[\s\S]*?<\/\1>/gi, function(m){
    var i = stash.push(m) - 1;
    return '___HTML_STASH_' + i + '___';
  });
  html = html
    .replace(/<!--(?!\[if|\s*noindex)[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  html = html.replace(/___HTML_STASH_(\d+)___/g, function(_, i){ return stash[Number(i)] || ''; });
  return html;
}
function mergeCssDeclarations(css) {
  // merge same-selector rules at same level (conservative), browser order: later wins
  function mergeBlock(body) {
    // split by top-level semicolons
    const parts = [];
    let cur = '', depth = 0, quote = '';
    for (let i=0;i<body.length;i++){
      const ch = body[i];
      if (quote) { cur += ch; if (ch === quote && body[i-1] !== '\\') quote=''; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === '(') depth++;
      if (ch === ')') depth = Math.max(0, depth-1);
      if (ch === ';' && depth === 0) { parts.push(cur); cur=''; continue; }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    const map = new Map();
    const order = [];
    for (const part of parts) {
      const idx = part.indexOf(':');
      if (idx === -1) continue;
      const prop = part.slice(0, idx).trim().toLowerCase();
      const val = part.slice(idx+1).trim();
      if (!prop) continue;
      if (!map.has(prop)) order.push(prop);
      map.set(prop, val); // later wins
    }
    return order.map(p => `${p}:${map.get(p)}`).join(';');
  }

  function process(cssText) {
    const out = [];
    let i = 0;
    while (i < cssText.length) {
      // skip whitespace/comments
      if (cssText.slice(i, i+2) === '/*') { const j = cssText.indexOf('*/', i+2); out.push(cssText.slice(i, j===-1?cssText.length:j+2)); i = j===-1?cssText.length:j+2; continue; }
      // read selector or at-rule
      let j = i, depth = 0, quote = '';
      while (j < cssText.length) {
        const ch = cssText[j];
        if (quote) { if (ch === quote && cssText[j-1] !== '\\') quote=''; j++; continue; }
        if (ch === '"' || ch === "'") { quote = ch; j++; continue; }
        if (ch === '{') break;
        j++;
      }
      if (j >= cssText.length) { out.push(cssText.slice(i)); break; }
      const head = cssText.slice(i, j).trim();
      // find matching brace
      let k = j+1; depth = 1; quote='';
      while (k < cssText.length && depth > 0) {
        const ch = cssText[k];
        if (quote) { if (ch === quote && cssText[k-1] !== '\\') quote=''; k++; continue; }
        if (ch === '"' || ch === "'") { quote = ch; k++; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        k++;
      }
      const body = cssText.slice(j+1, k-1);
      if (head.startsWith('@')) {
        // at-rule: recurse into body if it contains rules (e.g. @media)
        if (body.includes('{')) {
          out.push(head + '{' + process(body) + '}');
        } else {
          out.push(head + '{' + body + '}');
        }
      } else {
        out.push(head + '{' + mergeBlock(body) + '}');
      }
      i = k;
    }
    return out.join('');
  }

  try { return process(css); } catch(e) { return css; }
}

const _minify = require('./minify');
function minifyCSS(css, opts) {
  opts = opts || {};
  let c = String(css || '');
  if (opts.merge_props) c = mergeCssDeclarations(c);
  return _minify.minifyCSS(c, opts);
}
function minifyJS(js) {
  return _minify.minifyJS(js);
}

function minifyHTML(html, cfg) {
  if (!html) return html;
  let out = String(html);
  const stash = [];
  function stashPut(s) { const k = `___HTML_STASH_${stash.length}___`; stash.push(s); return k; }

  // Preserve pre/textarea/script/style
  out = out.replace(/<(pre|textarea|code)(\b[^>]*)>[\s\S]*?<\/\1>/gi, function(m){ return stashPut(m); });
  out = out.replace(/<script(\b[^>]*)>([\s\S]*?)<\/script>/gi, function(m, attrs, code) {
    const a = String(attrs || '');
    const type = (a.match(/\btype\s*=\s*["']([^"']+)["']/i) || [,''])[1].toLowerCase();
    const isExecutable = !type || type === 'text/javascript' || type === 'application/javascript' || type === 'module';
    if (isExecutable && cfg.minify_inline_js !== false) {
      const min = minifyJS(code);
      return stashPut(`<script${a}>${min}</script>`);
    }
    return stashPut(m);
  });
  out = out.replace(/<style(\b[^>]*)>([\s\S]*?)<\/style>/gi, function(m, attrs, code) {
    if (cfg.minify_inline_css !== false) {
      const min = minifyCSS(code, { merge_props: !!cfg.merge_css_props });
      return stashPut(`<style${attrs || ''}>${min}</style>`);
    }
    return stashPut(m);
  });

  // Remove comments (except conditional)
  out = out.replace(/<!--(?!\[if|\s*<!|>)[\s\S]*?-->/g, '');
  // Collapse whitespace
  out = out.replace(/>\s+</g, '><');
  out = out.replace(/\s{2,}/g, ' ');
  out = out.trim();

  out = out.replace(/___HTML_STASH_(\d+)___/g, function(_,i){ return stash[Number(i)] || ''; });
  return out;
}

function isLocalAsset(src) {
  if (!src) return false;
  if (/^(https?:)?\/\//i.test(src)) return false;
  if (/^(data:|mailto:|javascript:|#)/i.test(src)) return false;
  return true;
}
function normalizeRoute(src) {
  return src.replace(/^\//, '').split('?')[0].split('#')[0];
}

function extractDeps(html) {
  const css = [];
  const js = [];
  const externalJs = [];
  const linkRe = /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi;
  const scriptRe = /<script\b([^>]*)src=["']([^"']+)["']([^>]*)><\/script>/gi;
  let m;
  while ((m = linkRe.exec(html))) {
    const src = m[1];
    if (isLocalAsset(src)) css.push(normalizeRoute(src));
  }
  while ((m = scriptRe.exec(html))) {
    const attrs = String(m[1] || '') + ' ' + String(m[3] || '');
    const src = m[2];
    const type = (attrs.match(/\btype\s*=\s*["']([^"']+)["']/i) || [,''])[1].toLowerCase();
    const isModule = type === 'module' || /\bnomodule\b/i.test(attrs);
    const isAsync = /\basync\b/i.test(attrs);
    const noBundle = /\bdata-no-bundle\b/i.test(attrs) || isModule || isAsync;
    if (isLocalAsset(src)) {
      if (!noBundle) js.push(normalizeRoute(src));
    } else if (/^https?:\/\//i.test(src)) externalJs.push(src);
  }
  return { css: [...new Set(css)], js: [...new Set(js)], externalJs: [...new Set(externalJs)] };
}

function buildTokenSet(text) {
  const set = new Set();
  const re = /[A-Za-z_][A-Za-z0-9_-]*/g;
  let m;
  while ((m = re.exec(text))) set.add(m[0]);
  return set;
}
function selectorUsed(token, tokenSet) {
  const name = token.slice(1);
  if (!name || name.length < 2) return true;
  return tokenSet.has(name);
}
function pruneCSS(css, haystack) {
  // Token-set based pruning. Depth-aware to avoid breaking @media/@keyframes/@supports.
  const tokenSet = (haystack && typeof haystack.has === 'function') ? haystack : buildTokenSet(String(haystack || ''));
  function shouldKeepSelectorList(sel) {
    const s = String(sel || '').trim();
    if (!s) return true;
    if (s.startsWith('@') || s.includes('%')) return true; // @keyframes steps etc
    if (/^(from|to)$/i.test(s)) return true;
    const selectors = s.split(',').map(x => x.trim()).filter(Boolean);
    if (!selectors.length) return true;
    let hasToken = false;
    for (const one of selectors) {
      const tokens = one.match(/[.#][A-Za-z_][A-Za-z0-9_-]*/g);
      if (!tokens || !tokens.length) return true; // element/attribute/pseudo-only selector: keep
      hasToken = true;
      if (tokens.some(t => selectorUsed(t, tokenSet))) return true;
    }
    return !hasToken;
  }
  function walk(input, insideKeyframes) {
    let out = '';
    let i = 0;
    while (i < input.length) {
      if (input.slice(i, i + 2) === '/*') {
        const j = input.indexOf('*/', i + 2);
        const end = j === -1 ? input.length : j + 2;
        out += input.slice(i, end);
        i = end;
        continue;
      }
      const brace = input.indexOf('{', i);
      if (brace === -1) { out += input.slice(i); break; }
      const prelude = input.slice(i, brace);
      // find matching brace
      let j = brace + 1, depth = 1, quote = '';
      while (j < input.length && depth > 0) {
        const ch = input[j];
        if (quote) { if (ch === quote && input[j - 1] !== '\\') quote = ''; j++; continue; }
        if (ch === '"' || ch === "'") { quote = ch; j++; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        j++;
      }
      const body = input.slice(brace + 1, j - 1);
      const sel = prelude.trim();
      const isAt = sel.startsWith('@');
      if (isAt) {
        const atName = (sel.match(/^@([a-zA-Z-]+)/) || [,''])[1].toLowerCase();
        const isKeyframes = atName.includes('keyframes');
        const isGroup = atName === 'media' || atName === 'supports' || atName === 'container' || atName === 'layer' || atName === 'scope' || atName === 'document';
        if (isGroup) {
          const inner = walk(body, false);
          if (inner.trim()) out += prelude + '{' + inner + '}';
        } else if (isKeyframes) {
          // keep keyframes intact
          out += prelude + '{' + body + '}';
        } else {
          // @font-face/@property/@import-like blocks: keep
          out += prelude + '{' + body + '}';
        }
      } else if (insideKeyframes) {
        out += prelude + '{' + body + '}';
      } else if (body.includes('{')) {
        // unexpected nesting: keep safe
        out += prelude + '{' + body + '}';
      } else {
        if (shouldKeepSelectorList(sel)) out += prelude + '{' + body + '}';
        // else drop rule
      }
      i = j;
    }
    return out;
  }
  try { return walk(String(css || ''), false); } catch (e) { return css; }
}

async function readRoute(route, r) {
  const data = route.get(r);
  if (data == null) return null;
  if (typeof data === 'string') return data;
  return await new Promise((resolve) => { let d=''; data.on('data', c=>d+=c); data.on('end', ()=>resolve(d)); data.on('error', ()=>resolve('')); });
}

function hash(content) {
  return crypto.createHash('md5').update(content).digest('hex').slice(0, 8);
}

async function expandCssImports(css, routePath, route, seen, stack, imported) {
  seen = seen || new Set();
  stack = stack || [];
  imported = imported || new Set();
  const baseDir = path.posix.dirname(routePath);
  const importRe = /@import\s+(?:url\()?['"]?([^'"\)\s]+)['"]?\)?\s*([^;]*);/g;
  let out = '';
  let lastIndex = 0;
  let m;
  while ((m = importRe.exec(css))) {
    out += css.slice(lastIndex, m.index);
    lastIndex = importRe.lastIndex;
    const imp = m[1];
    const media = (m[2] || '').trim();
    if (!isLocalAsset(imp)) {
      out += m[0];
      continue;
    }
    const depRoute = normalizeRoute(path.posix.normalize(path.posix.join(baseDir, imp)));
    if (seen.has(depRoute) || stack.includes(depRoute)) {
      continue; // skip circular/duplicate
    }
    let depCss = await readRoute(route, depRoute);
    if (depCss == null) {
      // fallback to disk
      try { depCss = fs.readFileSync(path.join(process.cwd(), 'public', depRoute), 'utf8'); } catch(e) { depCss = null; }
    }
    if (depCss == null) {
      out += m[0];
      continue;
    }
    seen.add(depRoute);
    imported.add(depRoute);
    const expanded = await expandCssImports(depCss, depRoute, route, seen, stack.concat([depRoute]), imported);
    if (media) out += `@media ${media}{${expanded}}`;
    else out += expanded;
  }
  out += css.slice(lastIndex);
  return out;
}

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

function detectConflicts(hexo) {
  try {
    const deps = Object.assign({}, (hexo.config && hexo.config.dependencies) || {}, (hexo.pkg && hexo.pkg.dependencies) || {}, (hexo.pkg && hexo.pkg.devDependencies) || {});
    const names = Object.keys(deps);
    const known = ['hexo-minify', 'hexo-all-minifier', 'hexo-neat', 'hexo-html-minifier', 'hexo-clean-css', 'hexo-uglify', 'hexo-yui-minifier'];
    const found = known.filter(n => names.includes(n));
    if (found.length && !hexo.__jianOptimizerConflictWarned) {
      hexo.__jianOptimizerConflictWarned = true;
      hexo.log.warn('[optimizer] detected other minifier plugins: ' + found.join(', ') + '. Disable overlapping minifiers to avoid double-processing.');
    }
  } catch (e) {}
}

function register(hexo) {
  if (!hexo || hexo.__jian_optimizer_registered) return;
  hexo.__jian_optimizer_registered = true;
hexo.extend.filter.register('after_generate', async function () {
  const site = (this.config) || {};
  const themeCfg = (this.theme && this.theme.config) || {};
  const isJian = /jian/i.test(String((this.config && this.config.theme) || ''));
  const cfg = Object.assign({}, (isJian ? (themeCfg.optimizer || {}) : {}), (site.optimizer || {}));
  if (!cfg.enable) return;
  detectConflicts(this);
  const concurrency = Math.max(1, Number(cfg.concurrency || 8));
  const t0 = Date.now();

  const route = this.route;
  const routes = route.list();
  const htmlFiles = routes.filter(r => r.endsWith('.html'));
  const cssFiles = routes.filter(r => r.endsWith('.css'));
  const jsFiles = routes.filter(r => r.endsWith('.js'));

  const htmlMap = {};
  const graph = {};
  const externalJs = new Set();

  for (const r of htmlFiles) {
    const html = await readRoute(route, r);
    if (html == null) continue;
    htmlMap[r] = html;
    const deps = extractDeps(html);
    graph[r] = deps;
    deps.externalJs.forEach(u => externalJs.add(u));
  }

  // Build haystack for selector pruning (only when needed; token-set = fast deterministic lookup)
  // For large sites, avoid joining all HTML into one giant string.
  let haystack = null;
  if (cfg.prune_css) {
    const tokenSet = new Set();
    const addTokens = (text) => {
      if (!text) return;
      const re = /[A-Za-z_][A-Za-z0-9_-]*/g;
      let m; while ((m = re.exec(String(text)))) tokenSet.add(m[0]);
    };
    for (const r of htmlFiles) {
      const html = htmlMap[r];
      if (html) addTokens(html);
    }
    for (const r of jsFiles) {
      const js = await readRoute(route, r);
      if (js == null) continue;
      addTokens(js);
    }
    const extList = Array.from(externalJs).slice(0, Number(cfg.max_external_js || 10));
    for (const url of extList) {
      const txt = await fetchText(url, 5000);
      if (txt) addTokens(txt);
    }
    haystack = tokenSet;
  }

  const cssBundleCache = new Map(); // key -> route
  const minifiedJS = new Set();

  function splitCss(css, maxBytes) {
    if (!maxBytes || Buffer.byteLength(css, 'utf8') <= maxBytes) return [css];
    const chunks = [];
    let buf = '';
    let depth = 0;
    let start = 0;
    for (let i = 0; i < css.length; i++) {
      const ch = css[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth = Math.max(0, depth - 1);
      if (depth === 0 && ch === '}') {
        const piece = css.slice(start, i + 1);
        if (buf && Buffer.byteLength(buf + piece, 'utf8') > maxBytes) {
          chunks.push(buf);
          buf = piece;
        } else {
          buf += piece;
        }
        start = i + 1;
      }
    }
    const rest = css.slice(start);
    if (rest.trim()) {
      if (buf && Buffer.byteLength(buf + rest, 'utf8') > maxBytes) { chunks.push(buf); buf = rest; }
      else buf += rest;
    }
    if (buf.trim()) chunks.push(buf);
    return chunks.length ? chunks : [css];
  }

  function pageTypeOf(routePath) {
    if (routePath === 'index.html') return 'home';
    if (routePath.startsWith('archives/')) return 'archive';
    if (routePath.startsWith('categories/')) return 'category';
    if (routePath.startsWith('tags/')) return 'tag';
    if (/^page\//.test(routePath)) return 'home';
    const parts = routePath.split('/');
    if (parts.length >= 4) return 'post';
    return 'page';
  }

  const replacedOriginals = new Set();

  // Optimize all JS/CSS assets by default when optimizer is enabled
  if (cfg.minify_js !== false) {
    await pMap(jsFiles, async (f) => {
      if (minifiedJS.has('min:' + f)) return;
      const js = await readRoute(route, f);
      if (js == null) return;
      minifiedJS.add('min:' + f);
      route.set(f, minifyJS(js));
    }, concurrency);
  }
  if (cfg.minify_css !== false) {
    await pMap(cssFiles, async (f) => {
      if (cssBundleCache.has('min:' + f)) return;
      const css = await readRoute(route, f);
      if (css == null) return;
      cssBundleCache.set('min:' + f, true);
      route.set(f, minifyCSS(css, { merge_props: !!cfg.merge_css_props }));
    }, concurrency);
  }

  // Rewrite HTML per page (bounded concurrency)
  await pMap(htmlFiles, async (r) => {
    let html = htmlMap[r] || '';
    const deps = graph[r] || { css: [], js: [] };
    const pageType = pageTypeOf(r);

    // Per-page-type + dep CSS bundle (cross-file + expanded imports)
    if (deps.css.length && (cfg.minify_css !== false || cfg.prune_css || cfg.bundle_css !== false)) {
      const key = pageType + '|' + deps.css.join('|');
      let bundleInfo = cssBundleCache.get(key);
      if (!bundleInfo) {
        let combined = '';
        const importedDeps = new Set();
        for (const f of deps.css) {
          let css = await readRoute(route, f);
          if (css == null) continue;
          css = await expandCssImports(css, f, route, new Set([f]), [], importedDeps);
          combined += `\n/* ${f} */\n` + css;
        }
        if (cfg.prune_css) combined = pruneCSS(combined, haystack);
        if (cfg.minify_css !== false) combined = minifyCSS(combined, {merge_props: !!cfg.merge_css_props});
        const maxKb = Number(cfg.css_chunk_kb == null ? 20 : cfg.css_chunk_kb);
        const maxBytes = maxKb > 0 ? maxKb * 1024 : 0;
        const parts = splitCss(combined, maxBytes);
        const cssBundleRoutes = parts.map((part, idx) => {
          const name = `assets/${pageType}-${hash(key + '|' + idx + '|' + part)}.css`;
          route.set(name, part);
          return name;
        });
        bundleInfo = { routes: cssBundleRoutes, importedDeps };
        cssBundleCache.set(key, bundleInfo);
      }
      const cssBundleRoutes = bundleInfo.routes;

      let replaced = false;
      html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>\s*/gi, (full, src) => {
        if (!isLocalAsset(src)) return full;
        const nr = normalizeRoute(src);
        if (!deps.css.includes(nr)) return full;
        if (replaced) return '';
        replaced = true;
        deps.css.forEach(f => replacedOriginals.add(f));
        (bundleInfo.importedDeps || []).forEach(f => replacedOriginals.add(f));
        return cssBundleRoutes.map(name => `<link rel="stylesheet" href="/${name}">`).join('');
      });
      if (!replaced) {
        html = html.replace('</head>', cssBundleRoutes.map(name => `<link rel="stylesheet" href="/${name}">`).join('') + '</head>');
        // if we injected bundles without replacing tags, do not mark originals as removed
      } else {
        // originals already marked
      }
    }

    if (cfg.minify_js !== false && deps.js.length) {    } else if (cfg.minify_js !== false && deps.js.length) {
      // minify local JS files in place (no bundling/removal)
      for (const f of deps.js) {
        if (minifiedJS.has('min:' + f)) continue;
        minifiedJS.add('min:' + f);
        const js = await readRoute(route, f);
        if (js == null) continue;
        route.set(f, minifyJS(js));
      }
    }

    if (cfg.minify_html !== false) html = minifyHTML(html, cfg);
    htmlMap[r] = html;
    route.set(r, html);
  }, concurrency);

  const removed = [];
  if (cfg.remove_original_assets) {
    // Safety: only remove assets no longer referenced by any generated HTML.
    // Avoid joining all HTML into one giant string on large sites.
    const refCheck = (f) => {
      const ref = '/' + f.replace(/^\//, '');
      for (const r of htmlFiles) {
        const h = htmlMap[r];
        if (!h) continue;
        if (h.includes(ref) || h.includes('"' + f + '"') || h.includes("'" + f + "'")) return true;
      }
      return false;
    };
    for (const f of replacedOriginals) {
      if (refCheck(f)) continue;
      try { route.remove(f); removed.push(f); } catch (e) {}
    }
  }

  if (cfg.emit_manifest !== false) {
    const manifest = {
      generatedAt: new Date().toISOString(),
      pages: Object.keys(graph).length,
      externalJs: Array.from(externalJs),
      removedOriginalAssets: removed,
      graph
    };
    route.set('assets/optimizer-manifest.json', JSON.stringify(manifest, null, 2));
  }
  if (cfg.log_stats !== false) {
    this.log.info(`[optimizer] pages=${htmlFiles.length} css=${cssFiles.length} js=${jsFiles.length} removed=${removed.length} time=${Date.now()-t0}ms`);
  }
}, 9999);
}

if (typeof hexo !== 'undefined' && hexo.extend) { try { register(hexo); } catch (e) {} }
module.exports = { register };
