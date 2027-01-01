'use strict';

/**
 * 人机对战「再来一局 · 电脑先手」端到端测试： node test/solo-rematch.test.js
 *  1. 玩家随机落子把一局人机下完（默认难度=困难，电脑很快会赢）→ 结算
 *  2. 点「再来一局」→ 下一局电脑先手（starter=1、turn=1）
 *  3. 过场（飞棋子 + 镜头归位，约 1.3s）期间：电脑算好的那一步**不能提前落**
 *       - ~0.6s 时：rematchFx 还在、rematchGate=true、state.moveCount 仍是 0
 *       - 电脑那一步出现时：过场已彻底结束（rematchGate=false）、镜头已归位（cameraTween=false）
 *  4. 电脑的棋子正常落下 → 轮到玩家 → 玩家还能正常落子
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8161;
const CDP_PORT = 9360;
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
async function waitFor(fn, label, timeout = 20000) { const s = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - s > timeout) throw new Error('timeout ' + label); await sleep(80); } }

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-solo-rematch-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });

  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; } }, 'cdp', 25000);
    const browser = await new CDP(version.webSocketDebuggerUrl).open();
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = await new CDP(list.find((x) => x.id === targetId).webSocketDebuggerUrl).open();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const loaded = page.waitEvent('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000);
    await sleep(700);

    const dbg = () => ev(page, 'window.__scf.getDebug()');
    async function clickAt(x, y) {
      x = Math.round(x); y = Math.round(y);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }

    // ---------- 1) 随机落子把一局人机下完 ----------
    console.log('\nA) 随机落子下完一局人机（默认难度=困难）');
    await ev(page, "document.getElementById('input-name').value='人机先手测试'");
    await ev(page, "document.getElementById('btn-solo').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'solo game', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'solo tween', 12000);
    await sleep(200);
    let st = await ev(page, 'window.__scf.getState()');
    ok(st.solo === true && st.starter === 0 && st.turn === 0, '人机开局：玩家先手（starter=0）');
    let guard = 0;
    while (st.status === 'playing' && guard < 60) {
      guard++;
      if (st.turn === 1) {
        await waitFor(() => ev(page, 'window.__scf.getState().turn === 0 || window.__scf.getState().status === "over"'), 'ai reply', 26000);
        st = await ev(page, 'window.__scf.getState()');
        continue;
      }
      // 玩家：随便挑一根可点的柱子（每次重新取屏幕坐标，避免棋盘变化后点偏）
      let moved = false;
      for (let tries = 0; tries < 8 && !moved; tries++) {
        const legal = [];
        for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
          let empty = false;
          for (let yy = 0; yy < 4; yy++) if (st.board[x + 4 * z + 16 * yy] === 0) { empty = true; break; }
          if (empty) legal.push({ x, z });
        }
        if (!legal.length) break;
        for (let k = legal.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); const tmp = legal[k]; legal[k] = legal[j]; legal[j] = tmp; }
        const pick = legal[0];
        const pt = await ev(page, `window.__scf.findColumnPoint(${pick.x},${pick.z})`);
        if (!pt) continue;
        const before = st.moveCount;
        await clickAt(pt.x, pt.y);
        try {
          await waitFor(() => ev(page, `window.__scf.getState().moveCount > ${before} || window.__scf.getState().status === 'over'`), 'player move', 3000);
          moved = true;
        } catch { /* 点到别的 / 落空 → 换一根再试 */ }
        st = await ev(page, 'window.__scf.getState()');
      }
      if (!moved) break;
    }
    ok(st.status === 'over', `第一局下完（${st.moveCount} 手，winner=${st.winner}）`);
    await waitFor(() => ev(page, 'window.__scf.getDebug().resultHidden === false'), 'result shown', 12000);
    console.log('   结算标题:', await ev(page, "document.getElementById('result-title').textContent"));
    await sleep(400);

    // ---------- 2) 再来一局：电脑先手 ----------
    console.log('\nB) 点「再来一局」→ 下一局电脑先手 → 过场中电脑那一步不会提前落');
    const t0 = Date.now();
    await ev(page, "document.getElementById('btn-rematch').click()");
    await waitFor(() => ev(page, 'window.__scf.getState() && window.__scf.getState().moveCount === 0 && window.__scf.getState().status === "playing"'), 'rematch state', 6000);
    const s2 = await ev(page, 'window.__scf.getState()');
    ok(s2.starter === 1 && s2.turn === 1, '人机下一局：电脑先手（starter=1、turn=1）');

    // 过场中段：飞棋子 + 镜头归位还没结束 → 电脑那一步必须还没落
    await sleep(600);
    let d = await dbg();
    ok(d.rematchFx !== null && d.rematchGate === true, '约 0.7s：过场还在进行（rematchFx 在、rematchGate=true）');
    ok(d.rematchGate === true && d.rematchDeferred === null, '此刻还没有电脑的 state 被应用（挂起区为空）');
    ok(await ev(page, 'window.__scf.getState().moveCount === 0'), '约 0.7s：电脑还没落子（state.moveCount 仍是 0）');

    // 电脑的 state 何时出现？
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'ai first move applied', 14000);
    const appliedAt = Date.now() - t0;
    d = await dbg();
    console.log('   电脑落子被应用的时刻（距点击）:', appliedAt + 'ms');
    ok(d.rematchFx === null && d.rematchGate === false, '电脑那一步出现时：过场已彻底结束（rematchGate=false）');
    ok(d.cameraTween === false, '电脑落子时镜头已归位（cameraTween=false）');
    ok(appliedAt >= 1000, `电脑落子不早于过场结束（实测 ${appliedAt}ms ≥ 1000ms）`);
    ok(await ev(page, 'window.__scf.getState().lastMove.player === 1'), '是电脑（棕）落的那一步');

    // 电脑的棋子正常落下 → 轮到玩家
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'ai piece settled', 12000);
    await sleep(150);
    ok(await ev(page, 'window.__scf.getState().turn === 0'), '电脑落稳后轮到玩家（turn=0）');

    // 玩家还能正常落子
    const pt2 = await ev(page, `(() => { for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) return { px:p.x, py:p.y }; } return null; })()`);
    ok(!!pt2, '找到可点的柱子');
    await clickAt(pt2.px, pt2.py);
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 2'), 'player follow-up move', 8000);
    ok(true, '过场后玩家可以正常落子（moveCount=2）');

    console.log(`\n人机「再来一局 · 电脑先手」测试全部通过（${passed} 项）`);
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
