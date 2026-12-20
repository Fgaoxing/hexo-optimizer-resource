<p align="center">
  <img src="./assets/headimg.svg" alt="Hexo Optimizer Resource" width="100%" />
</p>

Hexo 构建加速器 + 资源优化器（独立 npm 包）。

- **加速器**：内存缓存 / Hexo 原生缓存（`hexo clean` 可清理）/ 可选磁盘缓存，减少重复数据获取与模板重复编译。
- **优化器**：HTML / CSS / JS / 内联脚本样式压缩、CSS 裁剪、资源合并与清理。

## 安装（自动引入）

```bash
npm install hexo-optimizer-resource --save
```

Hexo 会自动加载 `node_modules` 中以 `hexo-` 开头的插件（需在站点 `package.json` 依赖中）。安装后无需手动引入脚本。

## 配置

在站点 `_config.yml` 中添加配置（站点配置优先；当主题为 Jian 时，也会读取主题配置并合并，站点配置覆盖主题配置）：

```yml
accelerator:
  enable: true
  memory: true
  hexo_cache: true   # 使用 Hexo 原生缓存，hexo clean 可清理
  disk: false        # 可选磁盘缓存（本地重复构建）
  deep: true         # 生成周期内缓存 locals/计算结果
  precompile: true   # EJS 模板预编译/静态 include 合并
  engines: [ejs]     # 非 ejs 引擎暂停预编译
  log_stats: true

optimizer:
  enable: true
  minify_html: true
  minify_inline_js: true
  minify_inline_css: true
  minify_js: true
  minify_css: true
  prune_css: true
  bundle_js: false
  remove_original_assets: true
```

## 工作原理（简要）

- 加速器：在生成周期内缓存重复的 Hexo `locals` 读取与远程资源；模板预编译时对静态 `include` 做合并并并发编译。
- 优化器：扫描页面依赖资源，压缩/合并 CSS/JS，压缩 HTML 与内联 JS/CSS，按需裁剪未使用 CSS，并清理已替换的原文件。

## 注意事项

- `hexo clean` 会清理 Hexo 原生缓存（`hexo_cache`）与 public 输出。
- 预编译默认仅针对 EJS；其他模板引擎请通过 `engines` 配置控制（可暂停）。
- 优化器默认在开启后执行 HTML/JS/CSS/内联资源优化；如遇到特殊脚本兼容问题，可单独关闭对应项。
- 本包作为 Hexo 插件使用，建议安装在站点项目中。

## License

MIT
