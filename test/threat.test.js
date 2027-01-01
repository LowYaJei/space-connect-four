'use strict';

/**
 * 三连提示（快赢线路闪烁）测试： node test/threat.test.js
 *   - 开关关着：白方 3 子连线（可落空位）也不闪（threats 有，但 threatFx 空）
 *   - 开关开着：白方 3 子 → 第三颗棋子彻底落稳后才开始闪（约 2.6s）：3 枚白子脉冲发光 + 空位光球，不画线；截图 threat-white.png
 *   - 同一组 3 颗棋子（同一条线）一局只提示一次：对手没挡，后面再收到状态也不重闪
 *   - 被对手在空位挡住 → 提示立即停止
 *   - 棕方 3 子 → 用棕色闪（0x8a4b22，不是白色金 0xffc247）；截图 threat-brown.png
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8153;
const CDP_PORT = 9355;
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-threat-'));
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

    async function load() {
      const loaded = page.waitEvent('Page.loadEventFired');
      await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
      await loaded;
      await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000);
      await sleep(700);
    }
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
    async function clickCol(pt, label) { await clickAt(pt.px, pt.py); await waitMoves(mv + 1, label); }
    async function botMove(x, z, label) { bot.send(JSON.stringify({ type: 'move', x, z })); await waitMoves(mv + 1, label); }
    async function dbg() { return ev(page, 'window.__scf.getDebug()'); }

    async function startRoom() {
      await ev(page, `document.getElementById('btn-create').click()`);
      await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait screen', 8000);
      const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
      bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
      await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
      bot.send(JSON.stringify({ type: 'join', code, name: '棕方' }));
      await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game screen', 10000);
      await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'start tween', 12000);
      await sleep(250);
      mv = 0;
    }
    async function leave() {
      try { bot.close(); } catch {}
      await ev(page, "document.getElementById('btn-leave').click()");
      await waitFor(() => ev(page, "window.__scf.getScreen()==='home'"), 'home screen', 8000);
      await sleep(300);
      bot = null;
    }
    async function findCols() {
      return ev(page, `(() => { const o=[]; for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) o.push({x,z,px:p.x,py:p.y}); } return o; })()`);
    }
    const isCollinear3 = (a, b, c) => (b.x - a.x) * (c.z - a.z) === (b.z - a.z) * (c.x - a.x);

    await load();
    ok(await ev(page, "document.getElementById('opt-threat').checked === false"), '初始：三连提示开关关（默认）');
    await ev(page, "document.getElementById('input-name').value='提示测试'");

    // ================= C) 开关关：不闪 =================
    console.log('\nA) 开关关着：3 子连线也不闪');
    await startRoom();
    const colsC = await findCols();
    const wcolC = colsC[0];
    const bcolsC = colsC.filter((c) => !(c.x === wcolC.x && c.z === wcolC.z)).slice(-2);
    const wptC = { px: wcolC.px, py: wcolC.py };
    await clickCol(wptC, 'W1');
    await botMove(bcolsC[0].x, bcolsC[0].z, 'B1');
    await clickCol(wptC, 'W2');
    await botMove(bcolsC[1].x, bcolsC[1].z, 'B2');
    await clickCol(wptC, 'W3');
    let d = await dbg();
    console.log('   off: threatHint=' + d.threatHint + ' threats=' + d.threats.length + ' fx=' + d.threatFx.length);
    ok(d.threatHint === false, 'state.threatHint=false（开关关）');
    ok(d.threats.length >= 1, '棋盘上确实有 3 子连线的快赢线路（threats 识别到）');
    ok(d.threatFx.length === 0, '但开关关着 → 不闪（threatFx 为空）');
    await sleep(400);
    ok((await dbg()).threatFx.length === 0, '等一会儿也没闪');
    await leave();

    // 打开开关
    await ev(page, `(() => { const el=document.getElementById('opt-threat'); el.checked=true; el.dispatchEvent(new Event('change',{bubbles:true})); })()`);

    // ================= A) 白方威胁 =================
    console.log('\nB) 开关开：白方 3 子 → 线路 / 白子 / 空位闪一会儿');
    await startRoom();
    const cols = await findCols();
    const wcol = cols[0];
    const bcols = cols.filter((c) => !(c.x === wcol.x && c.z === wcol.z)).slice(-2);
    const wpt = { px: wcol.px, py: wcol.py };
    console.log('   白柱:', wcol.x + ',' + wcol.z, ' 棕落:', bcols.map((c) => c.x + ',' + c.z).join(' / '));

    await clickCol(wpt, 'W1');
    await botMove(bcols[0].x, bcols[0].z, 'B1');
    await clickCol(wpt, 'W2');
    await botMove(bcols[1].x, bcols[1].z, 'B2');
    d = await dbg();
    ok(d.threats.length === 0, '2 子时还没有快赢线路（不闪）');

    // 第三颗棋子：先确认「还在下落时还没开始闪」
    await clickAt(wpt.px, wpt.py);
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 5'), 'W3 state');
    const mid = await dbg();
    ok(mid.falling > 0, `第三颗棋子还在下落（falling=${mid.falling}）`);
    ok(mid.threatFx.length === 0, '棋子还没彻底落下 → 三连提示还没开始闪');
    ok(mid.threatPending === true, '已排队等落稳（threatPending=true）');
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'W3 settle', 12000);
    mv = 5;
    await sleep(120);

    await waitFor(async () => { const x = await dbg(); return x.threats.length >= 1 && x.threatFx.length >= 1; }, 'white threat fx', 5000);
    d = await dbg();
    const thW = d.threats.find((t) => t.player === 1);
    const fxW = d.threatFx.find((f) => f.player === 1);
    console.log('   white threat:', JSON.stringify(thW && { player: thW.player, empty: thW.empty }), '| fx:', JSON.stringify(fxW));
    ok(!!thW, 'threats 里有白方快赢线路（player=1）');
    ok(thW.empty[0] === wcol.x && thW.empty[2] === wcol.z && thW.empty[1] === 3, '空位是白方那根柱的第 4 层（可落）');
    ok(!!fxW, '落稳后才出现 threatFx（白方闪烁效果）');
    ok(fxW.stoneEmissive === 0xffc247, '白方 3 子用金色发光 0xffc247');
    ok(fxW.markEmissive === 0xffc96a, '空位光球是暖金色 0xffc96a');
    ok(!('lineHex' in fxW), '不画线了（threatFx 里没有 lineHex）');

    // 脉冲：多采几次
    const smpW = [];
    for (let i = 0; i < 6; i++) { const x = await dbg(); smpW.push({ o: x.threatFx[0] ? x.threatFx[0].markOpacity : 0, s: x.threatFx[0] ? x.threatFx[0].stoneIntensity : 0 }); await sleep(140); }
    console.log('   白方闪烁采样 markOpacity:', smpW.map((p) => p.o).join(' → '), '| stoneIntensity:', smpW.map((p) => p.s).join(' → '));
    ok(Math.max(...smpW.map((p) => p.o)) - Math.min(...smpW.map((p) => p.o)) > 0.12, '空位光球在闪烁（markOpacity 有高有低）');
    ok(Math.max(...smpW.map((p) => p.s)) - Math.min(...smpW.map((p) => p.s)) > 0.15, '3 枚白子在闪烁（emissiveIntensity 有高有低）');

    await waitFor(async () => { const x = await dbg(); return x.threatFx.length > 0 && x.threatFx[0].stoneIntensity > 0.6; }, 'white bright frame', 3000);
    await shot('threat-white');

    // 2.6s 后自动消失；同一组 3 子只提示一次
    await waitFor(async () => (await dbg()).threatFx.length === 0, 'white fx expires', 6000);
    d = await dbg();
    ok(d.threats.length >= 1 && d.threatFx.length === 0, '闪约 2.6s 后自动停（threats 还在，threatFx 空）');
    ok(d.announcedThreats.includes(thW.key), '这条线已记入 announcedThreats（提示过）');

    // 对手没堵（下别处）→ 再收到状态也不再提示
    await botMove(bcols[0].x, bcols[0].z, 'B3-miss');
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'B3-miss settle', 12000);
    await sleep(400);
    d = await dbg();
    ok(d.threats.some((t) => t.key === thW.key), '白方快赢线路还在（对手没挡）');
    ok(d.threatFx.length === 0, '同一条线 · 同样 3 颗子 → 对手没挡也不再提示（只提示一次）');
    await leave();

    // ================= B) 棕方威胁 =================
    console.log('\nC) 棕方 3 子 → 用棕色闪（保持棕色）');
    await load();
    ok(await ev(page, "document.getElementById('opt-threat').checked === true"), '重新加载：开关仍是上次的开（localStorage）');
    await startRoom();
    const cols2 = await findCols();
    // 找 3 根不共线、且不是 (3,3) 的白方可点柱（白方 3 子不共线 → 不会形成白方快赢线）
    let w3 = null;
    const cand = cols2.filter((c) => !(c.x === 3 && c.z === 3));
    for (let i = 0; i < cand.length && !w3; i++) for (let j = i + 1; j < cand.length && !w3; j++) for (let k = j + 1; k < cand.length && !w3; k++) {
      if (!isCollinear3(cand[i], cand[j], cand[k])) w3 = [cand[i], cand[j], cand[k]];
    }
    ok(!!w3, '找到 3 根不共线的白方可点柱：' + (w3 && w3.map((c) => c.x + ',' + c.z).join(' / ')));
    const BC = { x: 3, z: 3 }; // 棕方往 (3,3) 叠 3 个
    await clickCol(w3[0], 'W1');
    await botMove(BC.x, BC.z, 'B1');
    await clickCol(w3[1], 'W2');
    await botMove(BC.x, BC.z, 'B2');
    await clickCol(w3[2], 'W3');
    d = await dbg();
    ok(d.threats.length === 0, '白方 3 子不共线 → 没有白方快赢线');
    await botMove(BC.x, BC.z, 'B3');

    await waitFor(async () => { const x = await dbg(); return x.threats.length >= 1 && x.threatFx.length >= 1; }, 'brown threat fx', 5000);
    d = await dbg();
    const thB = d.threats.find((t) => t.player === 2);
    const fxB = d.threatFx.find((f) => f.player === 2);
    console.log('   brown threat:', JSON.stringify(thB && { player: thB.player, empty: thB.empty }), '| fx:', JSON.stringify(fxB));
    ok(!!thB, 'threats 里有棕方快赢线路（player=2）');
    ok(thB.empty[0] === 3 && thB.empty[2] === 3 && thB.empty[1] === 3, '空位是棕方那根柱的第 4 层');
    ok(!!fxB, 'threatFx 里有棕方闪烁效果');
    ok(fxB.stoneEmissive === 0x8a4b22, '棕方 3 子用暖棕发光 0x8a4b22（不是白方金 0xffc247）');
    ok(fxB.markEmissive === 0xffa14a, '空位光球是暖橙色 0xffa14a');
    ok(fxB.stoneEmissive !== 0xffc247, '棕方提示不会染成白方的金色');
    const smpB = [];
    for (let i = 0; i < 6; i++) { const x = await dbg(); smpB.push(x.threatFx[0] ? x.threatFx[0].stoneIntensity : 0); await sleep(140); }
    console.log('   棕方提示闪烁采样 stoneIntensity:', smpB.join(' → '));
    ok(Math.max(...smpB) - Math.min(...smpB) > 0.15, '棕方提示也在闪烁');
    await waitFor(async () => { const x = await dbg(); return x.threatFx.length > 0 && x.threatFx[0].stoneIntensity > 0.6; }, 'brown bright frame', 3000);
    await shot('threat-brown');

    // 白方在空位挡住 → 立即停
    const blockPt = await ev(page, 'window.__scf.findColumnPoint(3, 3)');
    if (blockPt) {
      await clickAt(blockPt.x, blockPt.y);
      await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 7'), 'white block move', 6000);
      await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'block settle', 12000);
      await sleep(200);
      d = await dbg();
      ok(d.threats.length === 0, '白方在空位落子 → 棕方快赢线路被挡住（threats 清零）');
      ok(d.threatFx.length === 0, '被挡 → 闪烁立即停止（threatFx 空）');
    } else {
      console.log('   (跳过挡子断言：默认视角下 (3,3) 不可点)');
    }

    console.log(`\n三连提示测试全部通过（${passed} 项）`);
  } finally {
    try { if (bot) bot.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
