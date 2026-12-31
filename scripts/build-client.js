'use strict';

/**
 * 客户端打包脚本： node scripts/build-client.js
 * ------------------------------------------------------------
 * 把 public/game.js（ES Module，import 'three' + OrbitControls）
 * 连同 three 一起打成一个 IIFE 的 public/bundle.js，
 * index.html 用普通 <script defer> 加载。
 *
 * 目的：QQ / 微信内置浏览器等较老内核不一定支持 importmap / ES Module，
 *      打包成普通脚本后可以直接在这些 webview 里打开玩。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const outfile = path.join(root, 'public', 'bundle.js');

// pnpm 下 esbuild 的平台二进制在 .pnpm 里，可能没被链接到 esbuild 包旁边 → 自动找出来
if (!process.env.ESBUILD_BINARY_PATH) {
  const pnpmDir = path.join(root, 'node_modules', '.pnpm');
  if (fs.existsSync(pnpmDir)) {
    const pkg = fs.readdirSync(pnpmDir).find((d) => d.startsWith('@esbuild+win32-x64@'));
    if (pkg) {
      const exe = path.join(pnpmDir, pkg, 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');
      if (fs.existsSync(exe)) process.env.ESBUILD_BINARY_PATH = exe;
    }
  }
}

// 注意：必须在 require('esbuild') 之前设好 env（esbuild 在模块加载时读取它）
const esbuild = require('esbuild');

esbuild
  .build({
    entryPoints: [path.join(root, 'public', 'game.js')],
    bundle: true,
    format: 'iife',
    target: ['es2015'],
    minify: true,
    legalComments: 'none',
    outfile,
    alias: {
      three: path.join(root, 'public', 'vendor', 'three.module.min.js'),
    },
    logLevel: 'info',
  })
  .then(() => {
    console.log('bundle 已生成:', outfile);
  })
  .catch(() => process.exit(1));
