'use strict';

/**
 * 柱子拾取精准度测试： node test/picking.test.js
 *  — 旧实现用半径 0.95、高 7.6 的隐形大圆柱做热区：视角一放低，前排热区会盖住后排的柱顶，
 *    点后排柱顶会选到前面一根。
 *  — 现在：先 raycast 真实可见几何体（柱身 0.16 / 柱帽 / 柱脚 / 棋子），没打中才用「柱顶附近 28px」
 *    的兜底（且要求柱顶从镜头看没被挡住）。
 *  — 验证：多个低俯仰角 + 多方位角下，对每根「柱顶可见」的柱子，点它柱顶的屏幕投影必须命中它自己；
 *    再真正用鼠标点一次柱顶，确认落子落在该柱。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8135;
const CDP_PORT = 9342;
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-pick-'));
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

    const loaded = page.waitEvent('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await loaded;
    await waitFor(() => ev(page, '!!window.__scf'), 'scf', 60000);
    await sleep(700);

    await ev(page, `document.getElementById('input-name').value='拾取测试'; document.getElementById('btn-create').click();`);
    await waitFor(() => ev(page, "window.__scf.getScreen()==='wait'"), 'wait');
    const code = await ev(page, "document.getElementById('wait-code').textContent.trim()");
    const bot = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((res, rej) => { bot.once('open', res); bot.once('error', rej); });
    bot.send(JSON.stringify({ type: 'join', code, name: '对手' }));
    await waitFor(() => ev(page, "window.__scf.getScreen()==='game'"), 'game');
    await sleep(1200);

    // 多个低俯仰角 + 方位角；极角接近 maxPolarAngle(1.476) 时几乎平视
    const cases = [
      { az: 0.672, polar: 1.45, dist: 18 },
      { az: 0.672, polar: 1.38, dist: 18 },
      { az: 0.2, polar: 1.45, dist: 18 },
      { az: 1.2, polar: 1.45, dist: 18 },
      { az: 2.0, polar: 1.45, dist: 18 },
      { az: 3.6, polar: 1.42, dist: 18 },
      { az: 0.672, polar: 1.13, dist: 18.6 }, // 默认视角
    ];

    for (const cs of cases) {
      await ev(page, `window.__scf.debugSetOrbit(${cs.az}, ${cs.polar}, ${cs.dist})`);
      await sleep(450);
      const rows = await ev(page, `(() => {
        const out = [];
        for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
          const p = window.__scf.topScreenPoint(x, z);
          const vis = window.__scf.topVisible(x, z);
          const hit = window.__scf.pickScreen(p.x, p.y);
          out.push({ x, z, vis, hit, key: x + ',' + z });
        }
        return out;
      })()`);
      const visible = rows.filter((r) => r.vis);
      const wrong = visible.filter((r) => r.hit !== r.key);
      console.log(`  az=${cs.az} polar=${cs.polar}: visible tops=${visible.length}, correct=${visible.length - wrong.length}` + (wrong.length ? `, WRONG: ${wrong.map((r) => r.key + '→' + r.hit).join(' ')}` : ''));
      ok(visible.length >= 4, `polar=${cs.polar} az=${cs.az}: 至少有 4 根柱顶可见（${visible.length}）`);
      ok(wrong.length === 0, `polar=${cs.polar} az=${cs.az}: 每根「柱顶可见」的柱子，点柱顶都命中它自己（${visible.length} 根）`);
    }

    // ---- 真实鼠标点击：在低视角下点一根柱子的柱顶 → 落子必须落在该柱 ----
    await ev(page, 'window.__scf.debugSetOrbit(0.672, 1.45, 18)');
    await sleep(450);
    const cands = await ev(page, `(() => {
      const out = [];
      for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
        if (!window.__scf.topVisible(x, z)) continue;
        const p = window.__scf.topScreenPoint(x, z);
        if (window.__scf.pickScreen(p.x, p.y) !== x + ',' + z) continue;
        out.push({ x, z, px: p.x, py: p.y });
      }
      return out;
    })()`);
    ok(cands.length > 0, `低视角下找到可点的柱顶候选（${cands.length} 根）`);
    // 选一个「不是贴着镜头前排」的（屏幕最上方 = 最远的那根更接近问题场景）
    cands.sort((a, b) => a.py - b.py);
    const target = cands[0];
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.px, y: target.py });
    await sleep(150);
    const hovered = await ev(page, 'window.__scf.getDebug().hover');
    ok(hovered === target.x + ',' + target.z, `鼠标移到柱顶 → 高亮的是目标柱 (${target.x},${target.z})（实际 ${hovered}）`);
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.px, y: target.py, button: 'left', clickCount: 1, buttons: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.px, y: target.py, button: 'left', clickCount: 1, buttons: 0 });
    await waitFor(() => ev(page, 'window.__scf.getState().moveCount === 1'), 'click top -> move');
    const lm = await ev(page, 'window.__scf.getState().lastMove');
    ok(lm.x === target.x && lm.z === target.z, `点目标柱顶 → 落子在目标柱 (${target.x},${target.z})（实际 ${lm.x},${lm.z}）`);

    console.log(`\n柱子拾取精准度测试全部通过（${passed} 项）`);
    bot.close();
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
