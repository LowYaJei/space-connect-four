'use strict';

/**
 * 手机端结算面板测试： node test/result-mobile.test.js
 *   - 手机 390×844 建房间 → 机器人陪玩 → 白方同一柱叠 4 子获胜
 *   - 结算时「你赢了！」面板要小：不遮住棋盘终局（量面板 rect、面积占比、是否在屏幕底部）
 *   - 横屏 844×390 同样
 *   - 「再来一局」还能点
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8143;
const CDP_PORT = 9350;
const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'shots-mobile');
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

const measureExpr = `JSON.stringify((() => {
  const r = document.querySelector('.result-card').getBoundingClientRect();
  const res = document.getElementById('result').getBoundingClientRect();
  const acts = document.querySelector('.result-actions').getBoundingClientRect();
  const btns = [...document.querySelectorAll('.result-actions .btn')].map(b => { const q = b.getBoundingClientRect(); return { text: b.textContent.trim(), w: Math.round(q.width), h: Math.round(q.height) }; });
  const h2 = document.querySelector('.result-card h2');
  return {
    vw: innerWidth, vh: innerHeight,
    card: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(r.bottom) },
    result: { top: Math.round(res.top), bottom: Math.round(res.bottom), h: Math.round(res.height) },
    acts: { w: Math.round(acts.width), h: Math.round(acts.height) },
    btns,
    titleFs: parseFloat(getComputedStyle(h2).fontSize),
    title: h2.textContent.trim(),
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
  };
})())`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-result-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=420,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
  let bot = null;

  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; } }, 'cdp', 25000);
    const browser = await new CDP(version.webSocketDebuggerUrl).open();
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const tgt = list.find((x) => x.id === targetId);
    const page = await new CDP(tgt.webSocketDebuggerUrl).open();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    page.listeners.push((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') console.log('PAGE EXCEPTION:', JSON.stringify(msg.params.exceptionDetails).slice(0, 500));
    });
    const loaded = page.waitEvent('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000);
    await sleep(900);

    async function shot(name) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const f = path.join(OUT, name + '.png');
      fs.writeFileSync(f, Buffer.from(data, 'base64'));
      console.log('  📸', name + '.png');
    }
    async function tap(pt) {
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] });
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(120);
    }

    // 建房
    await ev(page, `document.getElementById('input-name').value='手机玩家'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '机器人' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game');
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'tween', 10000);
    await sleep(300);

    // 找一根手机能点中的柱子（用它叠 4 个白子获胜）
    const pts = await ev(page, `(() => { const o=[]; for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) o.push({x,z,px:p.x,py:p.y}); } return o; })()`);
    ok(pts.length > 0, `竖屏可点柱子 ${pts.length} 根`);
    const col = pts[0];
    console.log('   获胜柱：', col.x + ',' + col.z);
    // 机器人陪玩落在别的柱（不能挡白方获胜柱）
    const botCols = [];
    for (let x = 3; x >= 0 && botCols.length < 3; x--) for (let z = 3; z >= 0 && botCols.length < 3; z--) {
      if (x === col.x && z === col.z) continue;
      botCols.push({ x, z });
    }
    let botIdx = 0;

    for (let i = 0; i < 4; i++) {
      const before = i * 2;
      await tap({ x: col.px, y: col.py }); // 选中
      await sleep(200);
      await tap({ x: col.px, y: col.py }); // 落子
      await waitFor(() => ev(page, `window.__scf.getState().moveCount === ${before + 1}`), 'white move ' + (i + 1));
      await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'settle ' + (i + 1));
      await sleep(180);
      if (i < 3) {
        const bc = botCols[botIdx++];
        bot.send(JSON.stringify({ type: 'move', x: bc.x, z: bc.z }));
        await waitFor(() => ev(page, `window.__scf.getState().moveCount === ${before + 2}`), 'bot move ' + (i + 1));
        await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'bot settle ' + (i + 1));
        await waitFor(() => ev(page, 'window.__scf.getState().turn === 0'), 'my turn ' + (i + 1));
        await sleep(150);
      }
    }

    await waitFor(() => ev(page, "window.__scf.getState().status === 'over'"), 'game over');
    ok(await ev(page, 'window.__scf.getState().winner === 0'), '白方（手机玩家）获胜');
    ok(await ev(page, '!document.getElementById("result").classList.contains("hidden")'), '结算面板已显示');
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'win tween', 12000);
    await sleep(500);

    // ---------- 竖屏 390×844 ----------
    console.log('\nA) 竖屏 390×844 结算');
    await shot('08-result-portrait');
    const mp = JSON.parse(await ev(page, measureExpr));
    console.log('   ', JSON.stringify(mp));
    ok(mp.card.bottom <= mp.vh && mp.card.top >= 0, '竖屏：结算面板完整在视口内');
    ok(!mp.overflowX, '竖屏：无横向溢出');
    ok(mp.result.h <= Math.round(mp.vh * 0.16), `竖屏：结算面板高度 ${mp.result.h}px ≤ 视口 16%（${Math.round(mp.vh * 0.16)}px）`);
    ok(mp.card.top >= Math.round(mp.vh * 0.8), `竖屏：面板在底部（top=${mp.card.top} ≥ ${Math.round(mp.vh * 0.8)}）→ 上方棋盘终局可见`);
    ok(mp.btns.every((b) => b.h >= 30 && b.w >= 60), `竖屏：按钮仍可点（${mp.btns.map((b) => b.text + ' ' + b.w + '×' + b.h).join(' / ')}）`);

    // ---------- 横屏 844×390 ----------
    console.log('\nB) 横屏 844×390 结算');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
    await sleep(900);
    await shot('09-result-landscape');
    const ml = JSON.parse(await ev(page, measureExpr));
    console.log('   ', JSON.stringify(ml));
    ok(ml.card.bottom <= ml.vh && ml.card.top >= 0, '横屏：结算面板完整在视口内');
    ok(!ml.overflowX, '横屏：无横向溢出');
    ok(ml.result.h <= 84, `横屏：结算面板高度 ${ml.result.h}px ≤ 84px（视口 390 的 ${((ml.result.h / 390) * 100).toFixed(0)}%）`);
    ok(ml.card.top >= 250, `横屏：面板在底部（top=${ml.card.top}）→ 棋盘终局大部分可见`);
    ok(ml.btns.every((b) => b.h >= 30 && b.w >= 60), `横屏：按钮仍可点（${ml.btns.map((b) => b.text + ' ' + b.w + '×' + b.h).join(' / ')}）`);
    ok(ml.acts.h <= 44, `横屏：按钮行高 ${ml.acts.h}px ≤ 44px`);

    // 「再来一局」还能点
    await ev(page, `document.getElementById('btn-rematch').click()`);
    await waitFor(() => ev(page, "window.__scf.getState().status === 'playing' && window.__scf.getState().moveCount === 0"), 'rematch');
    await waitFor(() => ev(page, 'window.__scf.getDebug().resultHidden === true'), 'result hidden after slide', 3000);
    ok(await ev(page, 'document.getElementById("result").classList.contains("hidden")'), '点「再来一局」→ 面板隐藏、重新开局');
    await waitFor(() => ev(page, 'window.__scf.getDebug().rematchFx === null'), 'rematch flight done', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'rematch tween', 8000);
    await sleep(300);
    await shot('10-result-rematch');

    console.log(`\n手机端结算面板测试全部通过（${passed} 项）`);
  } finally {
    try { if (bot) bot.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
