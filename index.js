'use strict';

const accelerator = require('./accelerator');
const optimizer = require('./optimizer');
const renderer = require('./renderer');

function register(hexo) {
  if (!hexo || hexo.__hexoOptimizerResourceRegistered) return;
  hexo.__hexoOptimizerResourceRegistered = true;
  if (accelerator && typeof accelerator.register === 'function') accelerator.register(hexo);
  if (optimizer && typeof optimizer.register === 'function') optimizer.register(hexo);
}

// Auto-register when loaded by Hexo as a plugin/script
if (typeof hexo !== 'undefined' && hexo && hexo.extend) {
  try { register(hexo); } catch (e) {
    hexo.log && hexo.log.warn && hexo.log.warn('[hexo-optimizer-resource] register failed: ' + e.message);
  }
}

module.exports = { accelerator, optimizer, renderer, register };
