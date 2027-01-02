'use strict';

/**
 * 再来一局过场测试： node test/rematch.test.js
 *   - 点「再来一局」→ 结算框向下滑出（.leaving + 隐藏）；旧棋子**上层→下层**依次、每枚错峰起飞（层内随机）
 *   - 飞行约 2s：棋子往天上飞（y 增大）、棋盘清空；飞完立刻把视角缓动回初始视角
 *   - 过场中对手/电脑已经落子（新 state 到达）→ 立刻收尾并同步最新棋盘
 *   - 打完第二局（「你输了」）再点一次 → 完整过场结束后可以正常落子
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8159;
const CDP_PORT = 9358;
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

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-rematch-'));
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
    async function clickCol(pt, label) { await clickAt(pt.px, pt.py); await waitMoves(mv + 1, label); }
    async function botMove(x, z, label) { bot.send(JSON.stringify({ type: 'move', x, z })); await waitMoves(mv + 1, label); }
    async function waitCameraAtDefault(label) {
      await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), label + ' camera tween', 6000);
      const c = await ev(page, 'window.__scf.getCamera()');
      const d = await ev(page, 'window.__scf.getDefaultCamera()');
      const err = Math.hypot(c.pos[0] - d.pos[0], c.pos[1] - d.pos[1], c.pos[2] - d.pos[2]) + Math.hypot(c.target[0] - d.target[0], c.target[1] - d.target[1], c.target[2] - d.target[2]);
      return { c, d, err };
    }

    // ---------- 开局 ----------
    await ev(page, "document.getElementById('input-name').value='再来一局测试'");
    await ev(page, "document.getElementById('btn-create').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait screen', 8000);
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '棕方' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game screen', 10000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'start tween', 12000);
    await sleep(250);
    const cols = await ev(page, `(() => { const o=[]; for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) o.push({x,z,px:p.x,py:p.y}); } return o; })()`);
    ok(cols.length >= 4, `找到 ${cols.length} 根可点柱子`);
    const wcol = cols[0];
    const bcol = cols.find((c) => !(c.x === wcol.x && c.z === wcol.z));
    const wpt = { px: wcol.px, py: wcol.py };

    // ---------- 第一局：白方（房主）竖着叠 4 子获胜 ----------
    console.log('\nA) 第一局：白方四连 → 结算框「你赢了！」');
    await clickCol(wpt, 'W1');
    await botMove(bcol.x, bcol.z, 'B1');
    await clickCol(wpt, 'W2');
    await botMove(bcol.x, bcol.z, 'B2');
    await clickCol(wpt, 'W3');
    await botMove(bcol.x, bcol.z, 'B3');
    await clickCol(wpt, 'W4');
    await waitFor(() => ev(page, 'window.__scf.getState().status === "over" && window.__scf.getState().winner === 0'), 'over1', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().resultHidden === false'), 'result shown', 8000);
    const tResult = Date.now();
    ok(await ev(page, "document.getElementById('result-title').textContent") === '你赢了！', '结算框显示「你赢了！」');
    const wp = await ev(page, 'window.__scf.getDebug().winPerf');
    console.log('   winPerf（结算取景耗时 ms）:', JSON.stringify(wp));
    ok(!!wp && wp.view <= 5, `获胜取景已在下落期间预计算 → 弹结算那帧 view 耗时 ${wp ? wp.view : '?'}ms（≤5ms）`);
    ok(!!wp && wp.total <= 15, `弹「你赢了」那一帧 JS 总耗时 ${wp ? wp.total : '?'}ms（≤15ms，不掉帧）`);

    // 获胜取景运镜：慢两倍（1500→3000ms）+ 由快变慢（ease-out）—— 采样相机位置看逐段位移
    const winCamSeq = [];
    for (let i = 0; i < 10; i++) { winCamSeq.push((await ev(page, 'window.__scf.getCamera()')).pos); await sleep(200); }
    const winInc = [];
    for (let i = 1; i < winCamSeq.length; i++) winInc.push(Math.hypot(winCamSeq[i][0] - winCamSeq[i - 1][0], winCamSeq[i][1] - winCamSeq[i - 1][1], winCamSeq[i][2] - winCamSeq[i - 1][2]));
    const winHead = (winInc[0] + winInc[1] + winInc[2]) / 3;
    const winTail = (winInc[winInc.length - 3] + winInc[winInc.length - 2] + winInc[winInc.length - 1]) / 3;
    console.log('   获胜取景相机逐段位移:', winInc.map((v) => +v.toFixed(2)).join(' → '));
    ok(winHead > winTail * 2, `获胜取景「由快变慢」：开头每段 ${winHead.toFixed(2)} ≫ 结尾 ${winTail.toFixed(2)}`);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'win tween finish', 8000);
    const winTweenMs = Date.now() - tResult;
    console.log('   获胜取景缓动时长（≈3000ms）:', winTweenMs + 'ms');
    ok(winTweenMs >= 2700 && winTweenMs <= 3900, `获胜取景动画慢两倍（≈3000ms，实测 ${winTweenMs}ms）`);
    let cam = await ev(page, 'window.__scf.getCamera()');
    const def0 = await ev(page, 'window.__scf.getDefaultCamera()');
    const distToDefault = Math.hypot(cam.pos[0] - def0.pos[0], cam.pos[1] - def0.pos[1], cam.pos[2] - def0.pos[2]);
    ok(distToDefault > 1, `获胜取景时镜头不在初始视角（离初始 ${distToDefault.toFixed(2)}）`);

    // ================= 再来一局 #1：过场中客人立刻落子 → 新 state 先挂起，等飞完+镜头归位才应用 =================
    console.log('\nB) 再来一局 #1：过场中客人立刻落子 → 新 state 先挂起，等飞完 + 镜头归位才应用');
    const topBefore = await ev(page, "Math.round(document.querySelector('.result-card').getBoundingClientRect().top)");
    await ev(page, "document.getElementById('btn-rematch').click()");
    await waitFor(() => ev(page, 'window.__scf.getState() && window.__scf.getState().moveCount === 0 && window.__scf.getState().status === "playing"'), 'rematch1 state', 6000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().rematchFx !== null'), 'rematch1 fx', 2000);
    let d = await dbg();
    ok(d.rematchFx.count === 7, `过场开始：7 枚旧棋子进入飞行（实际 ${d.rematchFx.count}）`);
    ok(d.resultLeaving === true, '结算框加了 .leaving（正在向下滑出）');
    ok(d.rematchGate === true, '过场进行中：rematchGate=true（新 state 会先挂起）');
    await sleep(110);
    const topDuring = await ev(page, "Math.round(document.querySelector('.result-card').getBoundingClientRect().top)");
    ok(topDuring > topBefore, `结算框在向下滑（top ${topBefore} → ${topDuring}）`);
    ok((await ev(page, 'window.__scf.getState().turn === 1')) === true, '换先后手：新一局轮到客人（棕）先手（turn=1）');
    // 客人在过场中立刻落子（过场才 ~0.2s）
    const BC = { x: 3, z: 3 };
    bot.send(JSON.stringify({ type: 'move', x: BC.x, z: BC.z }));
    await sleep(160);
    d = await dbg();
    ok(d.rematchFx !== null, '新 state 到了但过场还在继续（不打断动画）');
    ok(d.rematchDeferred !== null && d.rematchDeferred.moveCount === 1, '新 state 被挂起（rematchDeferred.moveCount=1）');
    ok(await ev(page, 'window.__scf.getState().moveCount === 0'), '挂起期间客户端 state 仍是新一局初始（moveCount=0，还没落子）');
    ok(d.pieceCount === 7, '棋子仍是 7 枚（没被提前清盘）');
    // 等过场彻底结束（飞完 + 镜头归位）→ 挂起的 state 才应用
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'deferred applied', 6000);
    d = await dbg();
    ok(d.rematchFx === null && d.rematchGate === false, '过场彻底结束（rematchFx=null、rematchGate=false）');
    ok(d.cameraTween === false, '镜头归位完成后才应用新 state（cameraTween=false）');
    ok(d.rematchDeferred === null, '挂起的 state 已应用并清空（rematchDeferred=null）');
    ok(d.pieceCount === 1, `棋盘同步：只有客人刚落的 1 枚棋子（pieceCount=${d.pieceCount}）`);
    ok(d.resultHidden === true && d.resultLeaving === false, '结算框已隐藏、.leaving 清理');
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'early piece settled', 12000);
    mv = 1;
    ok(await ev(page, 'window.__scf.getState().turn === 0'), '落稳后轮到房主（turn=0）');
    let camDef = await waitCameraAtDefault('deferred');
    ok(camDef.err < 0.08, `镜头已转回初始视角（误差 ${camDef.err.toFixed(4)}）`);
    ok(await ev(page, "document.getElementById('btn-rematch').textContent === '再来一局'"), '「再来一局」按钮文字已复位');

    // ---------- 第二局：棕方（客人）竖着叠 4 子 → 「你输了」 ----------
    console.log('\nC) 第二局：棕方四连 → 结算框「你输了」');
    const wcols = cols.filter((c) => !(c.x === BC.x && c.z === BC.z)).slice(0, 3);
    ok(wcols.length === 3, `白方用 3 根别的柱子落子：${wcols.map((c) => c.x + ',' + c.z).join(' / ')}`);
    await clickCol(wcols[0], 'W1');
    await botMove(BC.x, BC.z, 'B2');
    await clickCol(wcols[1], 'W2');
    await botMove(BC.x, BC.z, 'B3');
    await clickCol(wcols[2], 'W3');
    await botMove(BC.x, BC.z, 'B4');
    await waitFor(() => ev(page, 'window.__scf.getState().status === "over" && window.__scf.getState().winner === 1'), 'over2', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().resultHidden === false'), 'result2 shown', 8000);
    ok(await ev(page, "document.getElementById('result-title').textContent") === '你输了', '结算框显示「你输了」');
    await sleep(400);

    // ================= 再来一局 #2：完整过场（整体 ≈2.3s）—— 先镜头（拉远+转全景）→ 棋子由慢到快飞上天 → 视角归位 =================
    console.log('\nD) 再来一局 #2：完整过场（≈2.3s）—— 结算框下滑 → 镜头边缩边转到最远俯视全景 → 棋子由慢到快飞上天 → 视角归位');
    const elevOf = (c) => Math.round(Math.atan2(c.pos[1] - c.target[1], Math.hypot(c.pos[0] - c.target[0], c.pos[2] - c.target[2])) * 1800 / Math.PI) / 10;
    const t0 = Date.now();
    await ev(page, "document.getElementById('btn-rematch').click()");
    await waitFor(() => ev(page, 'window.__scf.getState() && window.__scf.getState().moveCount === 0 && window.__scf.getState().status === "playing"'), 'rematch2 state', 6000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().rematchFx !== null'), 'rematch2 fx', 2000);
    d = await dbg();
    const fx0 = d.rematchFx;
    console.log('   fx0:', JSON.stringify({ count: fx0.count, pre: fx0.pre, total: fx0.total, layers: fx0.layers, delays: fx0.delays }));
    ok(fx0.count === 7, '7 枚旧棋子进入过场');
    ok(d.resultLeaving === true, '结算框 .leaving（向下滑出动画）');
    ok(d.rematchGate === true, '过场期间 rematchGate=true（新 state 会先挂起）');
    ok(await ev(page, 'window.__scf.getState().turn === 0'), '换先后手：新一局轮到房主（白）先手（turn=0）');
    ok(fx0.phase === 'view', `过场先进入「镜头」阶段（phase=${fx0.phase}，pre=${fx0.pre}ms）`);
    ok(d.cameraTween === true, '镜头正在缓动（推远 + 转视角同时进行）');
    const camStart = await ev(page, 'window.__scf.getCamera()');
    const cs0 = d.cameraDist, ce0 = elevOf(camStart);
    await sleep(120);
    d = await dbg();
    const camMid2 = await ev(page, 'window.__scf.getCamera()');
    const cs1 = d.cameraDist, ce1 = elevOf(camMid2);
    console.log(`   镜头阶段采样：dist ${cs0} → ${cs1}，elev ${ce0}° → ${ce1}°`);
    ok(cs1 > cs0 + 1, `同时「缩」：镜头距离在增大（${cs0} → ${cs1}）`);
    ok(ce1 > ce0 + 2, `同时「转」：俯角在增大（${ce0}° → ${ce1}°）`);
    ok(d.rematchFx && d.rematchFx.phase === 'view', '此刻还在镜头阶段');
    ok(d.rematchFx.ys.every((y, i) => Math.abs(y - fx0.ys[i]) < 0.01), '镜头到位前棋子还没起飞（y 未变）');

    // 层序 / 错峰 / 各段时长（fx0 数据）
    let layerOk = true;
    for (let i = 0; i < fx0.layers.length - 1; i++) if (fx0.layers[i] < fx0.layers[i + 1]) layerOk = false;
    ok(layerOk && fx0.layers[0] === 3 && fx0.layers[fx0.layers.length - 1] === 0, `起飞顺序：上层 → 下层（layers=${fx0.layers.join(',')}）`);
    let delayOk = true;
    for (let i = 0; i < fx0.delays.length - 1; i++) if (!(fx0.delays[i] < fx0.delays[i + 1])) delayOk = false;
    ok(delayOk, `每枚棋子错峰起飞、时刻都不同（delays=${fx0.delays.join(',')}）`);
    ok(fx0.total >= 950 && fx0.total <= 1250, `飞行段 ≈ 1.08s（total=${fx0.total}ms）`);
    ok(fx0.pre >= 550 && fx0.pre <= 780, `镜头阶段 ≈ 0.64s（pre=${fx0.pre}ms，慢两倍）`);
    const firstTop = fx0.delays.find((_, i) => fx0.layers[i] === 3);
    const lastBottom = [...fx0.delays].reverse().find((_, i, a) => fx0.layers[fx0.layers.length - 1 - i] === 0);
    ok(firstTop <= fx0.delays[0] && fx0.delays[fx0.layers.length - 1] >= lastBottom && firstTop < fx0.delays[fx0.layers.length - 1], '最上层最先起飞、最下层最后起飞');

    await waitFor(() => ev(page, 'window.__scf.getDebug().rematchFx && window.__scf.getDebug().rematchFx.phase === "flight"'), 'flight phase', 3000);
    await shot('rematch-overview'); // 镜头已到最远全景、棋子刚起飞

    // 「由慢到快」：ease-in 三次方 —— 第一枚（delay=0）的位移占比应 ≈ p³（比匀速慢）
    const xs = await dbg();
    const fxq = xs.rematchFx;
    ok(fxq !== null, '飞行阶段中（采样时过场仍在）');
    const ftq = fxq.ms - fxq.pre;
    const p0 = Math.min(1, Math.max(0, ftq / fxq.durs[0]));
    const e0 = (fxq.ys[0] - fx0.ys[0]) / fxq.rises[0];
    console.log(`   ease 采样：ft=${ftq}ms p=${p0.toFixed(2)} → 位移占比 e=${e0.toFixed(3)}，p³=${(p0 ** 3).toFixed(3)}`);
    ok(Math.abs(e0 - p0 ** 3) < 0.08, `由慢到快：位移占比 ${e0.toFixed(2)} ≈ p³ ${(p0 ** 3).toFixed(2)}（ease-in 三次方）`);
    ok(e0 <= p0 + 0.02, '同一时刻位移不超过匀速（起步慢）');

    const camFlight = await ev(page, 'window.__scf.getCamera()');
    const flightDist = xs.cameraDist, flightElev = elevOf(camFlight);
    console.log(`   镜头到位：dist=${flightDist}，elev=${flightElev}°`);
    ok(flightDist >= 30 && flightDist <= 33.5, `镜头已推到最远（dist=${flightDist}，初始 18.62；房间放大后最远 32）`);
    ok(flightElev >= 38 && flightElev <= 46, `转到了俯视全景（elev=${flightElev}°）`);
    ok(xs.cameraTween === false, '镜头到位后停住不动（飞行中不再转镜头）');
    ok(Math.abs(camFlight.pos[0]) < 27 && Math.abs(camFlight.pos[2]) < 27, `过场最远机位水平仍在墙内（x=${camFlight.pos[0].toFixed(1)}, z=${camFlight.pos[2].toFixed(1)}）`);
    ok(xs.wallsVisible.every((v) => v === true), '过场最远机位：四面墙仍可见（没穿墙）');
    ok(xs.rematchFx && xs.rematchFx.phase === 'flight', '采样时仍在飞行阶段');

    d = await dbg();
    ok(d.rematchFx !== null && d.pieceCount === 7 && d.falling === 0, '飞行中：7 枚棋子还在场景里（还没清盘、没落子）');
    const ftNow = d.rematchFx.ms - d.rematchFx.pre;
    const moved = d.rematchFx.ys.map((y, i) => +(y - fx0.ys[i]).toFixed(2));
    console.log('   ftNow:', ftNow, 'mid ys delta:', JSON.stringify(moved), 'opacities:', JSON.stringify(d.rematchFx.opacities));
    const mvMax = Math.max(...moved);
    ok(moved.some((v) => v > 0.25), '已经有棋子往天上飞（y 明显增大）');
    ok(moved.filter((v) => v < mvMax * 0.25).length >= 1, '错峰：有的已经飞高、有的才刚起步（不是同时飞）');
    ok(await ev(page, 'window.__scf.getDebug().resultHidden === true'), '结算框已完全隐藏（0.32s 内滑出）');
    await shot('rematch-flight');

    await waitFor(() => ev(page, 'window.__scf.getDebug().rematchFx === null'), 'flight done', 4000);
    const elapsed = Date.now() - t0;
    console.log('   从点「再来一局」到飞完：', elapsed + 'ms', '（镜头', fx0.pre + 'ms + 飞行', fx0.total + 'ms）');
    ok(elapsed >= 1400 && elapsed <= 2800, `镜头 ${fx0.pre}ms + 飞行 ≈1.08s（实测到飞完 ${elapsed}ms）`);
    d = await dbg();
    ok(d.pieceCount === 0, '飞完：棋盘清空（pieceCount=0）');
    ok(d.rematchFx === null, '过场结束（rematchFx=null）');
    ok(d.cameraTween === true, '飞完立刻开始把视角转回初始视角（cameraTween=true）');
    // 归位缓动：慢两倍（300→600ms）+ 由快变慢（ease-out）—— 采样相机位置，逐段位移应越来越小
    const backSeq = [];
    for (let i = 0; i < 5; i++) { backSeq.push((await ev(page, 'window.__scf.getCamera()')).pos); await sleep(60); }
    const backInc = [];
    for (let i = 1; i < backSeq.length; i++) backInc.push(Math.hypot(backSeq[i][0] - backSeq[i - 1][0], backSeq[i][1] - backSeq[i - 1][1], backSeq[i][2] - backSeq[i - 1][2]));
    console.log('   飞完回初始 相机逐段位移:', backInc.map((v) => +v.toFixed(2)).join(' → '));
    ok(backInc[0] > backInc[backInc.length - 1] * 1.4, `飞完回初始「由快变慢」：首段 ${backInc[0].toFixed(2)} → 末段 ${backInc[backInc.length - 1].toFixed(2)}`);
    camDef = await waitCameraAtDefault('full');
    ok(camDef.err < 0.08, `视角回到初始视角（误差 ${camDef.err.toFixed(4)}）`);
    const totalElapsed = Date.now() - t0;
    console.log('   整体（点「再来一局」→ 飞完 + 镜头归位）：', totalElapsed + 'ms');
    ok(totalElapsed >= 2100 && totalElapsed <= 3400, `整体 ≈ 2.3s（镜头 640 + 飞行 ~1.08s + 归位 600；实测 ${totalElapsed}ms）`);
    const backMs = totalElapsed - elapsed;
    console.log('   飞完归位动画（≈600ms）:', backMs + 'ms');
    ok(backMs >= 400 && backMs <= 950, `飞完归位动画慢两倍（≈600ms，实测 ${backMs}ms）`);
    ok(await ev(page, 'window.__scf.getDebug().rematchGate === false'), '过场彻底结束（rematchGate=false）');
    ok(await ev(page, 'window.__scf.getState().moveCount === 0 && window.__scf.getState().turn === 0'), '新一局就绪：空棋盘、轮到房主');
    ok(await ev(page, "document.getElementById('btn-rematch').textContent === '再来一局'"), '按钮文字复位');
    await shot('rematch-after');

    // 过场结束后可以正常落子
    await sleep(150);
    await clickAt(wcol.px, wcol.py);
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'after-rematch move', 8000);
    ok(true, '过场结束后可以正常落子（moveCount=1）');

    console.log(`\n再来一局过场测试全部通过（${passed} 项）`);
  } finally {
    try { if (bot) bot.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
