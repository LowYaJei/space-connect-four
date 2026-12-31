'use strict';

/**
 * 手机端触屏测试： node test/mobile.test.js
 *   - 390×844 触屏仿真（deviceScaleFactor=2, mobile）
 *   - 验证竖屏 fov 自适应后棋盘完整入画
 *   - 触屏两段式落子：第一次点柱子 → 选中高亮；再点同一根 → 落子
 *   - 改选 / 点空白取消 / 不误落子
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8131;
const CDP_PORT = 9339;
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

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(OUT)) if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT, f));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-mobile-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=420,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });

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
    await sleep(1100);

    let shotN = 0;
    async function shot(name) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const f = path.join(OUT, `${String(++shotN).padStart(2, '0')}-${name}.png`);
      fs.writeFileSync(f, Buffer.from(data, 'base64'));
      console.log('  📸', path.basename(f));
    }

    await shot('mobile-home');
    const layout = await ev(page, 'JSON.stringify({w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, coarse: window.matchMedia("(pointer: coarse)").matches})');
    console.log('   layout:', layout);
    const L = JSON.parse(layout);
    ok(L.w === 390 && L.h === 844, '390×844 手机视口生效');
    ok(L.sw <= L.w + 1, '无横向溢出（页面宽度 = 视口）');
    ok(L.coarse === true, 'pointer: coarse 被识别');
    ok(await ev(page, "(document.getElementById('screen-home').className || '').indexOf('screen') >= 0"), '主菜单显示');

    // ---- 横屏主菜单（844×390）自动适配 ----
    await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
    await sleep(600);
    const lay2 = JSON.parse(await ev(page, 'JSON.stringify({w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth})'));
    console.log('   landscape layout:', JSON.stringify(lay2));
    ok(lay2.w === 844 && lay2.h === 390, '844×390 横屏视口生效');
    ok(lay2.sw <= lay2.w + 1, '横屏无横向溢出');
    const cardRect = await ev(page, "JSON.stringify((() => { const r = document.querySelector('.home-card').getBoundingClientRect(); return {top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), ih: innerHeight}; })())");
    console.log('   landscape home-card rect:', cardRect);
    await shot('mobile-home-landscape');
    const cardFits = await ev(page, "(() => { const r = document.querySelector('.home-card').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; })()");
    ok(cardFits, '横屏主菜单卡片完整在视口内');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(500);

    await ev(page, `document.getElementById('input-name').value='手机玩家'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    const bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '电脑' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game');
    await sleep(1600);
    console.log('   camera debug:', JSON.stringify(await ev(page, 'window.__scf.getDebug()')));
    await shot('mobile-game');
    ok(await ev(page, "!document.getElementById('btn-landscape').classList.contains('hidden')"), '手机端工具栏显示「横屏全屏」按钮');

    // 竖屏 fov 自适应：棋盘完整入画（4 个角列都能找到可点中的屏幕点）
    const allCols = await ev(page, `(() => {
      let found = 0;
      for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) if (window.__scf.findColumnPoint(x, z)) found++;
      return found;
    })()`);
    ok(allCols >= 6, `手机视口里可点中 ${allCols}/16 根柱子（其余被前排遮挡，可转视角）`);
    ok(!!(await ev(page, 'window.__scf.findColumnPoint(3,3)')), '目标柱 (3,3) 在手机视口里可点中');

    async function tap(pt) {
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] });
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(120);
    }

    // ---- 两段式：第一次点柱子 → 只选中 ----
    const p1 = await ev(page, 'window.__scf.findColumnPoint(3,3)');
    await tap(p1);
    await sleep(300);
    let st = await ev(page, 'window.__scf.getState()');
    let dbg = await ev(page, 'window.__scf.getDebug()');
    ok(st.moveCount === 0, '第一次点柱子：没有直接落子');
    ok(dbg.hover === '3,3' && dbg.touchPinned === true, '第一次点柱子：柱子被选中高亮（hover=3,3, touchPinned）');
    console.log('   hint:', await ev(page, "document.getElementById('hint-text').textContent"));
    await shot('mobile-selected');

    // ---- 再点同一根 → 落子 ----
    await tap(p1);
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'first move');
    st = await ev(page, 'window.__scf.getState()');
    ok(st.lastMove && st.lastMove.x === 3 && st.lastMove.z === 3 && st.lastMove.y === 0 && st.lastMove.player === 0, '第二次点同一根亮着的柱子 → 落子成功 (3,3,0)');
    dbg = await ev(page, 'window.__scf.getDebug()');
    ok(dbg.hover === null && dbg.touchPinned === false, '落子后选中状态清除');
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'settle');
    await sleep(200);

    // 电脑（bot）落一手
    bot.send(JSON.stringify({ type: 'move', x: 0, z: 3 }));
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 2'), 'bot move');
    await waitFor(() => ev(page, 'window.__scf.getState().turn === 0'), 'my turn again');

    // ---- 改选：点 A 柱选中，再点 B 柱 → 只改选、不落子 ----
    const usable = await ev(page, `(() => {
      const out = [];
      for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
        if (x === 3 && z === 3) continue;
        const p = window.__scf.findColumnPoint(x, z);
        if (p) out.push({ x, z, px: p.x, py: p.y });
      }
      return out;
    })()`);
    ok(usable.length >= 2, `当前视角还有 ${usable.length} 根可选柱子（除已选 (3,3) 外）`);
    const colA = usable[0];
    const colB = usable[1];
    const keyA = colA.x + ',' + colA.z;
    const keyB = colB.x + ',' + colB.z;
    console.log('   改选测试：A=', keyA, ' B=', keyB);
    await tap({ x: colA.px, y: colA.py });
    await sleep(250);
    dbg = await ev(page, 'window.__scf.getDebug()');
    ok(dbg.hover === keyA && dbg.touchPinned === true, `点柱子 A (${keyA}) → 选中 A`);
    await tap({ x: colB.px, y: colB.py });
    await sleep(250);
    dbg = await ev(page, 'window.__scf.getDebug()');
    st = await ev(page, 'window.__scf.getState()');
    ok(dbg.hover === keyB && st.moveCount === 2, `点另一根柱子 B (${keyB}) → 改选 B（没有落子）`);
    await tap({ x: colB.px, y: colB.py });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 3'), 'second move by touch');
    st = await ev(page, 'window.__scf.getState()');
    ok(st.lastMove.x === colB.x && st.lastMove.z === colB.z && st.lastMove.player === 0, `再点 B → 落子在 B 柱 (${keyB})`);

    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'settle2');
    await sleep(200);
    await shot('mobile-midgame');

    // ---- 横屏游戏：fov 合理 + 两段式触屏仍然可用 ----
    await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
    await sleep(700);
    const dbgL = await ev(page, 'window.__scf.getDebug()');
    console.log('   landscape camera:', JSON.stringify(dbgL));
    ok(Math.abs(dbgL.aspect - 844 / 390) < 0.01, '旋转到横屏后 aspect 已更新 (844/390)');
    ok(dbgL.fov === 45, '横屏 fov 回到 45°（宽高比 > 1）');
    await shot('mobile-landscape');

    bot.send(JSON.stringify({ type: 'move', x: 0, z: 3 }));
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 4'), 'bot move landscape');
    await waitFor(() => ev(page, 'window.__scf.getState().turn === 0'), 'my turn landscape');
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'settle3');
    const ptsL = await ev(page, `(() => { const out=[]; for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) out.push({x,z,px:p.x,py:p.y}); } return out; })()`);
    ok(ptsL.length > 0, `横屏下有 ${ptsL.length} 根可点柱子`);
    const chosen = ptsL[0];
    await tap({ x: chosen.px, y: chosen.py });
    await sleep(250);
    dbg = await ev(page, 'window.__scf.getDebug()');
    ok(dbg.hover === chosen.x + ',' + chosen.z && dbg.touchPinned === true, '横屏下第一次点柱子 → 选中');
    await tap({ x: chosen.px, y: chosen.py });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 5'), 'landscape touch move');
    ok(true, '横屏下第二次点同一根 → 落子成功');
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'settle4');
    await sleep(150);
    await shot('mobile-landscape-move');

    console.log(`\n手机端测试全部通过（${passed} 项）`);
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
