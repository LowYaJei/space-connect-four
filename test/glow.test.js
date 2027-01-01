'use strict';

/**
 * 获胜发光颜色测试： node test/glow.test.js
 *   - 棕色棋子获胜：4 枚获胜棕子保持「暖棕色」闪烁（emissive 0xa8541c，不是金色 0xffc247），连线 0xd98a3a
 *   - 白色棋子获胜：维持原来的金色发光（emissive 0xffc247，连线 0xffd470）——没被改坏
 *   - 两种情况下 emissiveIntensity 都在脉冲（闪烁）
 *   - 截图：test/shots-visual/glow-brown.png / glow-white.png
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8149;
const CDP_PORT = 9353;
const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'shots-visual');
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GOLD = 0xffc247;        // 白方发光
const BROWN_GLOW = 0x8a4b22;  // 棕方发光（与木色同棕）
const GOLD_LINE = 0xffd470;
const BROWN_LINE = 0xd98a3a;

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
      if (msg.id) { const p = this.pending.get(msg.id); if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message + ' @ ' + (p.method || '?'))) : p.resolve(msg.result); } }
      else if (msg.method) for (const l of this.listeners.slice()) l(msg);
    });
  }
  async open() { await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); }); return this; }
  send(method, params = {}) { const id = this.nextId++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject, method }); this.ws.send(JSON.stringify({ id, method, params })); }); }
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-glow-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
  let bot = null;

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
    await sleep(900);

    async function shot(name) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(data, 'base64'));
      console.log('  📸', name + '.png');
    }
    async function clickAt(x, y) {
      x = Math.round(x); y = Math.round(y);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
    let mv = 0;
    async function waitMoves(n, label) {
      await waitFor(() => ev(page, `window.__scf.getState().moveCount === ${n}`), label + ' #' + n);
      await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), label + ' settle #' + n, 25000);
      await sleep(120);
      mv = n;
    }
    async function whiteClick(pt, label) { await clickAt(pt.px, pt.py); await waitMoves(mv + 1, label); }
    async function botMove(bc, label) { bot.send(JSON.stringify({ type: 'move', x: bc.x, z: bc.z })); await waitMoves(mv + 1, label); }

    // 建房（白方 = 页面玩家） + 机器人（棕方）
    await ev(page, `document.getElementById('input-name').value='发光测试'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '棕方' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game');
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'start tween', 12000);
    await sleep(400);

    async function findWhiteColumn() {
      return ev(page, `(() => { for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) return { x, z, px: p.x, py: p.y }; } return null; })()`);
    }

    // ================= 1) 棕色获胜 =================
    console.log('\n1) 棕方竖直四连获胜 → 保持棕色闪烁');
    const wpick = await findWhiteColumn();
    ok(!!wpick, '找到白方可点的柱子：' + (wpick && wpick.x + ',' + wpick.z));
    console.log('   wpick:', JSON.stringify(wpick));
    const wcol = { x: wpick.x, z: wpick.z };
    // 机器人（棕）叠在另一根柱子
    const bcol = [0, 1, 2, 3].map((x) => ({ x, z: 3 })).find((c) => c.x !== wcol.x || c.z !== wcol.z);
    console.log('   白方柱:', JSON.stringify(wcol), ' 棕方柱:', JSON.stringify(bcol));

    await whiteClick(wpick, 'W1');
    await botMove(bcol, 'B1');
    await whiteClick(wpick, 'W2');
    await botMove(bcol, 'B2');
    await whiteClick(wpick, 'W3');
    await botMove(bcol, 'B3');
    // 白方第 4 手换一根可点的柱子（不提前竖直四连，让棕方先连成 4）
    const altPt = await ev(page, `(() => { for (let x=0;x<4;x++) for (let z=0;z<4;z++) { if (x===${wcol.x} && z===${wcol.z}) continue; const p=window.__scf.findColumnPoint(x,z); if (p) return { x, z, px: p.x, py: p.y }; } return null; })()`);
    ok(!!altPt, '找到白方第 4 手可点的另一根柱子：' + (altPt && altPt.x + ',' + altPt.z));
    await whiteClick(altPt, 'W4');
    await botMove(bcol, 'B4');

    await waitFor(() => ev(page, "window.__scf.getState().status === 'over'"), 'brown win over', 20000);
    let st = await ev(page, 'window.__scf.getState()');
    ok(st.winner === 1, '棕方（机器人）获胜，winner=1');
    ok(st.winLine.every(([x, , z]) => x === bcol.x && z === bcol.z), '获胜线是棕方那根柱子的 4 层');
    await waitFor(() => ev(page, "!document.getElementById('result').classList.contains('hidden')"), 'brown result panel', 15000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'brown win tween', 20000);
    await sleep(500);

    let g = await ev(page, 'window.__scf.getDebug().winGlow');
    console.log('   brown winGlow:', JSON.stringify(g));
    ok(g && g.winner === 1 && g.brownWin === true, 'winGlow 记录棕方获胜');
    ok(g.count === 4, '是 4 枚获胜棋子发光');
    ok(g.glowHex === BROWN_GLOW, `棕方发光色 0x${g.glowHex.toString(16)} === 暖棕 0x${BROWN_GLOW.toString(16)}`);
    ok(g.glowHex !== GOLD, '棕方发光色不是白色用的金色 0xffc247');
    ok(g.emissiveHex.length === 4 && g.emissiveHex.every((h) => h === BROWN_GLOW), '4 枚棕子 emissive 全部是暖棕色');
    ok(g.lineHex === BROWN_LINE, `棕方连线是棕金色 0x${g.lineHex.toString(16)}`);
    ok(g.lineHex !== GOLD_LINE, '棕方连线不是白色用的金线 0xffd470');

    // 脉冲：隔 300ms 采几次，强度要有变化
    const smp = [];
    for (let i = 0; i < 5; i++) { smp.push((await ev(page, 'window.__scf.getDebug().winGlow.intensity'))[0]); await sleep(220); }
    console.log('   棕方脉冲强度采样:', smp.join(' → '));
    ok(Math.max(...smp) - Math.min(...smp) > 0.08, '棕色发光在脉冲（emissiveIntensity 有高有低）');
    ok(Math.max(...smp) <= 1.1, '棕方峰值强度受控（≤1.1：只微微亮起，保持棕色不发白/发金）');
    ok(Math.min(...smp) < 0.5, '棕方谷值较暗（回到接近原本的棕色）');
    await waitFor(() => ev(page, 'window.__scf.getDebug().winGlow.intensity[0] > 0.75'), 'brown bright frame', 4000);
    await shot('glow-brown');

    // ================= 2) 白色获胜（再来一局后） =================
    console.log('\n2) 再来一局 → 白方竖直四连获胜 → 维持原来的金色');
    await ev(page, `document.getElementById('btn-rematch').click()`);
    await waitFor(() => ev(page, "window.__scf.getState().status === 'playing' && window.__scf.getState().moveCount === 0"), 'rematch playing');
    await waitFor(() => ev(page, 'window.__scf.getDebug().rematchFx === null'), 'rematch flight done', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'rematch tween', 12000);
    await sleep(300);
    mv = 0;
    st = await ev(page, 'window.__scf.getState()');
    ok(st.starter === 1 && st.turn === 1, '再来一局后换先：棕方先手');

    const wpick2 = await findWhiteColumn();
    ok(!!wpick2, '重新找到白方可点的柱子');
    const wcol2 = { x: wpick2.x, z: wpick2.z };
    // 棕方 4 手摆一个 2×2 小方块（4 子不共线，不会赢）—— 选一个不碰 white 柱的 2×2 块
    let block = null;
    for (let bx = 0; bx < 3 && !block; bx++) for (let bz = 0; bz < 3 && !block; bz++) {
      const cells = [{ x: bx, z: bz }, { x: bx + 1, z: bz }, { x: bx + 1, z: bz + 1 }, { x: bx, z: bz + 1 }];
      if (cells.some((c) => c.x === wcol2.x && c.z === wcol2.z)) continue;
      block = cells;
    }
    ok(!!block, '找到一个不含白方柱的 2×2 棕方落子块');
    console.log('   白方柱:', JSON.stringify(wcol2), ' 棕方块:', JSON.stringify(block));

    await botMove(block[0], 'bB1');
    await whiteClick(wpick2, 'wW1');
    await botMove(block[1], 'bB2');
    await whiteClick(wpick2, 'wW2');
    await botMove(block[2], 'bB3');
    await whiteClick(wpick2, 'wW3');
    await botMove(block[3], 'bB4');
    await whiteClick(wpick2, 'wW4');

    await waitFor(() => ev(page, "window.__scf.getState().status === 'over'"), 'white win over', 20000);
    st = await ev(page, 'window.__scf.getState()');
    ok(st.winner === 0, '白方获胜，winner=0');
    await waitFor(() => ev(page, "!document.getElementById('result').classList.contains('hidden')"), 'white result panel', 15000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'white win tween', 20000);
    await sleep(500);

    g = await ev(page, 'window.__scf.getDebug().winGlow');
    console.log('   white winGlow:', JSON.stringify(g));
    ok(g && g.winner === 0 && g.brownWin === false, 'winGlow 记录白方获胜');
    ok(g.glowHex === GOLD, '白方仍是原来的金色 0xffc247（未改动）');
    ok(g.emissiveHex.every((h) => h === GOLD), '4 枚白子 emissive 仍是金色');
    ok(g.lineHex === GOLD_LINE, '白方连线仍是金色 0xffd470');
    const sw = [];
    for (let i = 0; i < 8; i++) { sw.push((await ev(page, 'window.__scf.getDebug().winGlow.intensity'))[0]); await sleep(220); }
    console.log('   白方脉冲强度采样:', sw.join(' → '));
    ok(Math.max(...sw) - Math.min(...sw) > 0.08, '白色发光也在脉冲');
    ok(Math.max(...sw) > 1.8, '白方维持原来的高亮脉冲（峰值 > 1.8）');
    await waitFor(() => ev(page, 'window.__scf.getDebug().winGlow.intensity[0] > 1.6'), 'white bright frame', 4000);
    await shot('glow-white');

    console.log(`\n获胜发光颜色测试全部通过（${passed} 项）`);
  } finally {
    try { if (bot) bot.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
