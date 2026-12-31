'use strict';

/**
 * HTTP 轮询传输测试： node test/http.test.js
 *  — 为什么需要它：有些公网隧道（如 tunnelmole）只代理 HTTP、不支持 WebSocket。
 *    客户端 WS 连不上时会自动降级成 HTTP 长轮询（/api/action + /api/poll），
 *    服务端把每个 HTTP 客户端包装成「假 ws」复用同一套房间逻辑。
 *
 *  A. 协议层（node fetch）：建房 → 加入 → 落子 → 判胜 → 再来一局 → 离开
 *  B. 浏览器层：注入一个「握手必失败」的假 WebSocket → 页面自动降级 HTTP → 完成建房/加入/落子
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8133;
const CDP_PORT = 9340;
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-http-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  let chrome = null;

  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');

    // ================= A. 协议层（node fetch） =================
    console.log('\nA) HTTP 轮询协议（node fetch）');
    const base = `http://127.0.0.1:${PORT}`;
    const idA = 'httpA' + Date.now();
    const idB = 'httpB' + Date.now();
    async function act(id, msg) {
      const r = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...msg }) });
      return (await r.json()).messages || [];
    }
    async function poll(id, t = 15000) {
      const r = await fetch(base + '/api/poll?id=' + encodeURIComponent(id), { signal: AbortSignal.timeout(t + 5000) });
      return (await r.json()).messages || [];
    }
    const lastState = (ms) => ms.filter((m) => m.type === 'state').pop();

    const createMsgs = await act(idA, { type: 'create', name: '甲' });
    ok(createMsgs.some((m) => m.type === 'assigned') && createMsgs.some((m) => m.type === 'state'), 'POST /api/action create → assigned + state');
    const code = lastState(createMsgs).code;
    ok(/^[A-Z0-9]{5}$/.test(code), '拿到 5 位房间号 ' + code);

    const joinMsgs = await act(idB, { type: 'join', code, name: '乙' });
    ok(lastState(joinMsgs).status === 'playing', 'join → 对局开始 (playing)');
    const aAfterJoin = await poll(idA);
    ok(lastState(aAfterJoin).status === 'playing' && lastState(aAfterJoin).turn === 0, 'A 轮询拿到 playing / 轮到 A');

    // 长轮询：B 的 poll 挂起，A 落子后立即收到
    const pendingPoll = poll(idB);
    await sleep(400);
    await act(idA, { type: 'move', x: 3, z: 3 });
    const bGot = await pendingPoll;
    ok(lastState(bGot).moveCount === 1 && lastState(bGot).turn === 1, '长轮询：A 落子后 B 的挂起 poll 立即收到新 state');
    ok(JSON.stringify(lastState(bGot).lastMove) === JSON.stringify({ x: 3, y: 0, z: 3, player: 0 }), 'lastMove 正确 (3,0,3,白)');

    let st = null;
    const seq = [['B', idB, 0, 3], ['A', idA, 3, 3], ['B', idB, 0, 3], ['A', idA, 3, 3], ['B', idB, 0, 3], ['A', idA, 3, 3]];
    for (const [who, id, x, z] of seq) st = lastState(await act(id, { type: 'move', x, z }));
    ok(st && st.status === 'over' && st.winner === 0 && st.winLine && st.winLine.length === 4, '白方竖直四连 → over / winner 0 / winLine 4');
    ok(st.moveCount === 7, 'moveCount = 7');

    const rm = await act(idA, { type: 'rematch' });
    ok(lastState(rm).status === 'playing' && lastState(rm).starter === 1, 'rematch → 交换先手');

    const bad = await act(idB, { type: 'join', code: 'ZZZZZ', name: 'x' });
    ok(bad.some((m) => m.type === 'error'), '加入不存在的房间 → error 消息');

    await act(idB, { type: 'leave' });
    const leftMsg = await poll(idA);
    ok(leftMsg.some((m) => m.type === 'opponentLeft'), 'B leave → A 轮询收到 opponentLeft');

    // ================= B. 浏览器：自动降级 =================
    console.log('\nB) 浏览器：WebSocket 失败 → 自动降级 HTTP');
    chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; } }, 'cdp', 25000);
    const browser = await new CDP(version.webSocketDebuggerUrl).open();
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const tgt = list.find((x) => x.id === targetId);
    const page = await new CDP(tgt.webSocketDebuggerUrl).open();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    // 注入：第一次 new WebSocket(...'/ws') 返回一个「握手失败」的假对象（模拟不支持 WS 的隧道）
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const RealWS = window.WebSocket;
        let used = 0;
        window.WebSocket = function (url, protos) {
          if (String(url).indexOf('/ws') >= 0 && used === 0) {
            used++;
            const ls = {};
            const fake = { readyState: 3, addEventListener: (t, fn) => { (ls[t] = ls[t] || []).push(fn); }, send() {}, close() {} };
            setTimeout(() => { (ls.close || []).forEach((fn) => fn({})); }, 60);
            return fake;
          }
          return new RealWS(url, protos);
        };
        window.WebSocket.OPEN = 1;
      })();`,
    });

    const loaded = page.waitEvent('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000);
    await sleep(1200);
    const dbg0 = await ev(page, 'window.__scf.getDebug()');
    ok(dbg0.transport === 'http', 'WS 握手失败 → 自动降级为 HTTP 轮询 (transport=' + dbg0.transport + ')');

    await ev(page, `document.getElementById('input-name').value='甲'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait screen');
    const code2 = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    ok(/^[A-Z0-9]{5}$/.test(code2), 'HTTP 模式建房成功，房间号 ' + code2);

    // 对手用正常 WebSocket 加入（两种传输共用同一套房间逻辑）
    const bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code: code2, name: '乙' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game screen');
    await sleep(1200);
    ok((await ev(page, 'window.__scf.getState().status')) === 'playing', '对手 WS 加入 → 页面(HTTP)进入 game / playing');

    // 页面用鼠标点击落子（走 HTTP action）
    const pt = await ev(page, 'window.__scf.findColumnPoint(3,3)');
    ok(!!pt, '找到可点击的柱子 (3,3)');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 0 });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'move via http click');
    ok((await ev(page, 'window.__scf.getState().lastMove.x')) === 3, 'HTTP 模式下点击柱子 → 落子成功 (3,3)');

    // 对手走一步 → 页面通过 poll 收到
    bot.send(JSON.stringify({ type: 'move', x: 0, z: 3 }));
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 2'), 'bot move via http poll');
    ok((await ev(page, 'window.__scf.getState().turn')) === 0, '对手落子 → 页面通过轮询收到 state（回轮到白方）');

    // 对手离开 → 页面收到 opponentLeft → 回首页
    bot.close();
    await waitFor(() => ev(page, "window.__scf.getScreen()==='home'"), 'back home after opponent left');
    ok(true, '对手离开 → 页面收到 opponentLeft 并回首页');

    console.log(`\nHTTP 轮询传输测试全部通过（${passed} 项）`);
  } finally {
    try { if (chrome) chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
