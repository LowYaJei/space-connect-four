'use strict';

/**
 * 视觉检查脚本（无头 Chrome + 单页 + Node 机器人对手）：
 *   node test/shot.js
 * 截图输出到 test/shots-visual/
 * 用途：调整房间/灯光/棋子/相机参数后快速看效果。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8129;
const CDP_PORT = 9337;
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
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(OUT)) if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT, f));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-shot-'));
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
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    page.listeners.push((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') console.log('PAGE EXCEPTION:', JSON.stringify(msg.params.exceptionDetails).slice(0, 800));
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        console.log('PAGE CONSOLE ERROR:', JSON.stringify(msg.params.args.map((a) => a.value || a.description)).slice(0, 800));
      }
    });
    const loaded = page.waitEvent('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf');
    await sleep(1200);

    let shotN = 0;
    async function shot(name) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      const f = path.join(OUT, `${String(++shotN).padStart(2, '0')}-${name}.png`);
      fs.writeFileSync(f, Buffer.from(data, 'base64'));
      console.log('shot', path.basename(f));
    }

    await shot('home');

    await ev(page, `document.getElementById('input-name').value='视觉检查'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    const bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '机器人' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game');
    await sleep(1600);
    await shot('game-default');

    async function clickColumn(x, z) {
      const pt = await ev(page, `window.__scf.findColumnPoint(${x},${z})`);
      if (!pt) throw new Error(`no visible point for column ${x},${z}`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1, buttons: 0 });
    }

    // 白方落子在 (3,3)；机器人（棕方）始终下 (0,3)
    for (let step = 1; step <= 5; step++) {
      if (step % 2 === 1) await clickColumn(3, 3);
      else bot.send(JSON.stringify({ type: 'move', x: 0, z: 3 }));
      await waitFor(() => ev(page, `window.__scf.getState().moveCount === ${step}`), 'count ' + step);
      await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'settle ' + step);
      await sleep(150);
      if (step === 2) await shot('after-two');
      if (step === 5) await shot('midgame');
    }

    // 第 6 手机器人继续 (0,3)，第 7 手白方 (3,3) 四连
    bot.send(JSON.stringify({ type: 'move', x: 0, z: 3 }));
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 6'), 'count 6');
    await waitFor(() => ev(page, 'window.__scf.getDebug().falling === 0'), 'settle 6');
    await clickColumn(3, 3);
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 7'), 'count 7');
    await waitFor(() => ev(page, "!document.getElementById('result').classList.contains('hidden')"), 'result');
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'tween');
    await sleep(700);
    await shot('win');
    console.log('camera after win:', JSON.stringify(await ev(page, 'window.__scf.getCamera()')));

    // 再来一局 → 换先；然后测缩放范围
    await ev(page, "document.getElementById('btn-rematch').click()");
    await waitFor(() => ev(page, 'window.__scf.getState().status === "playing" && window.__scf.getState().moveCount === 0'), 'rematch');
    await waitFor(() => ev(page, 'window.__scf.getDebug().rematchFx === null'), 'rematch flight', 8000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'rematch tween', 8000);
    await sleep(400);

    // 滚轮拉远到最大
    for (let i = 0; i < 10; i++) {
      await ev(page, `document.querySelector('canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: 600, deltaMode: 0, clientX: 720, clientY: 450, bubbles: true, cancelable: true }))`);
      await sleep(80);
    }
    await sleep(700);
    console.log('camera after zoom-out:', JSON.stringify(await ev(page, 'window.__scf.getCamera()')));
    await shot('zoom-out-max');

    // 滚轮拉近到最小
    for (let i = 0; i < 20; i++) {
      await ev(page, `document.querySelector('canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: -600, deltaMode: 0, clientX: 720, clientY: 450, bubbles: true, cancelable: true }))`);
      await sleep(60);
    }
    await sleep(700);
    console.log('camera after zoom-in:', JSON.stringify(await ev(page, 'window.__scf.getCamera()')));
    await shot('zoom-in-max');

    // 回到默认视角，然后拖到最低角度检查不穿模
    await ev(page, "document.getElementById('btn-reset-view').click()");
    await sleep(1200);
    for (let round = 0; round < 3; round++) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 400 });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 400, y: 400, button: 'left', clickCount: 1, buttons: 1 });
      for (let i = 1; i <= 16; i++) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 400 - i * 14, button: 'left', buttons: 1 });
        await sleep(12);
      }
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 176, button: 'left', clickCount: 1, buttons: 0 });
      await sleep(200);
    }
    await sleep(700);
    console.log('camera after orbit-low:', JSON.stringify(await ev(page, 'window.__scf.getCamera()')));
    await shot('orbit-low');

    // 重置后向下拖 → 镜头抬向俯视，验证俯仰可以自由转动
    await ev(page, "document.getElementById('btn-reset-view').click()");
    await sleep(1100);
    for (let round = 0; round < 4; round++) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500, y: 300 });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 500, y: 300, button: 'left', clickCount: 1, buttons: 1 });
      for (let i = 1; i <= 16; i++) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500, y: 300 + i * 14, button: 'left', buttons: 1 });
        await sleep(12);
      }
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 500, y: 524, button: 'left', clickCount: 1, buttons: 0 });
      await sleep(200);
    }
    await sleep(700);
    console.log('camera after orbit-high:', JSON.stringify(await ev(page, 'window.__scf.getCamera()')));
    await shot('orbit-high');
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
