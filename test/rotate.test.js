'use strict';

/**
 * 手机端「进房自动横屏」测试： node test/rotate.test.js
 *  - index.html：X5 / UC 私有横屏 meta（x5-orientation / screen-orientation / x5-fullscreen / full-screen）
 *  - 无头手机模拟（390×844）：点「人机对战」→ 自动尝试全屏+锁横屏 → 锁不了时 rotated=false（不谎报成功）
 *    + 竖屏提示文案
 *  - 点「⇄ 横屏全屏」（feedback）→ 失败提示告诉用户怎么办（自动旋转 / 微信横屏模式）
 *  - 进对局后第一次触屏落子 = 新的用户手势 → 再试一次自动横屏
 *  - 模拟成功：stub requestFullscreen + screen.orientation.lock，视口切成横屏 → rotated=true + 「已横屏全屏 ✓」
 *  - 微信 UA：提示去微信「我 → 设置 → 通用 → 横屏模式」或「在浏览器中打开」
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8147;
const CDP_PORT = 9352;
const ROOT = path.join(__dirname, '..');
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed++;
  console.log('  ✓', label);
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl); this.nextId = 1; this.pending = new Map(); this.listeners = [];
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id) { const p = this.pending.get(msg.id); if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); } }
      else if (msg.method) for (const l of this.listeners.slice()) l(msg);
    });
  }
  async open() { await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); }); return this; }
  send(method, params = {}) { const id = this.nextId++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  waitEvent(method, timeout = 15000) { return new Promise((resolve, reject) => { const h = (msg) => { if (msg.method === method) { clearTimeout(t); this.listeners.splice(this.listeners.indexOf(h), 1); resolve(msg.params); } }; const t = setTimeout(() => reject(new Error('timeout ' + method)), timeout); this.listeners.push(h); }); }
}
async function ev(page, expression) {
  const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result.value;
}
async function waitFor(fn, label, timeout = 20000) { const s = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - s > timeout) throw new Error('timeout ' + label); await sleep(100); } }

const WECHAT_UA = 'Mozilla/5.0 (Linux; Android 16; V2528A Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 XWEB/1300139 MMWEBSDK/20260201 MicroMessenger/8.0.58.2800(0x28003A53) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64';
const QUARK_UA = 'Mozilla/5.0 (Linux; U; Android 16; zh-CN; V2528A Build/TP1A.220624.014) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Quark/10.21.0.1185 Mobile Safari/537.36';

async function main() {
  // ---------- 静态检查 ----------
  console.log('\nA) index.html 私有横屏 meta（X5 / UC 内核只认这个）');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  ok(/<meta name="x5-orientation" content="landscape">/.test(html), 'x5-orientation = landscape');
  ok(/<meta name="screen-orientation" content="landscape">/.test(html), 'screen-orientation = landscape');
  ok(/<meta name="x5-fullscreen" content="true">/.test(html), 'x5-fullscreen = true');
  ok(/<meta name="full-screen" content="yes">/.test(html), 'full-screen = yes');
  ok(/style\.css\?v=20261231d/.test(html) && /bundle\.js\?v=20261231d/.test(html), '资源版本号已 bump 到 20261231d（破缓存）');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-rotate-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=420,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });

  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; } }, 'cdp', 25000);
    const browser = await new CDP(version.webSocketDebuggerUrl).open();
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = await new CDP(list.find((x) => x.id === targetId).webSocketDebuggerUrl).open();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });

    async function load(url) {
      const loaded = page.waitEvent('Page.loadEventFired');
      await page.send('Page.navigate', { url });
      await loaded;
      await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000);
      await sleep(700);
    }
    async function tap(pt) {
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] });
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(120);
    }

    await load(`http://127.0.0.1:${PORT}/`);
    ok(await ev(page, 'document.querySelector(\'meta[name="x5-orientation"]\').content') === 'landscape', '页面 DOM 里 x5-orientation meta 生效');
    let dbg = await ev(page, 'window.__scf.getDebug()');
    ok(dbg.landscape === false && dbg.rotate === null, '初始竖屏：landscape=false，还没尝试过（rotate=null）');
    console.log('   caps:', await ev(page, `JSON.stringify({ lock: !!(screen.orientation && screen.orientation.lock), fs: typeof document.documentElement.requestFullscreen, mm: matchMedia('(orientation: landscape)').matches })`));

    // ---------- 自动尝试（失败路径） ----------
    console.log('\nB) 点「人机对战」→ 自动尝试横屏（无头 Chrome 锁不了）');
    await ev(page, `document.getElementById('input-name').value='旋转测试'; document.getElementById('btn-solo').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game screen');
    await waitFor(() => ev(page, '(() => { const r = window.__scf.getDebug().rotate; return r && r.ms > 0; })()'), 'auto attempt finished', 8000);
    const d1 = await ev(page, 'window.__scf.getDebug().rotate');
    console.log('   auto diag:', JSON.stringify(d1));
    ok(d1.feedback === false, '进房时发起过自动尝试（feedback=false）');
    ok(d1.rotated === false, '锁不了横屏 → rotated=false（不谎报成功）');
    ok(d1.lockSupported === true && d1.lockCalls >= 1, `调用过 screen.orientation.lock（${d1.lockCalls} 次）`);
    ok(Array.isArray(d1.lockErrors) && d1.lockErrors.length > 0, 'lock 被拒的错误记下来了：' + d1.lockErrors.join(', '));
    ok(d1.ms >= 900, `等方向真的变化再判定（等了 ${d1.ms}ms）`);

    await waitFor(() => ev(page, "!document.getElementById('toast').classList.contains('hidden') && document.getElementById('toast').textContent.includes('横屏')"), 'portrait hint toast', 5000);
    const hint = await ev(page, "document.getElementById('toast').textContent");
    console.log('   竖屏提示:', hint);
    ok(hint.includes('横屏全屏') && hint.includes('自动旋转'), '进对局后竖屏提示：点右下角「⇄ 横屏全屏」或开自动旋转');
    dbg = await ev(page, 'window.__scf.getDebug()');
    ok(dbg.landscape === false, '仍是竖屏（landscape=false）');

    // ---------- 手动「⇄ 横屏全屏」（feedback）----------
    console.log('\nC) 点「⇄ 横屏全屏」→ 失败提示要可操作');
    const beforeAt = d1.at;
    await ev(page, "document.getElementById('btn-landscape').click()");
    await waitFor(() => ev(page, `(() => { const r = window.__scf.getDebug().rotate; return r && r.feedback === true && r.ms > 0 && r.at !== ${beforeAt}; })()`), 'manual attempt', 8000);
    await sleep(300);
    const d2 = await ev(page, 'window.__scf.getDebug().rotate');
    console.log('   manual diag:', JSON.stringify(d2));
    ok(d2.rotated === false, '手动尝试也锁不了 → rotated=false');
    const toast2 = await ev(page, "document.getElementById('toast').textContent");
    console.log('   失败提示:', toast2);
    ok(toast2.includes('自动旋转'), '失败时提示：打开手机「自动旋转」后横过来');
    ok(toast2.includes('这个浏览器不允许自动横屏'), '明确说浏览器不允许自动横屏（不是假装成功）');

    // ---------- 第一次触屏落子 → 再试一次 ----------
    console.log('\nD) 进对局后第一次触屏落子 → 再试一次自动横屏（新的用户手势）');
    const pt = await ev(page, '(() => { for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) return p; } return null; })()');
    ok(!!pt, '找到可点的柱子');
    await tap(pt);
    await waitFor(() => ev(page, `(() => { const r = window.__scf.getDebug().rotate; return r && r.at !== ${d2.at}; })()`), 'touch retry', 5000);
    await sleep(1400);
    const d3 = await ev(page, 'window.__scf.getDebug().rotate');
    console.log('   touch-retry diag:', JSON.stringify(d3));
    ok(d3.at !== d2.at && d3.feedback === false, '第一次触屏落子时又发起了一次自动横屏尝试');
    ok(d3.rotated === false, '结果如实为 false');
    const stAfterTap = await ev(page, 'window.__scf.getState()');
    ok(stAfterTap.moveCount === 0, '第一次触屏只选中柱子、没落子（两段式不变）');

    // ---------- 模拟成功 ----------
    console.log('\nE) 模拟成功：stub 全屏 + 锁横屏 → 视口切横屏');
    await ev(page, `(() => {
      try { Object.defineProperty(screen.orientation, 'lock', { value: () => Promise.resolve(), configurable: true, writable: true }); } catch {}
      try { document.documentElement.requestFullscreen = () => Promise.resolve(true); } catch {}
      return true;
    })()`);
    await ev(page, "void window.__scf.rotateAttempt(true); 'started'");
    await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
    await waitFor(() => ev(page, '(() => { const r = window.__scf.getDebug().rotate; return r && r.rotated === true; })()'), 'simulated rotation', 6000);
    await sleep(500);
    const d4 = await ev(page, 'window.__scf.getDebug().rotate');
    console.log('   sim diag:', JSON.stringify(d4));
    ok(d4.rotated === true, '方向真的变横 → rotated=true');
    ok(d4.fullscreen === true, 'fullscreen 记为成功');
    const toast4 = await ev(page, "document.getElementById('toast').textContent");
    console.log('   成功提示:', toast4);
    ok(toast4.includes('已横屏全屏'), '成功提示「已横屏全屏 ✓」');
    ok((await ev(page, 'window.__scf.getDebug().landscape')) === true, 'getDebug().landscape=true');
    ok((await ev(page, 'window.__scf.rotateAttempt(true)')) === true, '已在横屏时再调用 → 直接返回 true');
    const toast5 = await ev(page, "document.getElementById('toast').textContent");
    ok(toast5.includes('已经是横屏'), '并提示「已经是横屏了」');

    // ---------- 微信 UA ----------
    console.log('\nF) 微信 UA：引导去开「横屏模式」/ 在浏览器中打开');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send('Emulation.setUserAgentOverride', { userAgent: WECHAT_UA });
    await load(`http://127.0.0.1:${PORT}/`);
    dbg = await ev(page, 'window.__scf.getDebug()');
    ok(dbg.wechat === true && dbg.landscape === false, '微信 UA 被识别（wechat=true），竖屏');
    await sleep(1800); // 微信首页 toast
    const homeToast = await ev(page, "document.getElementById('toast').textContent");
    console.log('   微信首页提示:', homeToast);
    ok(homeToast.includes('横屏模式') || homeToast.includes('在浏览器中打开'), '微信首页提示：横屏模式 / 在浏览器中打开');

    await ev(page, `document.getElementById('btn-solo').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'wechat game screen');
    await waitFor(() => ev(page, "!document.getElementById('toast').classList.contains('hidden') && document.getElementById('toast').textContent.includes('微信里横屏')"), 'wechat hint toast', 6000);
    const wxHint = await ev(page, "document.getElementById('toast').textContent");
    console.log('   微信对局提示:', wxHint);
    ok(wxHint.includes('我 → 设置 → 通用') && wxHint.includes('横屏模式'), '微信里：提示去「我 → 设置 → 通用 → 横屏模式」');

    await waitFor(() => ev(page, '(() => { const r = window.__scf.getDebug().rotate; return r && r.ms > 0; })()'), 'wechat auto attempt', 8000);
    const beforeAt3 = await ev(page, 'window.__scf.getDebug().rotate.at');
    await ev(page, "document.getElementById('btn-landscape').click()");
    await waitFor(() => ev(page, `(() => { const r = window.__scf.getDebug().rotate; return r && r.feedback === true && r.ms > 0 && r.at !== ${beforeAt3}; })()`), 'wechat manual attempt', 8000);
    await sleep(300);
    const wxToast = await ev(page, "document.getElementById('toast').textContent");
    console.log('   微信手动提示:', wxToast);
    ok(wxToast.includes('我 → 设置 → 通用') && wxToast.includes('横屏模式'), '微信里点横屏全屏：给出「我 → 设置 → 通用 → 横屏模式」路径');
    ok(wxToast.includes('在浏览器中打开'), '并给出「在浏览器中打开」的备选');

    // ---------- 夸克 UA ----------
    console.log('\nG) 夸克 UA：提示去设置开「全屏显示」');
    await page.send('Emulation.setUserAgentOverride', { userAgent: QUARK_UA });
    await load(`http://127.0.0.1:${PORT}/`);
    dbg = await ev(page, 'window.__scf.getDebug()');
    ok(dbg.quark === true && dbg.wechat === false, '夸克 UA 被识别（quark=true, wechat=false）');
    await ev(page, `document.getElementById('btn-solo').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'quark game screen');
    await waitFor(() => ev(page, "!document.getElementById('toast').classList.contains('hidden') && document.getElementById('toast').textContent.includes('全屏显示')"), 'quark hint toast', 6000);
    const qHint = await ev(page, "document.getElementById('toast').textContent");
    console.log('   夸克对局提示:', qHint);
    ok(qHint.includes('全屏显示') && qHint.includes('横屏全屏'), '夸克：提示去设置打开「全屏显示」');
    await waitFor(() => ev(page, '(() => { const r = window.__scf.getDebug().rotate; return r && r.ms > 0; })()'), 'quark auto attempt', 8000);
    const beforeAt4 = await ev(page, 'window.__scf.getDebug().rotate.at');
    await ev(page, "document.getElementById('btn-landscape').click()");
    await waitFor(() => ev(page, `(() => { const r = window.__scf.getDebug().rotate; return r && r.feedback === true && r.ms > 0 && r.at !== ${beforeAt4}; })()`), 'quark manual attempt', 8000);
    await sleep(300);
    const qToast = await ev(page, "document.getElementById('toast').textContent");
    console.log('   夸克手动提示:', qToast);
    ok(qToast.includes('夸克') && qToast.includes('全屏显示'), '夸克点「横屏全屏」→ 提示去设置开「全屏显示」');

    console.log(`\n手机端自动横屏测试全部通过（${passed} 项）`);
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
