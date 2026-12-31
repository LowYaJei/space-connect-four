'use strict';

/**
 * 获胜取景方向测试： node test/winview.test.js
 *  — 要求：获奖连线若在某个「外表面」上（x=0/3 或 z=0/3），镜头必须从该外表面的外侧正面看过去
 *    （以前 36 个方位同分，浮点误差随机选 → 会跑到背面被其他柱子挡住）。
 *  — 体对角线：视角要正对它所在的对角面（视线与对角线的夹角尽量 90°，align≈0）。
 *  — 最后实际打一局 z=0 面上的横线四连，确认真实对局里镜头转到了 −z 外侧。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8139;
const CDP_PORT = 9346;
const ROOT = path.join(__dirname, '..');
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const SPACING = 2.15;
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-wv-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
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
    await loaded; await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000); await sleep(700);
    await ev(page, `document.getElementById('input-name').value='取景测试'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    let bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '对手' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game'); await sleep(1200);

    // ============ A. 几何：外表面 / 体对角线的方向 ============
    console.log('\nA) 获胜取景方向（几何候选评分）');
    const centerOf = (line) => {
      const cx = line.reduce((s, c) => s + c[0], 0) / 4;
      const cz = line.reduce((s, c) => s + c[2], 0) / 4;
      return { x: (cx - 1.5) * SPACING, z: (cz - 1.5) * SPACING };
    };
    const cases = [
      { name: 'z=3 面底横线', line: [[0, 0, 3], [1, 0, 3], [2, 0, 3], [3, 0, 3]], out: ['z+'] },
      { name: 'z=0 面底横线', line: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], out: ['z-'] },
      { name: 'z=3 面中横线', line: [[0, 1, 3], [1, 1, 3], [2, 1, 3], [3, 1, 3]], out: ['z+'] },
      { name: 'z=0 面顶横线', line: [[0, 3, 0], [1, 3, 0], [2, 3, 0], [3, 3, 0]], out: ['z-'] },
      { name: 'z=3 面对角线', line: [[0, 0, 3], [1, 1, 3], [2, 2, 3], [3, 3, 3]], out: ['z+'] },
      { name: 'z=0 面对角线', line: [[0, 0, 0], [1, 1, 0], [2, 2, 0], [3, 3, 0]], out: ['z-'] },
      { name: 'z=0 面另一条面对角线', line: [[0, 3, 0], [1, 2, 0], [2, 1, 0], [3, 0, 0]], out: ['z-'] },
      { name: 'x=3 面竖线 (z=1)', line: [[3, 0, 1], [3, 1, 1], [3, 2, 1], [3, 3, 1]], out: ['x+'] },
      { name: 'x=0 面竖线 (z=2)', line: [[0, 0, 2], [0, 1, 2], [0, 2, 2], [0, 3, 2]], out: ['x-'] },
      { name: 'x=3 面横线 (y=1)', line: [[3, 1, 0], [3, 1, 1], [3, 1, 2], [3, 1, 3]], out: ['x+'] },
      { name: 'x=0 面横线 (y=2)', line: [[0, 2, 0], [0, 2, 1], [0, 2, 2], [0, 2, 3]], out: ['x-'] },
      { name: 'x=3 面对角线', line: [[3, 0, 0], [3, 1, 1], [3, 2, 2], [3, 3, 3]], out: ['x+'] },
      { name: 'x=0 面对角线', line: [[0, 0, 0], [0, 1, 1], [0, 2, 2], [0, 3, 3]], out: ['x-'] },
      { name: '角落竖线 (3,3)', line: [[3, 0, 3], [3, 1, 3], [3, 2, 3], [3, 3, 3]], out: ['x+', 'z+'] },
      { name: '角落竖线 (0,0)', line: [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0]], out: ['x-', 'z-'] },
      { name: '角落竖线 (3,0)', line: [[3, 0, 0], [3, 1, 0], [3, 2, 0], [3, 3, 0]], out: ['x+', 'z-'] },
      { name: '角落竖线 (0,3)', line: [[0, 0, 3], [0, 1, 3], [0, 2, 3], [0, 3, 3]], out: ['x-', 'z+'] },
    ];
    for (const cs of cases) {
      const v = await ev(page, `window.__scf.debugWinView(${JSON.stringify(cs.line)})`);
      const c0 = centerOf(cs.line);
      const okOut = cs.out.some((f) => {
        if (f === 'z+') return v.pos[2] - c0.z > 2;
        if (f === 'z-') return c0.z - v.pos[2] > 2;
        if (f === 'x+') return v.pos[0] - c0.x > 2;
        if (f === 'x-') return c0.x - v.pos[0] > 2;
        return false;
      });
      const chosen = (v.candidates || []).find((c) => c.deg === v.deg && c.elev === v.elev);
      console.log(`  ${cs.name}: pos=[${v.pos.join(', ')}] deg=${v.deg} elev=${v.elev} blocked=${chosen && chosen.blocked} align=${chosen && chosen.align}`);
      ok(okOut, `${cs.name}: 镜头转到外表面外侧 (${cs.out.join('/')})`);
      ok(chosen && chosen.blocked === 0, `${cs.name}: 4 颗棋子都没被挡住`);
    }

    // 体对角线：正对它所在的对角面（align≈0）
    const diagCases = [
      { name: '体对角线 000-333', line: [[0, 0, 0], [1, 1, 1], [2, 2, 2], [3, 3, 3]] },
      { name: '体对角线 300-033', line: [[3, 0, 0], [2, 1, 1], [1, 2, 2], [0, 3, 3]] },
      { name: '体对角线 003-330', line: [[0, 0, 3], [1, 1, 2], [2, 2, 1], [3, 3, 0]] },
      { name: '体对角线 303-030', line: [[3, 0, 3], [2, 1, 2], [1, 2, 1], [0, 3, 0]] },
    ];
    for (const cs of diagCases) {
      const v = await ev(page, `window.__scf.debugWinView(${JSON.stringify(cs.line)})`);
      const chosen = (v.candidates || []).find((c) => c.deg === v.deg && c.elev === v.elev);
      console.log(`  ${cs.name}: deg=${v.deg} elev=${v.elev} align=${chosen && chosen.align} blocked=${chosen && chosen.blocked}`);
      ok(chosen && chosen.align <= 0.1, `${cs.name}: 视角正对它所在的对角面 (align=${chosen && chosen.align} ≤ 0.1)`);
      ok(chosen && chosen.blocked === 0, `${cs.name}: 没被其他柱子挡住`);
    }

    // 中间层：应从「穿过柱子层数少」的那一侧看（z=1 → 从 −z 侧；z=2 → 从 +z 侧；x=1 → −x；x=2 → +x）
    console.log('\nA2) 中间层连线：从近的一侧看（只穿一层）');
    const midCases = [
      { name: '中间层 z=1 横线', line: [[0, 1, 1], [1, 1, 1], [2, 1, 1], [3, 1, 1]], out: ['z-'] },
      { name: '中间层 z=2 横线', line: [[0, 1, 2], [1, 1, 2], [2, 1, 2], [3, 1, 2]], out: ['z+'] },
      { name: '中间层 x=1 横线', line: [[1, 1, 0], [1, 1, 1], [1, 1, 2], [1, 1, 3]], out: ['x-'] },
      { name: '中间层 x=2 横线', line: [[2, 1, 0], [2, 1, 1], [2, 1, 2], [2, 1, 3]], out: ['x+'] },
      { name: '中间层 z=1 面对角线', line: [[0, 0, 1], [1, 1, 1], [2, 2, 1], [3, 3, 1]], out: ['z-'] },
      { name: '中间层 z=2 面对角线', line: [[0, 0, 2], [1, 1, 2], [2, 2, 2], [3, 3, 2]], out: ['z+'] },
      { name: '中间层 x=1 面对角线', line: [[1, 0, 0], [1, 1, 1], [1, 2, 2], [1, 3, 3]], out: ['x-'] },
      { name: '中间层 x=2 面对角线', line: [[2, 0, 0], [2, 1, 1], [2, 2, 2], [2, 3, 3]], out: ['x+'] },
      { name: '中间层竖线 (1,1)', line: [[1, 0, 1], [1, 1, 1], [1, 2, 1], [1, 3, 1]], out: ['x-', 'z-'] },
      { name: '中间层竖线 (2,2)', line: [[2, 0, 2], [2, 1, 2], [2, 2, 2], [2, 3, 2]], out: ['x+', 'z+'] },
      { name: '中间层竖线 (1,2)', line: [[1, 0, 2], [1, 1, 2], [1, 2, 2], [1, 3, 2]], out: ['x-', 'z+'] },
      { name: '中间层竖线 (2,1)', line: [[2, 0, 1], [2, 1, 1], [2, 2, 1], [2, 3, 1]], out: ['x+', 'z-'] },
    ];
    for (const cs of midCases) {
      const v = await ev(page, `window.__scf.debugWinView(${JSON.stringify(cs.line)})`);
      const c0 = centerOf(cs.line);
      const okOut = cs.out.some((f) => {
        if (f === 'z+') return v.pos[2] - c0.z > 2;
        if (f === 'z-') return c0.z - v.pos[2] > 2;
        if (f === 'x+') return v.pos[0] - c0.x > 2;
        if (f === 'x-') return c0.x - v.pos[0] > 2;
        return false;
      });
      const chosen = (v.candidates || []).find((c) => c.deg === v.deg && c.elev === v.elev);
      console.log(`  ${cs.name}: pos=[${v.pos.join(', ')}] deg=${v.deg} elev=${v.elev} blocked=${chosen && chosen.blocked} depth=${chosen && chosen.depth}`);
      ok(okOut, `${cs.name}: 从近的一侧（少穿一层）看`);
      ok(chosen && chosen.depth <= 1.3, `${cs.name}: 穿过层数 ≤ 1.3 (depth=${chosen && chosen.depth})`);
    }

    // ============ B. 真实对局：z=0 面底横线四连 → 镜头应在 −z 外侧 ============
    console.log('\nB) 真实对局：z=0 面上横线四连的取景');
    async function clickCol(x, z) {
      const pt = await ev(page, `window.__scf.findColumnPoint(${x},${z})`);
      if (!pt) throw new Error('找不到可点柱 ' + x + ',' + z);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 0 });
    }
    async function botMove(x, z) { bot.send(JSON.stringify({ type: 'move', x, z })); }
    async function waitCount(n) { await waitFor(() => ev(page, `window.__scf.getState().moveCount === ${n}`), 'moveCount ' + n, 15000); }

    await clickCol(0, 0); await waitCount(1);
    await botMove(0, 1); await waitCount(2);
    await clickCol(1, 0); await waitCount(3);
    await botMove(1, 1); await waitCount(4);
    await clickCol(2, 0); await waitCount(5);
    await botMove(2, 1); await waitCount(6);
    await clickCol(3, 0);
    await waitFor(() => ev(page, "window.__scf.getState().status === 'over'"), 'over', 15000);
    await sleep(200);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === true'), 'tween start', 10000).catch(() => {});
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'tween done', 20000);
    await sleep(400);
    const st = await ev(page, 'window.__scf.getState()');
    ok(st.winner === 0 && st.winLine.length === 4, '白方 z=0 面底横线四连获胜');
    const cam = await ev(page, 'window.__scf.getCamera()');
    console.log('  camera after win:', JSON.stringify(cam.pos), 'target', JSON.stringify(cam.target));
    ok(cam.pos[2] < -3.225 - 2, `z=0 面获胜 → 镜头转到 −z 外侧 (cam.z=${cam.pos[2].toFixed(2)})`);
    // 用带真实棋子的棋盘再算一次：应仍在外侧且不遮挡
    const v2 = await ev(page, `window.__scf.debugWinView(${JSON.stringify(st.winLine)})`);
    const ch2 = (v2.candidates || []).find((c) => c.deg === v2.deg && c.elev === v2.elev);
    ok(ch2 && ch2.blocked === 0, `真实棋盘上的取景：4 颗棋都没被挡 (blocked=${ch2 && ch2.blocked})`);

    fs.mkdirSync(path.join(__dirname, 'shots-visual'), { recursive: true });
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(__dirname, 'shots-visual', 'winview-z0.png'), Buffer.from(data, 'base64'));
    console.log('  📸 winview-z0.png');

    // ============ C. 真实对局：中间层 z=1 的横线四连 → 应从 −z（只穿 z=0 一层）看 ============
    console.log('\nC) 真实对局：中层 z=1 的 y=1 横线四连取景');
    bot.close();
    {
      const loaded2 = page.waitEvent('Page.loadEventFired');
      await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
      await loaded2;
    }
    await waitFor(() => ev(page, '!!window.__scf'), 'scf reload', 60000);
    await sleep(800);
    await ev(page, `document.getElementById('input-name').value='取景测试'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait2');
    const code2 = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code: code2, name: '对手' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game2');
    await sleep(1000);

    // 走成 y=1, z=1 中层横线四连（白：x=0..3 的 y=1 格）
    const seq = [
      ['p', 0, 0], ['b', 0, 2],
      ['p', 0, 1], ['b', 1, 1],
      ['p', 2, 1], ['b', 3, 1],
      ['p', 0, 1], ['b', 0, 2],
      ['p', 1, 1], ['b', 1, 2],
      ['p', 2, 1], ['b', 2, 2],
      ['p', 3, 1],
    ];
    let mc = 0;
    for (const [who, x, z] of seq) {
      mc++;
      if (who === 'p') await clickCol(x, z);
      else bot.send(JSON.stringify({ type: 'move', x, z }));
      await waitCount(mc);
    }
    await waitFor(() => ev(page, "window.__scf.getState().status === 'over'"), 'over2', 15000);
    await sleep(200);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === true'), 'tween start2', 10000).catch(() => {});
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'tween done2', 20000);
    await sleep(400);
    const st2 = await ev(page, 'window.__scf.getState()');
    ok(st2.winner === 0 && st2.winLine.length === 4, '白方中层 z=1 横线四连获胜');
    console.log('  winLine:', JSON.stringify(st2.winLine));
    const cam2 = await ev(page, 'window.__scf.getCamera()');
    console.log('  camera after mid win:', JSON.stringify(cam2.pos));
    ok(cam2.pos[2] < -1.075 - 2, `z=1 中层横线 → 从 −z 侧（只穿 z=0 一层）看 (cam.z=${cam2.pos[2].toFixed(2)})`);
    const v3 = await ev(page, `window.__scf.debugWinView(${JSON.stringify(st2.winLine)})`);
    const ch3 = (v3.candidates || []).find((c) => c.deg === v3.deg && c.elev === v3.elev);
    console.log('  chosen:', JSON.stringify({ deg: v3.deg, elev: v3.elev, blocked: ch3 && ch3.blocked, depth: ch3 && ch3.depth, align: ch3 && ch3.align }));
    ok(ch3 && ch3.blocked === 0, `中层取景：4 颗棋都没被挡 (blocked=${ch3 && ch3.blocked})`);
    ok(ch3 && ch3.depth <= 1.05, `中层取景：只穿过 1 层柱子 (depth=${ch3 && ch3.depth})`);
    const { data: d3 } = await page.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(__dirname, 'shots-visual', 'winview-mid.png'), Buffer.from(d3, 'base64'));
    console.log('  📸 winview-mid.png');

    console.log(`\n获胜取景方向测试全部通过（${passed} 项）`);
    bot.close();
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
