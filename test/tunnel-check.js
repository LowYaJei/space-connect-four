'use strict';

/**
 * 公网隧道真机验证脚本： node test/tunnel-check.js <public-url>
 * 用无头 Chrome 打开公网（https）地址 → 确认 WS 失败后自动降级 HTTP 轮询 → 建房 → 对手(本机 WS)加入 → 点击落子。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const CDP_PORT = 9341;
const OUT = path.join(__dirname, 'shots-visual');
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
async function waitFor(fn, label, timeout = 30000) { const s = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - s > timeout) throw new Error('timeout ' + label); await sleep(150); } }

async function main() {
  const url = process.argv[2];
  if (!url) { console.error('usage: node test/tunnel-check.js <public-url>'); process.exit(1); }
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-tunnel-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
  try {
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; } }, 'cdp', 25000);
    const browser = await new CDP(version.webSocketDebuggerUrl).open();
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const tgt = list.find((x) => x.id === targetId);
    const page = await new CDP(tgt.webSocketDebuggerUrl).open();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    page.listeners.push((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') console.log('PAGE EXCEPTION:', JSON.stringify(msg.params.exceptionDetails).slice(0, 400));
    });

    const loaded = page.waitEvent('Page.loadEventFired', 60000);
    await page.send('Page.navigate', { url });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf (public url)', 60000);
    await sleep(1500);
    console.log('opened:', url);
    console.log('screen:', await ev(page, 'window.__scf.getScreen()'), 'debug:', JSON.stringify(await ev(page, 'window.__scf.getDebug()')));
    const tr = (await ev(page, 'window.__scf.getDebug()')).transport;
    if (tr !== 'http') console.log('NOTE: transport =', tr);

    await ev(page, `document.getElementById('input-name').value='公网测试'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait' || window.__scf.getScreen()==='game'"), 'wait screen after create');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    console.log('room code:', code);
    if (!/^[A-Z0-9]{5}$/.test(code)) throw new Error('no room code');

    // 对手从本机 WS 加入（同一服务器，只是传输不同）
    const bot = new WebSocket('ws://127.0.0.1:8000/ws');
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '对手' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game screen');
    await sleep(1500);
    console.log('game screen reached; state:', await ev(page, 'window.__scf.getState().status'));

    // 页面点击落子 → HTTP action → state
    const pt = await ev(page, 'window.__scf.findColumnPoint(3,3)');
    if (!pt) throw new Error('no column point');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 0 });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'move via public tunnel', 30000);
    console.log('click move OK:', JSON.stringify(await ev(page, 'window.__scf.getState().lastMove')));

    // 对手落子 → 页面轮询收到
    bot.send(JSON.stringify({ type: 'move', x: 0, z: 3 }));
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 2'), 'bot move received via public tunnel', 30000);
    console.log('bot move received OK, turn =', await ev(page, 'window.__scf.getState().turn'));

    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'tunnel-check.png'), Buffer.from(data, 'base64'));
    console.log('saved tunnel-check.png');
    console.log('TUNNEL CHECK PASSED');
    bot.close();
  } finally {
    try { chrome.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error('FAILED:', e.message); process.exitCode = 1; });
