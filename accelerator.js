'use strict';
const renderer = require('./renderer');

function register(hexo) {
  if (!hexo || hexo.__jianAcceleratorAttached) return;
  hexo.__jianAcceleratorAttached = true;
  try { renderer.register(hexo); } catch (e) {}
}

if (typeof hexo !== 'undefined') { try { register(hexo); } catch (e) {} }
module.exports = { register, renderer };
