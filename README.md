# Hexo Optimizer Resource

Independent Hexo build accelerator + optimizer.

## Install

```bash
npm i hexo-optimizer-resource
```

## Usage

```js
require('hexo-optimizer-resource/optimizer').register(hexo);
require('hexo-optimizer-resource/accelerator').register(hexo);
```

## Config

Config is read from site `_config.yml` first. If theme is `Jian`, it also reads theme config and merges (site config overrides theme config).

```yml
accelerator:
  enable: true
  memory: true
  hexo_cache: true
  disk: false
  deep: true
  precompile: true
  engines: [ejs]
  log_stats: true

optimizer:
  enable: true
  minify_html: true
  minify_inline_js: true
  minify_inline_css: true
  minify_js: true
  minify_css: true
  prune_css: true
  remove_original_assets: true
```
