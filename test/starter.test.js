'use strict';

/**
 * 先后手选择 + 规则折叠 + 按钮文案 测试： node test/starter.test.js
 *  A. WS 协议：
 *    - create 默认 starter=0；option starter=1 → 客人先手；加入后 turn=1
 *    - 客人先手时房主不能先走（还没到你的回合）；客人先走 → 轮到房主
 *    - 开局后 option starter 被拒
 *    - create 带 starter=1 / 默认（房主先手）
 *    - solo 默认玩家先手；solo starter=1 → 电脑先落子；非法值 → 0
 *  B. 浏览器：
 *    - 「🤖 人机对战」按钮去掉「（挑战电脑）」
 *    - 规则说明默认收起成一句话「规则说明」，点击展开 4 条详细规则，再点收起
 *    - 首页「谁先手」选电脑先手 → solo state.starter=1 → 电脑先落子
 *    - 等待页「谁先手」默认房主先手 → 点「客人先手」→ state.starter=1 → 客人加入先走
 *    - 手机 390×844：规则收起时卡片在视口内；展开后详情可见
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8155;
const CDP_PORT = 9356;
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

function wsClient() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const msgs = [];
  ws.on('message', (d) => { try { msgs.push(JSON.parse(d.toString())); } catch {} });
  return {
    ws, msgs,
    async open() { await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }); return this; },
    send(o) { ws.send(JSON.stringify(o)); },
    lastState() { return msgs.filter((m) => m.type === 'state').slice(-1)[0]; },
    lastError() { return msgs.filter((m) => m.type === 'error').slice(-1)[0]; },
    clear() { msgs.length = 0; },
  };
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-starter-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  let chrome = null;
  let bot = null;
  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');

    // ================= A. WS 协议 =================
    console.log('\nA) WS 协议：先手 starter（等待时房主 option 切换 / solo / 非法值）');
    const ws = await wsClient().open();
    ws.send({ type: 'create', name: '房主' });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'waiting', 'create waiting');
    ok(ws.lastState().starter === 0, 'create 未传 starter → 默认 0（房主先手）');
    const code = ws.lastState().code;

    ws.clear();
    ws.send({ type: 'option', key: 'starter', value: 1 });
    await waitFor(() => ws.lastState() && ws.lastState().starter === 1, 'option starter 1');
    ok(ws.lastState().status === 'waiting', '等待中房主 option starter=1 → state.starter=1（客人先手）');

    const guest = await wsClient().open();
    guest.send({ type: 'join', code, name: '客人' });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'playing', 'guest joined');
    ok(ws.lastState().starter === 1 && ws.lastState().turn === 1, '客人加入：starter=1 → turn=1（客人先手）');
    ok(ws.lastState().moveCount === 0, '开局 moveCount=0');

    ws.clear();
    ws.send({ type: 'move', x: 0, z: 0 });
    await waitFor(() => ws.lastError() && /还没到你的回合/.test(ws.lastError().message || ''), 'host blocked', 5000);
    ok(guest.lastState().moveCount === 0 && !ws.lastState(), '客人先手时房主抢着落子 → 被拒，盘面未变（没有新 state）');

    guest.send({ type: 'move', x: 1, z: 1 });
    await waitFor(() => ws.lastState() && ws.lastState().moveCount === 1 && ws.lastState().turn === 0, 'guest move', 5000);
    ok(ws.lastState().lastMove.player === 1, '客人（棕）先落子成功 → 轮到房主 turn=0');

    ws.send({ type: 'move', x: 2, z: 2 });
    await waitFor(() => ws.lastState() && ws.lastState().moveCount === 2 && ws.lastState().turn === 1, 'host move', 5000);
    ok(true, '房主接着落子 → 又轮到客人 turn=1');

    ws.clear();
    ws.send({ type: 'option', key: 'starter', value: 0 });
    await waitFor(() => ws.lastError() && /开局后/.test(ws.lastError().message || ''), 'option locked', 5000);
    ok(guest.lastState().starter === 1, '开局后 option starter 被拒（先手锁定）');
    ws.ws.close(); guest.ws.close();
    await sleep(150);

    // 默认：房主先手
    const h2 = await wsClient().open();
    h2.send({ type: 'create', name: '房主2' });
    await waitFor(() => h2.lastState() && h2.lastState().status === 'waiting', 'create2');
    const g2 = await wsClient().open();
    g2.send({ type: 'join', code: h2.lastState().code, name: '客人2' });
    await waitFor(() => h2.lastState() && h2.lastState().status === 'playing', 'join2');
    ok(h2.lastState().starter === 0 && h2.lastState().turn === 0, '默认（未选）→ 房主先手 turn=0');
    g2.ws.close(); h2.ws.close();
    await sleep(150);

    // create 直接带 starter=1
    const h3 = await wsClient().open();
    h3.send({ type: 'create', name: '房主3', starter: 1 });
    await waitFor(() => h3.lastState() && h3.lastState().status === 'waiting', 'create3');
    ok(h3.lastState().starter === 1, 'create 带 starter=1 → 等待页就是客人先手');
    const g3 = await wsClient().open();
    g3.send({ type: 'join', code: h3.lastState().code, name: '客人3' });
    await waitFor(() => h3.lastState() && h3.lastState().status === 'playing', 'join3');
    ok(h3.lastState().turn === 1, '→ 客人加入后 turn=1（客人先手）');
    g3.ws.close(); h3.ws.close();
    await sleep(150);

    // solo
    const s1 = await wsClient().open();
    s1.send({ type: 'solo', name: '先手测试', difficulty: 1 });
    await waitFor(() => s1.lastState() && s1.lastState().status === 'playing', 'solo default');
    ok(s1.lastState().starter === 0 && s1.lastState().turn === 0, 'solo 默认：玩家先手 turn=0');

    s1.send({ type: 'solo', name: '先手测试', difficulty: 1, starter: 1 });
    await waitFor(() => s1.lastState() && s1.lastState().status === 'playing' && s1.lastState().starter === 1, 'solo starter1');
    ok(s1.lastState().turn === 1 && s1.lastState().moveCount === 0, 'solo starter=1 → 电脑先手（turn=1，开局 0 子）');
    await waitFor(() => s1.lastState() && s1.lastState().moveCount === 1, 'ai first move', 10000);
    ok(s1.lastState().lastMove.player === 1 && s1.lastState().turn === 0, '电脑（棕）自动先落一子 → 轮到玩家 turn=0');

    const codeS = s1.lastState().code;
    s1.send({ type: 'solo', name: '先手测试', difficulty: 1, starter: 99 });
    await waitFor(() => s1.lastState() && s1.lastState().status === 'playing' && s1.lastState().code !== codeS, 'solo invalid');
    ok(s1.lastState().starter === 0 && s1.lastState().turn === 0, '非法 starter=99 → 归一化为 0（玩家先手）');
    s1.ws.close();
    await sleep(150);

    // ================= B. 浏览器 =================
    console.log('\nB) 浏览器：按钮文案 / 规则说明折叠 / 首页「谁先手」/ 等待页房主「谁先手」');
    chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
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
    const rulesState = () => ev(page, `(() => { const d=document.querySelector('details.rules-mini'); const ul=d.querySelector('ul'); const s=d.querySelector('summary'); const b=ul.getBoundingClientRect(); return { open:d.open, summary:s.textContent.trim(), h:Math.round(b.height), chk:ul.checkVisibility ? ul.checkVisibility() : null, text:d.textContent.replace(/\\s+/g,' ').trim() }; })()`);
    await load();

    const btnText = await ev(page, "document.getElementById('btn-solo').textContent.trim()");
    ok(btnText.includes('人机对战') && !btnText.includes('挑战电脑'), `「人机对战」按钮去掉了「（挑战电脑）」（现在：${btnText}）`);

    let r = await rulesState();
    console.log('   rules closed:', JSON.stringify(r).slice(0, 260));
    ok(r.open === false, '规则说明默认收起（<details> 未展开）');
    ok(r.summary === '规则说明', '收起时只有一句话「规则说明」');
    ok(r.chk === false, '收起时详细规则不可见（checkVisibility=false）');
    ok(r.text.includes('16') && r.text.includes('76'), '详细规则仍在 DOM 里（收起状态）');

    await ev(page, "document.querySelector('details.rules-mini summary').click()");
    await sleep(200);
    r = await rulesState();
    ok(r.open === true && r.chk === true && r.h > 20, `点击「规则说明」→ 展开详细内容（列表高 ${r.h}px，可见）`);
    ok(r.text.includes('16') && r.text.includes('64') && r.text.includes('76'), '展开后能看到 4 条详细规则（16 柱 / 64 落点 / 76 条线）');
    await ev(page, "document.querySelector('details.rules-mini summary').click()");
    await sleep(150);
    r = await rulesState();
    ok(r.open === false, '再点一次 → 重新收起');

    // 首页「谁先手」→ 电脑先手
    ok(await ev(page, "document.querySelector('#solo-starter .seg-btn[data-starter=\"0\"]').getAttribute('aria-pressed')") === 'true', '首页「谁先手」默认选中「我先手」');
    await ev(page, "document.querySelector('#solo-starter .seg-btn[data-starter=\"1\"]').click()");
    await sleep(120);
    ok(await ev(page, "document.querySelector('#solo-starter .seg-btn[data-starter=\"1\"]').getAttribute('aria-pressed') === 'true' && localStorage.getItem('scf-starter') === '1'"), '点「电脑先手」→ 选中并记住（localStorage）');

    await ev(page, "document.getElementById('input-name').value='先手测试'; document.getElementById('btn-solo').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'solo game', 8000);
    await sleep(250);
    let st = await ev(page, 'window.__scf.getState()');
    ok(st.solo === true && st.starter === 1 && st.turn === 1 && st.moveCount === 0, '人机对战 → state.starter=1、turn=1（电脑先手）');
    ok(await ev(page, "document.getElementById('turn-text').textContent") === '电脑正在思考…', 'HUD 显示「电脑正在思考…」（电脑先手）');
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'ai first move', 12000);
    st = await ev(page, 'window.__scf.getState()');
    ok(st.lastMove.player === 1 && st.turn === 0, '电脑先落一子 → 轮到玩家 turn=0');
    await sleep(250);
    ok(await ev(page, "document.getElementById('turn-text').textContent") === '轮到你落子', 'HUD 显示「轮到你落子」');

    // 回首页 → 选回「我先手」→ 创建房间 → 等待页房主选先手
    await ev(page, "document.getElementById('btn-leave').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='home'"), 'home', 6000);
    await sleep(300);
    await ev(page, "document.querySelector('#solo-starter .seg-btn[data-starter=\"0\"]').click()");
    await sleep(120);
    ok(await ev(page, "document.querySelector('#solo-starter .seg-btn[data-starter=\"0\"]').getAttribute('aria-pressed') === 'true' && localStorage.getItem('scf-starter') === '0'"), '点回「我先手」→ 记住 0');

    await ev(page, "document.getElementById('btn-create').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait screen', 8000);
    await sleep(300);
    const roomCode = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    ok(await ev(page, "!!document.querySelector('#wait-starter .seg-btn')"), '等待页有「谁先手」分段按钮（房主可改）');
    ok(await ev(page, "document.querySelector('#wait-starter .seg-btn[data-starter=\"0\"]').getAttribute('aria-pressed')") === 'true', '等待页「谁先手」默认房主先手');
    ok((await ev(page, "document.getElementById('wait-me').textContent")).includes('你先手'), '等待页文案：你执白 · 你先手');

    await ev(page, "document.querySelector('#wait-starter .seg-btn[data-starter=\"1\"]').click()");
    await waitFor(() => ev(page, 'window.__scf.getState() && window.__scf.getState().starter === 1'), 'starter option applied', 6000);
    ok(await ev(page, "document.querySelector('#wait-starter .seg-btn[data-starter=\"1\"]').getAttribute('aria-pressed')") === 'true', '点「客人先手」→ state.starter=1、按钮高亮');
    ok((await ev(page, "document.getElementById('wait-me').textContent")).includes('客人先手'), '等待页文案变为：你执白 · 客人先手');

    bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code: roomCode, name: '客人' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'guest joined', 8000);
    await sleep(300);
    st = await ev(page, 'window.__scf.getState()');
    ok(st.starter === 1 && st.turn === 1, '客人加入 → 客人先手（turn=1）');
    ok(await ev(page, "document.getElementById('turn-text').textContent") === '对手正在思考…', '房主看到「对手正在思考…」（客人先手）');

    bot.send(JSON.stringify({ type: 'move', x: 2, z: 2 }));
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'guest move', 6000);
    await sleep(200);
    st = await ev(page, 'window.__scf.getState()');
    ok(st.lastMove.player === 1 && st.turn === 0, '客人（棕）先落子 → 轮到房主 turn=0');
    ok(await ev(page, "document.getElementById('turn-text').textContent") === '轮到你落子', '房主 HUD：轮到你落子');

    // 房主接着落子
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'tween', 10000);
    const pt = await ev(page, `(() => { for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) return {px:p.x,py:p.y}; } return null; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(pt.px), y: Math.round(pt.py) });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(pt.px), y: Math.round(pt.py), button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(pt.px), y: Math.round(pt.py), button: 'left', clickCount: 1 });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 2'), 'host move', 8000);
    ok(await ev(page, 'window.__scf.getState().turn === 1'), '房主落子成功 → 又轮到客人 turn=1');

    // ================= C. 手机 390×844：规则折叠 / 展开 =================
    console.log('\nC) 手机 390×844：规则说明收起 / 展开');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(600);
    // 回到首页（刷新）
    await load();
    const fitClosed = await ev(page, `(() => { const r=document.querySelector('.home-card').getBoundingClientRect(); return { top:Math.round(r.top), bottom:Math.round(r.bottom), ih:innerHeight }; })()`);
    console.log('   收起时 home-card rect:', JSON.stringify(fitClosed));
    ok(fitClosed.top >= 0 && fitClosed.bottom <= fitClosed.ih + 1, '手机竖屏：规则收起时首页卡片完整在视口内');
    await ev(page, "document.querySelector('details.rules-mini summary').click()");
    await sleep(250);
    const fitOpen = await ev(page, `(() => { const d=document.querySelector('details.rules-mini'); const r=document.querySelector('.home-card').getBoundingClientRect(); return { open:d.open, top:Math.round(r.top), bottom:Math.round(r.bottom), ih:innerHeight, h:Math.round(d.querySelector('ul').getBoundingClientRect().height) }; })()`);
    console.log('   展开时 home-card rect:', JSON.stringify(fitOpen));
    ok(fitOpen.open === true && fitOpen.h > 20, '手机竖屏：点击「规则说明」→ 展开详细规则');

    console.log(`\n先后手 / 规则折叠测试全部通过（${passed} 项）`);
  } finally {
    try { if (bot) bot.close(); } catch {}
    try { if (chrome) chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
