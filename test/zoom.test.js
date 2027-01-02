'use strict';

/**
 * 视角缩放（推远范围扩大 + 不穿墙）测试： node test/zoom.test.js
 *   - 房间横向放大（ROOM_HALF 19 → 27）后，默认视角下滚轮能拉到的最远距离从 ~20.4 → ~29.3
 *   - 拉到最远时：镜头仍在房间内（|x|,|z| < 27、y < 16），四面墙与天花板仍可见（没穿模、没被隐藏）
 *   - 最远距离处绕四个方位转一圈：仍全部在墙内、墙全部可见
 *   - 棋盘在屏幕上明显变小（四角列投影的包围盒 ~默认的 65%）
 *   - 再滚回近处（到 MIN_ZOOM=13.5）
 *   - 截图 test/shots-visual/zoom-max-game.png
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8173;
const CDP_PORT = 9374;
const ROOM_HALF = 27; // 与 game.js 的 ROOM_HALF 一致
const CEIL_Y = 16;
const MIN_ZOOM = 13.5;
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
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}
async function waitFor(fn, label, timeout = 20000) { const s = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - s > timeout) throw new Error('timeout ' + label); await sleep(80); } }

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-zoom-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });

  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; } }, 'health');
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; } }, 'cdp', 25000);
    const browser = await new CDP(version.webSocketDebuggerUrl).open();
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    let tgt = null;
    for (let i = 0; i < 60 && !tgt; i++) { try { const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); tgt = list.find((x) => x.id === targetId); } catch {} if (!tgt) await sleep(100); }
    if (!tgt) throw new Error('no target');
    const page = await new CDP(tgt.webSocketDebuggerUrl).open();
    await page.send('Page.enable'); await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const loaded = page.waitEvent('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000);
    await sleep(700);

    const dbg = () => ev(page, 'window.__scf.getDebug()');
    const camera = () => ev(page, 'window.__scf.getCamera()');
    const distOf = (c) => Math.hypot(c.pos[0] - c.target[0], c.pos[1] - c.target[1], c.pos[2] - c.target[2]);
    async function shot(name) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(data, 'base64'));
      console.log('  📸', name + '.png');
    }
    async function wheel(deltaY, times, gap = 85) {
      for (let i = 0; i < times; i++) {
        await ev(page, `(() => { const c = document.querySelector('canvas'); c.dispatchEvent(new WheelEvent('wheel', { deltaY: ${deltaY}, deltaMode: 0, clientX: 720, clientY: 450, bubbles: true, cancelable: true })); return true; })()`);
        await sleep(gap);
      }
    }
    // 棋盘四角列（底层棋心）投影包围盒
    async function boardBox() {
      const xs = [], ys = [];
      for (const [x, z] of [[0, 0], [3, 0], [0, 3], [3, 3]]) {
        const p = await ev(page, `window.__scf.cellScreen(${x},0,${z})`);
        xs.push(p.x); ys.push(p.y);
      }
      return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }

    // 进入人机对局（默认视角）
    console.log('\nA) 默认视角（未缩放）');
    await ev(page, `document.getElementById('input-name').value='缩放测试'; document.getElementById('btn-solo').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game', 10000);
    await waitFor(() => ev(page, 'window.__scf.getDebug().cameraTween === false'), 'start tween', 12000);
    await sleep(600);
    const cam0 = await camera();
    const dist0 = distOf(cam0);
    const d0 = await dbg();
    console.log('   默认：dist=' + dist0.toFixed(2), 'pos=' + JSON.stringify(cam0.pos.map((v) => +v.toFixed(2))), 'maxDistance=' + d0.cameraLimits.maxDistance);
    ok(dist0 > 18 && dist0 < 19.5, `初始视角距离 ≈18.6（实际 ${dist0.toFixed(2)}）`);
    ok(d0.cameraLimits.maxDistance > 28 && d0.cameraLimits.maxDistance < 30.5, `默认方位下允许的最远距离 ≈29.3（实际 ${d0.cameraLimits.maxDistance}；旧房间约 20.4）`);
    ok(d0.wallsVisible.every((v) => v === true) && d0.ceilingVisible === true, '默认视角：四面墙 + 天花板都可见');
    const box0 = await boardBox();
    console.log('   棋盘屏幕包围盒：', JSON.stringify({ w: +box0.w.toFixed(0), h: +box0.h.toFixed(0) }));

    console.log('\nB) 滚轮一路拉远到最大');
    await wheel(400, 40, 80);
    await sleep(600);
    let cam = await camera();
    let dist = distOf(cam);
    let d = await dbg();
    console.log('   拉远后：dist=' + dist.toFixed(2), 'pos=' + JSON.stringify(cam.pos.map((v) => +v.toFixed(2))), 'limit=' + JSON.stringify(d.cameraLimits));
    ok(dist > 28 && dist < 30.5, `可以拉到 ~29.3（原 ~20.4）：实际 ${dist.toFixed(2)}（×${(dist / dist0).toFixed(2)}）`);
    ok(Math.abs(cam.pos[0]) < ROOM_HALF && Math.abs(cam.pos[2]) < ROOM_HALF, `镜头水平仍在墙内（|x|=${Math.abs(cam.pos[0]).toFixed(2)}, |z|=${Math.abs(cam.pos[2]).toFixed(2)} < ${ROOM_HALF}）`);
    ok(cam.pos[1] < CEIL_Y && cam.pos[1] > 10, `镜头仍在天花板下（y=${cam.pos[1].toFixed(2)} < ${CEIL_Y}）`);
    const horizT = Math.hypot(cam.pos[0] - cam.target[0], cam.pos[2] - cam.target[2]);
    ok(horizT <= ROOM_HALF - 0.4, `水平距目标 ${horizT.toFixed(2)} ≤ 墙面留 0.45 余量（${(ROOM_HALF - 0.45).toFixed(2)}）`);
    ok(d.wallsVisible.every((v) => v === true) && d.ceilingVisible === true, '拉到最远：四面墙 + 天花板仍全部可见（没有穿墙/没有墙面被隐藏）');
    const box1 = await boardBox();
    const ratio = Math.max(box1.w / box0.w, box1.h / box0.h);
    console.log('   拉远后棋盘包围盒：', JSON.stringify({ w: +box1.w.toFixed(0), h: +box1.h.toFixed(0) }), '比例', ratio.toFixed(2));
    ok(ratio < 0.78 && ratio > 0.5, `棋盘在屏幕上明显变小（包围盒 ×${ratio.toFixed(2)} ≈ ${(100 * ratio).toFixed(0)}%）`);
    await shot('zoom-max-game');

    console.log('\nC) 最远距离下绕四个方位转一圈 → 仍在墙内、墙都可见');
    const dx = cam.pos[0] - cam.target[0], dy = cam.pos[1] - cam.target[1], dz = cam.pos[2] - cam.target[2];
    const r0 = Math.hypot(dx, dy, dz), polar = Math.acos(dy / r0), az0 = Math.atan2(dx, dz);
    for (const daz of [90, 180, 270, 0]) {
      const az = az0 + daz * Math.PI / 180;
      await ev(page, `window.__scf.debugSetOrbit(${az}, ${polar}, ${r0})`);
      await sleep(320);
      const c = await camera();
      const dd = await dbg();
      const inside = Math.abs(c.pos[0]) < ROOM_HALF && Math.abs(c.pos[2]) < ROOM_HALF && c.pos[1] < CEIL_Y && c.pos[1] > -2.8;
      const walls = dd.wallsVisible.every((v) => v === true);
      ok(inside && walls && dd.ceilingVisible === true, `方位 +${daz}°：镜头 (${c.pos.map((v) => v.toFixed(1)).join(', ')}) 仍在房间内，墙+天花板全可见`);
    }

    console.log('\nD) 再滚回近处（MIN_ZOOM）');
    await wheel(-400, 40, 80);
    await sleep(600);
    cam = await camera();
    dist = distOf(cam);
    console.log('   滚回后：dist=' + dist.toFixed(2));
    ok(Math.abs(dist - MIN_ZOOM) < 0.35, `能缩回最近 ${MIN_ZOOM}（实际 ${dist.toFixed(2)}）`);
    const d4 = await dbg();
    ok(d4.wallsVisible.every((v) => v === true), '近处：四面墙仍可见');

    console.log(`\n视角缩放（推远范围扩大 + 不穿墙）测试全部通过（${passed} 项）`);
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
