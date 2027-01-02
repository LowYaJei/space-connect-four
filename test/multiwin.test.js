'use strict';

/**
 * 「一手连成多条四连」测试： node test/multiwin.test.js
 *   - findWinLines：一手同时连成 2 条（真实对局）/ 3 条（合成棋盘）都要全部返回
 *   - 真实对局「双四连」：白方最后落在 (1,1) 同时连成
 *       · y=0,z=1 的横线： (0,0,1)-(1,0,1)-(2,0,1)-(3,0,1)
 *       · y=0 的面对角线： (0,0,0)-(1,0,1)-(2,0,2)-(3,0,3)
 *   - 断言：
 *       · state.winLines 两条、winLine 仍是第一条（兼容）
 *       · 两条线都亮：winGlow.lineCount=2、两条 lineHexes、7 枚棋子（并集）都金色发光
 *       · 取景按多条线算：winViewInfo.blocked=0 / outOfFrame=0；镜头到位后
 *         两条线所有棋子的屏幕坐标都在画面内（cellScreen）
 *   - 截图 test/shots-visual/multiwin.png
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');
const { CELLS, WHITE, idx, lowestEmpty, findWinLines, findWinLine, LINES } = require('../game-logic');

const PORT = 8165;
const CDP_PORT = 9368;
const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'shots-visual');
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

// 双四连走法（列坐标 [x,z]）
const W_COLS = [[0, 1], [2, 1], [3, 1], [0, 0], [2, 2], [3, 3], [1, 1]];
const B_COLS = [[1, 0], [1, 2], [1, 3], [0, 3], [3, 0], [0, 2]];

async function main() {
  console.log('A) game-logic.findWinLines：多线返回全部');
  {
    // 合成 3 线棋盘：(0,0,0) 同时完成 z=0 行、x=0 行、y=0 主对角线
    const c = new Uint8Array(CELLS);
    const put = (x, y, z) => { c[idx(x, y, z)] = WHITE; };
    for (const [x, z] of [[1, 0], [2, 0], [3, 0], [0, 0], [0, 1], [0, 2], [0, 3], [1, 1], [2, 2], [3, 3]]) put(x, 0, z);
    const wl = findWinLines(c);
    ok(wl.length === 3, `合成棋盘：findWinLines 返回 3 条（实际 ${wl.length}）`);
    ok(wl.every((w) => w.player === WHITE), '3 条都属于白方');
    ok(findWinLine(c) && findWinLine(c).line === wl[0].line, 'findWinLine 仍返回第一条（兼容旧调用）');
    // 单线时仍然是 1 条
    const d = new Uint8Array(CELLS);
    for (const [x, z] of [[0, 0], [1, 0], [2, 0], [3, 0]]) d[idx(x, 0, z)] = WHITE;
    ok(findWinLines(d).length === 1, '单线棋盘：findWinLines 返回 1 条');
    // 真实对局走法：最后一步前没有赢家，落 (1,1) 后恰好 2 条
    const b = new Uint8Array(CELLS);
    let winsBefore = 0;
    for (let i = 0; i < 7; i++) {
      const [x, z] = W_COLS[i];
      const y = lowestEmpty(b, x, z);
      b[idx(x, y, z)] = WHITE;
      if (i < 6) {
        const [bx, bz] = B_COLS[i];
        const by = lowestEmpty(b, bx, bz);
        b[idx(bx, by, bz)] = 2;
        winsBefore += findWinLines(b).length;
      } else {
        const end = findWinLines(b);
        console.log('   最后一步前的累计赢线数:', winsBefore, '→ 落 (1,1) 后:', end.length);
        ok(winsBefore === 0, '最后一步之前双方都没有成线');
        ok(end.length === 2, `落 (1,1) 后白方同时成 2 条线（实际 ${end.length}）`);
        ok(end[0].line.some((c2) => c2.join() === '1,0,1') && end[1].line.some((c2) => c2.join() === '1,0,1'), '两条线都经过最后落下的 (1,0,1)');
      }
    }
  }

  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-multiwin-'));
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
    await sleep(700);

    const dbg = () => ev(page, 'window.__scf.getDebug()');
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
      await sleep(110);
      mv = n;
    }
    async function clickCol(x, z, label) {
      const pt = await ev(page, `window.__scf.findColumnPoint(${x},${z})`);
      if (!pt) throw new Error('column not clickable: ' + x + ',' + z);
      await clickAt(pt.x, pt.y);
      await waitMoves(mv + 1, label);
    }
    async function botMove(x, z, label) {
      bot.send(JSON.stringify({ type: 'move', x, z }));
      await waitMoves(mv + 1, label);
    }

    // ---------- 开局 ----------
    console.log('\nB) 真实对局：白方最后一步同时连成 2 条四连');
    await ev(page, "document.getElementById('input-name').value='双四连测试'");
    await ev(page, "document.getElementById('btn-create').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait', 8000);
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '棕方' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game', 10000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'start tween', 12000);
    await sleep(250);

    for (let i = 0; i < 6; i++) {
      await clickCol(W_COLS[i][0], W_COLS[i][1], 'W' + (i + 1));
      await botMove(B_COLS[i][0], B_COLS[i][1], 'B' + (i + 1));
    }
    await clickCol(W_COLS[6][0], W_COLS[6][1], 'W7');
    await waitFor(() => ev(page, 'window.__scf.getState().status === "over"'), 'over', 8000);
    const st = await ev(page, 'window.__scf.getState()');
    ok(st.winner === 0, '白方获胜（winner=0）');
    ok(Array.isArray(st.winLines) && st.winLines.length === 2, `state.winLines 有 2 条（实际 ${st.winLines && st.winLines.length}）`);
    ok(JSON.stringify(st.winLine) === JSON.stringify(st.winLines[0]), 'state.winLine 仍等于第一条（兼容旧字段）');
    // 用 game-logic 独立验证 state.board 确实有 2 条白方赢线
    const fromBoard = [];
    for (const line of LINES) {
      if (line.every(([x, y, z]) => st.board[idx(x, y, z)] === 1)) fromBoard.push(line);
    }
    ok(fromBoard.length === 2, `state.board 里确实有 2 条白方成线（独立扫描 ${fromBoard.length} 条）`);
    ok(JSON.stringify(fromBoard) === JSON.stringify(st.winLines), 'state.winLines 与独立扫描结果一致');

    await waitFor(() => ev(page, 'window.__scf.getDebug().resultHidden === false'), 'result shown', 8000);
    const sub = await ev(page, "document.getElementById('result-sub').textContent");
    console.log('   结算副标题:', sub);
    ok(/2\s*条/.test(sub) && sub.includes('四连'), '结算副标题说明「一手连成 2 条四子线」');
    await sleep(200);
    let d = await dbg();
    const g = d.winGlow;
    console.log('   winGlow:', JSON.stringify({ lineCount: g && g.lineCount, lineHexes: g && g.lineHexes, count: g && g.count, glow: g && g.glowHex, lineHex: g && g.lineHex }));
    ok(!!g && g.lineCount === 2, `winGlow.lineCount = 2（实际 ${g && g.lineCount}）`);
    ok(Array.isArray(g.lineHexes) && g.lineHexes.length === 2 && g.lineHexes.every((h) => h === 0xffd470), '两条发光连线都画了（lineHexes 两条金色 0xffd470）');
    ok(g.lineHex === 0xffd470, 'lineHex（第一条）仍是金色');
    ok(g.count === 7, `棋子并集 7 枚都亮起（两条线共享 (1,0,1) → 4+4−1=7，实际 ${g.count}）`);
    ok(g.emissiveHex.length === 7 && g.emissiveHex.every((h) => h === 0xffc247), '7 枚棋子的 emissive 全是金色 0xffc247（不是只亮 4 枚）');
    ok(g.intensity.every((v) => v > 0.2), `7 枚都在脉冲发光（intensity min ${Math.min(...g.intensity)}）`);
    // 脉冲：隔一会儿强度有变化
    const int1 = g.intensity[0];
    await sleep(260);
    const int2 = (await dbg()).winGlow.intensity[0];
    ok(Math.abs(int2 - int1) > 0.05, `发光在脉冲（${int1} → ${int2}）`);
    // 取景信息：按多条线算的
    const vi = d.winViewInfo;
    console.log('   winViewInfo:', JSON.stringify(vi));
    ok(!!vi && vi.lineCount === 2, 'winViewInfo.lineCount = 2');
    ok(vi.blocked === 0, `多条线的取景：所有棋子都没被挡（blocked=${vi.blocked}）`);
    ok(vi.outOfFrame === 0, `多条线的取景：所有棋子都在画面内（outOfFrame=${vi.outOfFrame}）`);

    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'win tween', 15000);
    await sleep(200);
    // 镜头到位后：两条线所有棋子的屏幕坐标都要在画面内
    const cells = [];
    for (const line of st.winLines) for (const [x, y, z] of line) { const k = x + ',' + y + ',' + z; if (!cells.includes(k)) cells.push(k); }
    let inside = 0;
    const ptsInfo = [];
    for (const key of cells) {
      const [x, y, z] = key.split(',').map(Number);
      const sp = await ev(page, `window.__scf.cellScreen(${x},${y},${z})`);
      ptsInfo.push(`${key}→(${Math.round(sp.x)},${Math.round(sp.y)})`);
      if (sp.x >= 40 && sp.x <= 1400 && sp.y >= 40 && sp.y <= 860) inside++;
    }
    console.log('   赢线棋子屏幕坐标:', ptsInfo.join(' '));
    ok(inside === cells.length, `镜头让两条线全部 ${cells.length} 枚棋子都在画面内（${inside}/${cells.length}）`);
    const cam = await ev(page, 'window.__scf.getCamera()');
    ok(Array.isArray(vi.pos) && vi.pos.length === 3, 'winViewInfo 记录了多线取景的机位 pos');
    const camErr = Math.hypot(cam.pos[0] - vi.pos[0], cam.pos[1] - vi.pos[1], cam.pos[2] - vi.pos[2]);
    ok(camErr < 0.08, `镜头到位：相机位置 = 多线取景选的机位（误差 ${camErr.toFixed(3)}）`);
    await shot('multiwin');

    console.log(`\n多线四连（双四连）测试全部通过（${passed} 项）`);
  } finally {
    try { if (bot) bot.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
