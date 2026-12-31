'use strict';
/**
 * 快速截图（调试用）： node test/quick-shot.js [outName]
 * 启动临时服务器 + 无头 Chrome → 开房 → 机器人加入 → 默认视角截图 → test/shots-visual/quick-<name>.png
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8130;
const CDP_PORT = 9338;
const ROOT = path.join(__dirname, '..');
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
  return r.result.value;
}
async function waitFor(fn, label, timeout = 20000) { const s = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - s > timeout) throw new Error('timeout ' + label); await sleep(100); } }

async function main() {
  const name = process.argv[2] || 'quick';
  const VW = Number(process.argv[4]) || 1440;
  const VH = Number(process.argv[5]) || 900;
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-quick-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; } }, 'cdp', 25000);
    const browser = await new CDP(version.webSocketDebuggerUrl).open();
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const tgt = list.find((x) => x.id === targetId);
    const page = await new CDP(tgt.webSocketDebuggerUrl).open();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1, mobile: false });
    page.listeners.push((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') console.log('PAGE EXCEPTION:', JSON.stringify(msg.params.exceptionDetails).slice(0, 500));
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') console.log('CONSOLE ERROR:', JSON.stringify(msg.params.args.map((a) => a.value || a.description)).slice(0, 500));
    });
    const loaded = page.waitEvent('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/${process.argv[3] || ''}` });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf', 90000);
    await sleep(700);
    await ev(page, `document.getElementById('input-name').value='快速'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    const bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '机器人' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game');
    await sleep(1600);
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    const f = path.join(OUT, `quick-${name}.png`);
    fs.writeFileSync(f, Buffer.from(data, 'base64'));
    console.log('saved', f);

    // 拉到最远 + 横向旋转的穿模检查
    for (let i = 0; i < 10; i++) {
      await ev(page, `document.querySelector('canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: 600, deltaMode: 0, clientX: 720, clientY: 450, bubbles: true, cancelable: true }))`);
      await sleep(60);
    }
    await sleep(700);
    async function snap(tag) {
      const { data: d } = await page.send('Page.captureScreenshot', { format: 'png' });
      const ff = path.join(OUT, `quick-${name}-${tag}.png`);
      fs.writeFileSync(ff, Buffer.from(d, 'base64'));
      console.log('saved', ff);
    }
    await snap('zoommax');
    for (let k = 0; k < 2; k++) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500, y: 450 });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 500, y: 450, button: 'left', clickCount: 1, buttons: 1 });
      for (let i = 1; i <= 20; i++) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500 + i * 12, y: 450 + i * 1, button: 'left', buttons: 1 });
        await sleep(12);
      }
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 740, y: 470, button: 'left', clickCount: 1, buttons: 0 });
      await sleep(500);
      await snap('zoommax-rot' + (k + 1));
    }

    // 对角方向（墙角）机位，最远距离 — 排查墙角穿模
    for (const az of [Math.PI / 4, 3 * Math.PI / 4, 5 * Math.PI / 4, 7 * Math.PI / 4]) {
      const camPos = await ev(page, `window.__scf.debugSetOrbit(${az}, 1.15, 32)`);
      await sleep(500);
      await snap('diag' + Math.round((az * 180) / Math.PI));
      console.log('diag', Math.round((az * 180) / Math.PI), JSON.stringify(camPos));
      if (Math.abs(az - Math.PI / 4) < 0.01) {
        const r = await page.send('Page.captureScreenshot', {
          format: 'png',
          clip: { x: 600, y: 10, width: 300, height: 420, scale: 3 },
        });
        fs.writeFileSync(path.join(OUT, `quick-${name}-corner-hi.png`), Buffer.from(r.data, 'base64'));
        console.log('saved hi-res corner');
      }
    }

    // 宽屏验证：加载后把视口改成 1600×864（宽高比 1.85），再放到最远视角
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 864, deviceScaleFactor: 1, mobile: false });
    await sleep(800);
    await ev(page, 'window.__scf.debugSetOrbit(0.672, 1.13, 32)');
    await sleep(500);
    await snap('wide-zoommax');
    for (const az2 of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
      await ev(page, `window.__scf.debugSetOrbit(${az2}, 1.13, 32)`);
      await sleep(400);
      await snap('wide-az' + Math.round((az2 * 180) / Math.PI));
    }
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
