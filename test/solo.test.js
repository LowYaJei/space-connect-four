'use strict';

/**
 * 人机对战（solo）测试： node test/solo.test.js
 *  A. WS 协议：solo 建房 → 玩家(白)先手 → 电脑自动应手 → 回合交替 → 房间状态
 *  B. 浏览器：首页点「人机对战」→ 进入对局 → 玩家点柱子落子 → 电脑自动回一手
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8141;
const CDP_PORT = 9349;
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

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-solo-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  let chrome = null;

  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');

    // ================= A. WS 协议 =================
    console.log('\nA) WS：solo 建房 → 玩家落子 → 电脑应手');
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const msgs = [];
    ws.on('message', (d) => { try { msgs.push(JSON.parse(d.toString())); } catch { /* ignore */ } });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });

    ws.send(JSON.stringify({ type: 'solo', name: '棋手' }));
    await waitFor(() => msgs.some((m) => m.type === 'state' && m.status === 'playing'), 'solo state', 6000);
    const lastState = () => msgs.filter((m) => m.type === 'state').slice(-1)[0];
    let st = lastState();
    ok(msgs.some((m) => m.type === 'assigned' && m.playerIndex === 0), 'solo → assigned 玩家为 0 号（白）');
    ok(st.solo === true, 'state.solo = true');
    ok(st.players.length === 2 && st.players[1].name === '电脑', '房间 = 玩家 + 电脑');
    ok(st.turn === 0 && st.moveCount === 0 && st.status === 'playing', '玩家先手，直接进入 playing');

    // 玩家（白）落一子 → 电脑应一手
    ws.send(JSON.stringify({ type: 'move', x: 1, z: 1 }));
    await waitFor(() => lastState().moveCount === 1, 'human move', 4000);
    ok(lastState().turn === 1, '玩家落子后轮到电脑 (turn 1)');
    const t0 = Date.now();
    await waitFor(() => lastState().moveCount === 2, 'ai reply', 8000);
    st = lastState();
    ok(st.turn === 0, '电脑落子后回到玩家回合');
    ok(st.board.filter((v) => v === 1).length === 1 && st.board.filter((v) => v === 2).length === 1, '棋盘上 1 白 1 棕');
    ok(st.lastMove && st.lastMove.player === 1, 'lastMove 是电脑（player 1）');
    const elapsed = Date.now() - t0;
    ok(elapsed >= 1200 && elapsed < 6000, `电脑思考 ${elapsed}ms 才落子（1.45~2.8s 延迟 + 搜索，不是秒下）`);

    // 未结束时 rematch → error
    ws.send(JSON.stringify({ type: 'rematch' }));
    await waitFor(() => msgs.some((m) => m.type === 'error' && /还没有结束/.test(m.message || '')), 'rematch error', 3000);
    ok(true, '未结束时点「再来一局」→ error（不会崩）');

    // 别人不能加入人机房间
    const ws2 = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const m2 = [];
    ws2.on('message', (d) => { try { m2.push(JSON.parse(d.toString())); } catch { /* ignore */ } });
    await new Promise((res, rej) => { ws2.once('open', res); ws2.once('error', rej); });
    ws2.send(JSON.stringify({ type: 'join', code: st.code, name: '路人' }));
    await waitFor(() => m2.some((m) => m.type === 'error'), 'join solo error', 3000);
    ok(true, '人机房间不能再被其他人加入（已开局）');
    ws2.close();

    // 玩家再落一手 → 电脑再应一手
    const before = lastState().moveCount;
    // 找一根没满的柱（用合法列）
    const cols = [];
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) cols.push({ x, z });
    for (const c of cols) {
      const idx = c.x + 4 * c.z; // 底部格
      if (lastState().board[idx] === 0) { ws.send(JSON.stringify({ type: 'move', x: c.x, z: c.z })); break; }
    }
    await waitFor(() => lastState().moveCount === before + 1, 'human move 2', 4000);
    await waitFor(() => lastState().moveCount === before + 2, 'ai reply 2', 8000);
    ok(lastState().turn === 0 && lastState().moveCount === before + 2, '第二回合：玩家落子 → 电脑也应手');
    ws.close();

    // ================= B. 浏览器 =================
    console.log('\nB) 浏览器：首页「人机对战」→ 点柱落子 → 电脑回一手');
    chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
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

    ok(await ev(page, "!!document.getElementById('btn-solo') && !document.getElementById('btn-solo').classList.contains('hidden')"), '首页有「人机对战」按钮');
    await ev(page, `document.getElementById('input-name').value='人机测试'; document.getElementById('btn-solo').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'solo game screen', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'tween done', 6000);
    await sleep(250);
    const stB = await ev(page, 'window.__scf.getState()');
    ok(stB.solo === true && stB.players[1].name === '电脑' && stB.turn === 0, '点「人机对战」→ 直接进入对局（对手：电脑）');
    ok((await ev(page, 'window.__scf.getMyIndex()')) === 0, '玩家执白先手');

    // 玩家点击一根柱子 → 落子 → 电脑自动回一手
    const pt = await ev(page, 'window.__scf.findColumnPoint(1,1)');
    ok(!!pt, '找到可点的柱子 (1,1)');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 0 });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'click move', 6000);
    ok((await ev(page, 'window.__scf.getState().lastMove.player')) === 0, '玩家点击落子成功（player 0）');
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 2'), 'ai reply browser', 8000);
    const st2 = await ev(page, 'window.__scf.getState()');
    ok(st2.lastMove.player === 1 && st2.turn === 0, '电脑自动回了一手（player 1），又轮到玩家');
    await sleep(500);
    fs.mkdirSync(path.join(__dirname, 'shots-visual'), { recursive: true });
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(__dirname, 'shots-visual', 'solo-game.png'), Buffer.from(data, 'base64'));
    console.log('  📸 solo-game.png');

    console.log(`\n人机对战测试全部通过（${passed} 项）`);
  } finally {
    try { if (chrome) chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
