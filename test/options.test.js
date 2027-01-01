'use strict';

/**
 * 开局选项测试： node test/options.test.js
 *   A. WS 协议：
 *     - solo 难度 difficulty 1/2/3 → state.aiLevel；非法/缺省 → 3（困难）
 *     - solo threatHint → state.threatHint
 *     - create → 等待时房主 option 切 threatHint → 广播；客人加入后继承
 *     - 开局后 option 被拒（'开局后不能再改设置了。'）
 *   B. 浏览器（1440×900）：
 *     - 首页难度滑条（默认 3 困难）；拖到 1 → 显示「简单」；点「人机对战」→ state.aiLevel=1、HUD 显示「难度 简单」
 *     - 三连提示开关：开 → solo 的 state.threatHint=true
 *     - 难度 1 的电脑仍会应手
 *     - 创建房间 → 等待页有房主开关，切换发 option → state.threatHint 改变；客人加入后继承
 *     - 刷新后滑条/开关记住上次选择（localStorage）
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8151;
const CDP_PORT = 9354;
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-options-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  let chrome = null;
  let bot = null;
  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');

    // ================= A. WS 协议 =================
    console.log('\nA) WS 协议：难度 difficulty / 三连提示 threatHint / option');
    const ws = await wsClient().open();
    ws.send({ type: 'solo', name: '难度1', difficulty: 1 });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'playing', 'solo d1');
    ok(ws.lastState().aiLevel === 1, 'solo difficulty=1 → state.aiLevel=1');
    ok(ws.lastState().threatHint === false, '未传 threatHint → 默认 false（三连提示关）');
    const code1 = ws.lastState().code;

    ws.send({ type: 'solo', name: '难度2', difficulty: 2 });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'playing' && ws.lastState().code !== code1, 'solo d2');
    ok(ws.lastState().aiLevel === 2, 'difficulty=2 → aiLevel=2');
    const code2 = ws.lastState().code;

    ws.send({ type: 'solo', name: '难度3', difficulty: 3 });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'playing' && ws.lastState().code !== code2, 'solo d3');
    ok(ws.lastState().aiLevel === 3, 'difficulty=3 → aiLevel=3（困难）');
    const code3 = ws.lastState().code;

    ws.send({ type: 'solo', name: '非法难度', difficulty: 99 });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'playing' && ws.lastState().code !== code3, 'solo d99');
    ok(ws.lastState().aiLevel === 3, '非法 difficulty=99 → 回退到 3（困难）');
    const code4 = ws.lastState().code;

    ws.send({ type: 'solo', name: '没传难度' });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'playing' && ws.lastState().code !== code4, 'solo default');
    ok(ws.lastState().aiLevel === 3, '不传 difficulty → 默认 3（困难）');

    ws.send({ type: 'solo', name: '提示开', difficulty: 2, threatHint: true });
    await waitFor(() => ws.lastState() && ws.lastState().status === 'playing' && ws.lastState().threatHint === true, 'solo threat on');
    ok(ws.lastState().aiLevel === 2 && ws.lastState().threatHint === true, 'solo threatHint=true → state.threatHint=true（且难度仍为 2）');
    ws.ws.close();

    // 房主 waiting → option → 客人加入继承
    const host = await wsClient().open();
    host.send({ type: 'create', name: '房主' });
    await waitFor(() => host.lastState() && host.lastState().status === 'waiting', 'create waiting');
    ok(host.lastState().threatHint === false, 'create 未传 threatHint → false');
    const code = host.lastState().code;

    host.clear();
    host.send({ type: 'option', key: 'threatHint', value: true });
    await waitFor(() => host.lastState() && host.lastState().status === 'waiting' && host.lastState().threatHint === true, 'option true');
    ok(true, '等待中房主发 option threatHint=true → state 广播为 true');

    host.clear();
    host.send({ type: 'option', key: 'threatHint', value: false });
    await waitFor(() => host.lastState() && host.lastState().threatHint === false, 'option false');
    ok(true, '再切回 false → 正常');
    host.send({ type: 'option', key: 'threatHint', value: true });
    await waitFor(() => host.lastState() && host.lastState().threatHint === true, 'option true again');

    const guest = await wsClient().open();
    guest.send({ type: 'join', code, name: '客人' });
    await waitFor(() => host.lastState() && host.lastState().status === 'playing', 'guest joined');
    ok(host.lastState().threatHint === true && guest.lastState().threatHint === true, '客人加入后双方 state 都继承 threatHint=true');
    await waitFor(() => guest.lastState() && guest.lastState().status === 'playing', 'guest playing');

    guest.clear();
    guest.send({ type: 'option', key: 'threatHint', value: false });
    await waitFor(() => guest.lastError() && /开局后/.test(guest.lastError().message || ''), 'guest option locked');
    ok(true, '开局后发 option → error「开局后不能再改设置了。」');
    ok(host.lastState().threatHint === true, '开局后 option 不生效，threatHint 仍为 true');

    host.clear();
    host.send({ type: 'option', key: 'threatHint', value: false });
    await waitFor(() => host.lastError() && /开局后/.test(host.lastError().message || ''), 'host option locked');
    ok(true, '房主开局后也不能再改（开局前由房主决定）');
    host.ws.close(); guest.ws.close();
    await sleep(300);

    // ================= B. 浏览器 =================
    console.log('\nB) 浏览器：首页难度滑条 + 三连提示开关 + 等待页房主开关');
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
    await load();

    // 自绘滑条：鼠标拖动（不是直接设 value）
    const sliderInfo = () => ev(page, `(() => { const el=document.getElementById('ai-level'); const r=el.getBoundingClientRect(); return { left:r.left, top:Math.round(r.top + r.height/2), w:r.width, value:el.dataset.value, frac:el.style.getPropertyValue('--frac'), name:document.getElementById('ai-level-name').textContent, aria:el.getAttribute('aria-valuenow') }; })()`);
    async function dragSlider(from, to, release = true) {
      const r = await sliderInfo();
      const X = (f) => Math.round(r.left + 12 + (r.w - 24) * f);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: X(from), y: r.top });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: X(from), y: r.top, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 8; i++) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(X(from) + (X(to) - X(from)) * i / 8), y: r.top, button: 'left', buttons: 1 });
        await sleep(16);
      }
      if (release) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X(to), y: r.top, button: 'left', clickCount: 1 });
        await sleep(240);
      }
      return { r, X };
    }
    let si = await sliderInfo();
    ok(await ev(page, "!!document.getElementById('ai-level') && document.getElementById('ai-level').getAttribute('role') === 'slider'"), '首页有自绘难度滑条（role=slider）');
    ok(si.value === '3' && si.name === '困难' && si.aria === '3', '默认在最右：value=3 / 困难 / aria-valuenow=3');
    ok(await ev(page, "document.getElementById('opt-threat').checked === false"), '三连提示开关默认关');

    // ① 拖到最左 → 简单
    await dragSlider(0.5, 0);
    si = await sliderInfo();
    ok(si.value === '1' && si.name === '简单' && si.aria === '1', '鼠标拖动滑条到最左 → 「简单」(1)');
    ok(await ev(page, "localStorage.getItem('scf-ai-level') === '1'"), '拖动后写入 localStorage');

    // ② 磁吸：按住拖到 0.58（连续值 ≈2.16，离 2 只差 0.16）→ 没松手拇指已吸到中间档
    let d = await dragSlider(0.5, 0.58, false);
    await sleep(80);
    si = await sliderInfo();
    ok(si.value === '2' && si.name === '普通', '拖动中靠近「普通」→ 档位实时变成普通');
    ok(Math.abs(Number(si.frac) - 0.5) < 0.001, `拖动中磁吸：拇指自动滑到 0.5（--frac=${si.frac}）`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: d.X(0.58), y: d.r.top, button: 'left', clickCount: 1 });
    await sleep(240);
    si = await sliderInfo();
    ok(si.value === '2' && si.name === '普通', '松手后停在「普通」(2)');

    // ③ 拖到 0.8（连续值 2.6，磁吸范围外）→ 松手吸附到最近的 3
    await dragSlider(0.5, 0.8);
    si = await sliderInfo();
    ok(si.value === '3' && si.name === '困难', '拖到 0.8 → 松手吸附到最近档位「困难」(3)');

    // ④ 拖回最左（简单），再打开三连提示开关
    await dragSlider(0.5, 0);
    si = await sliderInfo();
    ok(si.value === '1' && si.name === '简单', '再拖回最左 → 「简单」(1)');
    await ev(page, `document.getElementById('input-name').value='选项测试'; (() => { const cb=document.getElementById('opt-threat'); cb.checked=true; cb.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    ok(await ev(page, "localStorage.getItem('scf-ai-level') === '1' && localStorage.getItem('scf-threat-hint') === '1'"), '滑条 / 开关选择写入 localStorage');

    await ev(page, "document.getElementById('btn-solo').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'solo game', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'solo tween', 10000);
    await sleep(250);
    let st = await ev(page, 'window.__scf.getState()');
    ok(st.solo === true && st.aiLevel === 1, '点「人机对战」→ state.aiLevel=1（简单）');
    ok(st.threatHint === true, '→ state.threatHint=true（三连提示开）');
    ok(await ev(page, "document.getElementById('hud-code-label').textContent") === '难度' && await ev(page, "document.getElementById('hud-code').textContent") === '简单', 'HUD 房间号位置显示「难度 简单」');

    // 难度 1 的电脑仍会应手
    const pt = await ev(page, `(() => { for (let x=0;x<4;x++) for (let z=0;z<4;z++) { const p=window.__scf.findColumnPoint(x,z); if (p) return {x,z,px:p.x,py:p.y}; } return null; })()`);
    ok(!!pt, '找到可点的柱子');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(pt.px), y: Math.round(pt.py) });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(pt.px), y: Math.round(pt.py), button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(pt.px), y: Math.round(pt.py), button: 'left', clickCount: 1 });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'human move', 8000);
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 2'), 'easy AI reply', 12000);
    ok(await ev(page, 'window.__scf.getState().turn === 0'), '难度 1 的电脑仍会正常应手（moveCount 2 → 轮回玩家）');

    // 回首页 → 滑条到 3 → 创建房间 → 等待页开关
    await ev(page, "document.getElementById('btn-leave').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='home'"), 'back home', 6000);
    await sleep(300);
    ok(await ev(page, "document.getElementById('ai-level').dataset.value === '1'"), '回首页后滑条仍记得 1');

    await dragSlider(0.5, 1);
    await ev(page, "document.getElementById('btn-create').click()");
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait screen', 8000);
    await sleep(300);
    const roomCode = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    ok(await ev(page, "document.getElementById('wait-threat').checked === true"), '等待页显示房主的「三连提示」开关 = 当前房间值（true）');
    ok(await ev(page, "!!document.getElementById('wait-threat').offsetParent"), '等待页开关可见（房主开局前可改）');

    // 等待页关闭三连提示 → 发 option → state 更新
    await ev(page, `(() => { const el=document.getElementById('wait-threat'); el.checked=false; el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await waitFor(() => ev(page, 'window.__scf.getState() && window.__scf.getState().threatHint === false'), 'option off applied', 6000);
    ok(true, '等待页关掉三连提示 → 服务器广播 threatHint=false');
    ok(await ev(page, "localStorage.getItem('scf-threat-hint') === '0'"), '等待页切换也更新 localStorage');
    await ev(page, `(() => { const el=document.getElementById('wait-threat'); el.checked=true; el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await waitFor(() => ev(page, 'window.__scf.getState() && window.__scf.getState().threatHint === true'), 'option on applied', 6000);

    // 客人加入 → 继承 true
    bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code: roomCode, name: '客人' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'guest joined game', 8000);
    st = await ev(page, 'window.__scf.getState()');
    ok(st.players.length === 2 && st.players[1].name === '客人' && st.threatHint === true, '客人加入 → 继承房主设的 threatHint=true');
    ok(await ev(page, "document.getElementById('hud-code-label').textContent === '房间'"), '双人房 HUD 仍显示「房间 房号」');

    // 刷新：记住滑条 3 / 开关 true
    await load();
    ok(await ev(page, "document.getElementById('ai-level').dataset.value === '3' && document.getElementById('ai-level-name').textContent === '困难'"), '刷新后滑条恢复上次的 3 / 困难');
    ok(await ev(page, "document.getElementById('opt-threat').checked === true"), '刷新后三连提示开关恢复上次的 开');

    // 手机触摸拖动（390×844 竖屏 · 触摸模拟）
    console.log('\nC) 手机触摸拖动难度滑条（390×844）');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await sleep(700);
    const mr = await sliderInfo();
    const mX = (f) => Math.round(mr.left + 12 + (mr.w - 24) * f);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mX(1), y: mr.top, id: 1 }] });
    for (let i = 1; i <= 8; i++) {
      await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(mX(1) + (mX(0.58) - mX(1)) * i / 8), y: mr.top, id: 1 }] });
      await sleep(20);
    }
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(300);
    si = await sliderInfo();
    ok(si.value === '2' && si.name === '普通', `手机触摸拖动滑条（390×844）→ 拖到中间磁吸到「普通」（value=${si.value}, name=${si.name}）`);
    ok(Math.abs(Number(si.frac) - 0.5) < 0.001, '手机触摸拖动后拇指停在 0.5');

    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mX(0.5), y: mr.top, id: 1 }] });
    for (let i = 1; i <= 8; i++) {
      await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(mX(0.5) + (mX(0) - mX(0.5)) * i / 8), y: mr.top, id: 1 }] });
      await sleep(20);
    }
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(300);
    si = await sliderInfo();
    ok(si.value === '1' && si.name === '简单', '手机再拖到最左 → 「简单」(1)');

    console.log(`\n开局选项测试全部通过（${passed} 项）`);
  } finally {
    try { if (bot) bot.close(); } catch {}
    try { if (chrome) chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
