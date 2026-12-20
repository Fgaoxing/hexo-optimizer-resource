# Hexo Optimizer Resource

<p align="center">
  <img src="assets/hexo-optimizer-resource.svg" alt="Hexo Optimizer Resource" width="820">
</p>

Hexo 独立构建优化包（大站点优先）。

- `renderer.js`：EJS 模板预合并 + 编译缓存劫持（只做 EJS 合并，不处理 Markdown）
- `optimizer.js`：HTML/CSS/JS 压缩，CSS 打包/分片/无用选择器裁剪

## 安装

```bash
npm install hexo-optimizer-resource --save
```

包名以 `hexo-` 开头，Hexo 会自动加载。

## 推荐配置（激进）

```yml
accelerator:
  enable: true
  precompile: true
  engines: [ejs]
  concurrency: 8
  log_stats: true

optimizer:
  enable: true
  concurrency: 16
  minify_html: true
  minify_js: true
  minify_css: true
  minify_inline_js: true
  minify_inline_css: true
  merge_css_props: true
  prune_css: true
  bundle_css: true
  css_chunk_kb: 20
  remove_original_assets: true
  emit_manifest: true
  max_external_js: 20
  log_stats: true
```

## Accelerator（仅 EJS 合并）

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---:|---|
| `enable` | boolean | `true` | 总开关。 |
| `precompile` | boolean | `true` | 预编译/静态 include+partial 合并。 |
| `engines` | string[] | `['ejs']` | 仅处理 EJS；非 EJS 自动暂停。 |
| `template_engine` | string | - | 旧写法（单个引擎名）。 |
| `concurrency` | number | `8` | 预编译并发。 |
| `log_stats` | boolean | `true` | 输出统计。 |

## Optimizer

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---:|---|
| `enable` | boolean | `false` | 总开关（需显式开启）。 |
| `concurrency` | number | `8` | 处理并发。 |
| `minify_html` | boolean | `true` | 压缩 HTML。 |
| `minify_js` | boolean | `true` | 压缩 JS（`uglify-js`）。 |
| `minify_css` | boolean | `true` | 压缩 CSS（自实现）。 |
| `minify_inline_js` | boolean | `true` | 压缩内联 `<script>`。 |
| `minify_inline_css` | boolean | `true` | 压缩内联 `<style>`。 |
| `merge_css_props` | boolean | `false` | 合并重复 CSS 声明（谨慎）。 |
| `prune_css` | boolean | `false` | 裁剪未使用选择器（谨慎）。 |
| `bundle_css` | boolean | `true` | 按页面依赖打包 CSS（含 `@import`）。 |
| `css_chunk_kb` | number | `20` | CSS 分片大小（KB），`0` 不分片。 |
| `remove_original_assets` | boolean | `false` | 删除已替换且无引用的原资源。 |
| `emit_manifest` | boolean | `true` | 输出 `assets/optimizer-manifest.json`。 |
| `max_external_js` | number | `10` | `prune_css` 时外部 JS 抓取上限。 |
| `log_stats` | boolean | `true` | 输出统计。 |

## 说明

- CSS：自实现压缩/分片/裁剪。JS：外部压缩（`uglify-js`）。不做 JS 合并。
- 若已使用 `hexo-minify` 等插件，不要重复压缩同类资源。
- `prune_css` 为激进选项，可能误删动态 class；出问题时先关闭。

## 验证

```bash
node --check index.js
node --check accelerator.js
node --check renderer.js
node --check optimizer.js
node --check minify.js
```

## License

MIT
