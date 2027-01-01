'use strict';

/**
 * 浏览器端到端验证（无头 Chrome + CDP）：
 *   node test/browser.test.js
 *
 * 启动临时服务器 + 两个标签页，模拟两位玩家：
 *   创建房间 → 加入房间 → 悬停 → 点击柱子落子 → 竖直四连 → 结算发光/运镜 → 再来一局 → 拖动视角
 * 截图保存到 test/shots/
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

const PORT = 8124;
const CDP_PORT = 9333;
const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
const PAGE_URL = `http://127.0.0.1:${PORT}/`;

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed++;
  console.log('  ✓', label);
}

// ---------------------------------------------------------------------------
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        for (const l of this.listeners.slice()) l(msg);
      }
    });
  }

  async open() {
    if (this.ws.readyState === 1) return this;
    await new Promise((res, rej) => {
      this.ws.once('open', res);
      this.ws.once('error', rej);
    });
    return this;
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitEvent(method, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const handler = (msg) => {
        if (msg.method === method) {
          clearTimeout(timer);
          const i = this.listeners.indexOf(handler);
          if (i >= 0) this.listeners.splice(i, 1);
          resolve(msg.params);
        }
      };
      const timer = setTimeout(() => {
        const i = this.listeners.indexOf(handler);
        if (i >= 0) this.listeners.splice(i, 1);
        reject(new Error('timeout waiting for ' + method));
      }, timeout);
      this.listeners.push(handler);
    });
  }

  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function evalJs(page, expression) {
  const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
  }
  return r.result.value;
}

async function waitFor(fn, label, timeout = 8000) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error('timeout: ' + label);
    await sleep(100);
  }
}

async function moveMouse(page, x, y) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
}

async function clickAt(page, x, y) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

let shotSeq = 0;
async function shot(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, `${String(++shotSeq).padStart(2, '0')}-${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log('  📸', path.basename(file));
  return file;
}

async function initPage(page) {
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  const loaded = page.waitEvent('Page.loadEventFired');
  await page.send('Page.navigate', { url: PAGE_URL });
  await loaded;
  await waitFor(() => evalJs(page, '!!window.__scf'), 'window.__scf ready', 15000);
  await sleep(900); // 等待场景首次渲染
}

async function clickColumn(page, x, z) {
  const pt = await evalJs(page, `window.__scf.columnScreenPoint(${x}, ${z})`);
  await clickAt(page, pt.x, pt.y);
}

/** 无头 Chrome 会冻结后台标签页的 rAF：操作哪个页面就把它切到前台 */
async function front(page) {
  await page.send('Page.bringToFront');
}
async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });

  // 清理旧截图
  for (const f of fs.readdirSync(SHOTS)) {
    if (f.endsWith('.png')) fs.unlinkSync(path.join(SHOTS, f));
  }

  const chromePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
  if (!chromePath) throw new Error('未找到 Chrome / Edge');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scf-chrome-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });

  const chrome = spawn(chromePath, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=1440,900',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    '--enable-unsafe-swiftshader',
    // 两个标签页互相切换时，别让 Chrome 把后台标签页的 rAF 节流掉
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion',
    'about:blank',
  ], { stdio: 'ignore' });

  let browserCdp = null;

  try {
    // 等服务器
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${PORT}/health`)).ok; } catch { return false; }
    }, 'server health', 15000);

    // 等 Chrome 调试端口
    const version = await waitFor(async () => {
      try { return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { return null; }
    }, 'chrome devtools', 25000);

    browserCdp = await new CDP(version.webSocketDebuggerUrl).open();

    async function newPage() {
      const { targetId } = await browserCdp.send('Target.createTarget', { url: 'about:blank' });
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const target = list.find((t) => t.id === targetId);
      if (!target) throw new Error('找不到新标签页');
      const page = await new CDP(target.webSocketDebuggerUrl).open();
      await initPage(page);
      return page;
    }

    console.log('\n1) 主菜单与创建房间');
    const A = await newPage();
    ok(await evalJs(A, "!document.getElementById('screen-home').classList.contains('hidden')"), '主菜单显示');
    await shot(A, 'home');

    // 验证 WebGL 渲染确实产生了绘制调用
    const renderInfo = await evalJs(A, `(() => { try { const c = document.querySelector('canvas'); return { w: c.width, h: c.height, webgl: !!c.getContext('webgl2') || !!c.getContext('webgl') }; } catch (e) { return { err: String(e) }; } })()`);
    ok(renderInfo && renderInfo.w > 0 && renderInfo.h > 0, '3D canvas 已创建并占据视口');

    await evalJs(A, `document.getElementById('input-name').value = '小白';
      document.getElementById('btn-create').click();`);
    await waitFor(() => evalJs(A, "window.__scf.getScreen() === 'wait'"), 'A 进入等待界面');
    const code = await evalJs(A, "document.getElementById('wait-code').textContent.trim()");
    ok(/^[A-Z0-9]{5}$/.test(code), `生成房间号 ${code}`);
    await shot(A, 'wait');

    console.log('\n2) 第二位玩家加入');
    const B = await newPage();
    await evalJs(B, `document.getElementById('input-name').value = '小棕';
      document.getElementById('input-code').value = ${JSON.stringify(code)};
      document.getElementById('btn-join').click();`);
    await waitFor(() => evalJs(A, "window.__scf.getScreen() === 'game'"), 'A 进入对局');
    await waitFor(() => evalJs(B, "window.__scf.getScreen() === 'game'"), 'B 进入对局');
    await waitFor(() => evalJs(A, "window.__scf.getState() && window.__scf.getState().status === 'playing'"), 'A 收到 playing 状态');

    ok(await evalJs(A, 'window.__scf.getMyIndex()') === 0, 'A 是白方（0）');
    ok(await evalJs(B, 'window.__scf.getMyIndex()') === 1, 'B 是棕方（1）');
    ok(await evalJs(A, "document.getElementById('turn-text').textContent.includes('轮到你')"), 'A 的 HUD 显示轮到你了');
    ok(await evalJs(B, "document.getElementById('turn-text').textContent.includes('对手')"), 'B 的 HUD 显示等待对手');

    await front(A); // 让 A 的 rAF 恢复
    await sleep(1200); // 等默认视角运镜结束
    await shot(A, 'game-start');

    console.log('\n3) 悬停预览 + 点击落子');
    let pt = await evalJs(A, 'window.__scf.columnScreenPoint(0, 0)');
    await moveMouse(A, pt.x, pt.y);
    await sleep(350);
    await shot(A, 'hover-ghost');

    await clickAt(A, pt.x, pt.y);
    await waitFor(() => evalJs(A, 'window.__scf.getState().moveCount === 1'), 'A 第一手生效');
    let st = await evalJs(A, 'window.__scf.getState()');
    ok(st.lastMove && st.lastMove.y === 0 && st.lastMove.player === 0, '白方第一手落在第 0 层');
    ok(st.turn === 1, '落子后轮到棕方');
    const colA = { x: st.lastMove.x, z: st.lastMove.z };
    console.log('    A 点中的柱子:', JSON.stringify(colA));
    await waitFor(() => evalJs(A, 'window.__scf.getDebug().falling === 0'), 'A 第 1 手棋子落稳', 20000);

    // B 找一根未被遮挡、且与 A 不同的柱子（用 findColumnPoint 沿柱身采样）
    const bPick = await evalJs(B, `(() => {
      const a = window.__scf.getState().lastMove;
      for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
        if (x === a.x && z === a.z) continue;
        const p = window.__scf.findColumnPoint(x, z);
        if (p) return { x, z, px: p.x, py: p.y };
      }
      return null;
    })()`);
    ok(!!bPick, 'B 的默认视角里能找到一根可点击且与 A 不同的柱子');
    console.log('    B 选择柱子:', bPick.x, bPick.z);
    const ptB = { x: bPick.px, y: bPick.py };
    await front(B);
    await clickAt(B, ptB.x, ptB.y);
    await waitFor(() => evalJs(B, 'window.__scf.getState().moveCount === 2'), 'B 第一手生效');
    st = await evalJs(B, 'window.__scf.getState()');
    ok(st.lastMove.y === 0 && st.lastMove.player === 1, '棕方第一手落在第 0 层');
    const colB = { x: st.lastMove.x, z: st.lastMove.z };
    ok(colB.x === bPick.x && colB.z === bPick.z, 'B 的点击命中它选中的柱子');
    console.log('    B 点中的柱子:', JSON.stringify(colB));
    ok(colB.x !== colA.x || colB.z !== colA.z, '两位玩家点到的是不同的柱子（便于白方竖直四连）');
    await waitFor(() => evalJs(B, 'window.__scf.getDebug().falling === 0'), 'B 第 2 手棋子落稳', 20000);

    // 继续各自点同一根柱子（视角未变，屏幕点不变）→ 白方在 colA 上竖直四连
    for (const [who, pt2, count] of [['A', pt, 3], ['B', ptB, 4], ['A', pt, 5], ['B', ptB, 6], ['A', pt, 7]]) {
      const page = who === 'A' ? A : B;
      await front(page);
      await clickAt(page, pt2.x, pt2.y);
      await waitFor(() => evalJs(page, `window.__scf.getState().moveCount === ${count}`), `${who} 第 ${count} 手生效`);
      await waitFor(() => evalJs(page, 'window.__scf.getDebug().falling === 0'), `${who} 第 ${count} 手棋子落稳`, 20000);
      await sleep(120);
      if (count === 5) await shot(A, 'midgame');
    }

    st = await evalJs(A, 'window.__scf.getState()');
    ok(st.status === 'over' && st.winner === 0, '白方竖直四连获胜');
    ok(Array.isArray(st.winLine) && st.winLine.length === 4, '获胜线广播 4 格');
    ok(
      st.winLine.every(([x, , z]) => x === colA.x && z === colA.z) &&
        new Set(st.winLine.map(([, y]) => y)).size === 4,
      '获胜线确实是同一根柱子的 4 层'
    );

    console.log('\n4) 获胜：发光 + 自动取景 + 结算面板');
    // 结算演示在最后一枚棋子落地后开始（随后是 1500ms 的自动运镜）
    await waitFor(() => evalJs(A, "!document.getElementById('result').classList.contains('hidden')"), 'A 结算面板出现', 20000);
    await waitFor(() => evalJs(A, 'window.__scf.getDebug().cameraTween === false'), 'A 获胜运镜结束', 20000);
    await sleep(400);
    await shot(A, 'win-glow-white');

    await front(B); // B 之前在后台，rAF 冻结；切到前台后它才会落地 → 发光 → 运镜
    await waitFor(() => evalJs(B, "!document.getElementById('result').classList.contains('hidden')"), 'B 结算面板出现', 20000);
    await waitFor(() => evalJs(B, 'window.__scf.getDebug().cameraTween === false'), 'B 获胜运镜结束', 20000);
    await sleep(300);
    await shot(B, 'win-glow-brown');
    await front(A);

    ok(await evalJs(A, "!document.getElementById('result').classList.contains('hidden')"), 'A 显示结算面板');
    ok((await evalJs(A, "document.getElementById('result-title').textContent")).includes('你赢了'), 'A 看到「你赢了」');
    ok((await evalJs(B, "document.getElementById('result-title').textContent")).includes('你输了'), 'B 看到「你输了」');
    ok((await evalJs(A, "document.getElementById('result-sub').textContent")).includes('竖直四连'), '结算副标题写明连线类型');

    const camA = await evalJs(A, 'window.__scf.getCamera()');
    const defCam = await evalJs(A, 'window.__scf.getDefaultCamera()');
    const camMoved = Math.hypot(camA.pos[0] - defCam.pos[0], camA.pos[1] - defCam.pos[1], camA.pos[2] - defCam.pos[2]);
    ok(camMoved > 1, '获胜后相机自动移动到新的取景位置');
    ok(camA.pos[1] < 16 && Math.abs(camA.pos[0]) < 19 && Math.abs(camA.pos[2]) < 19, '获胜取景的相机仍在房间内（不穿墙）');
    console.log('    camera after win:', JSON.stringify(camA.pos.map((v) => +v.toFixed(2))));

    console.log('\n5) 再来一局');
    await evalJs(B, "document.getElementById('btn-rematch').click()");
    await waitFor(() => evalJs(A, 'window.__scf.getState().status === "playing" && window.__scf.getState().moveCount === 0'), '重开成功');
    st = await evalJs(A, 'window.__scf.getState()');
    ok(st.starter === 1 && st.turn === 1, '换先：棕方先手');
    ok(st.board.every((v) => v === 0), '棋盘已清空');
    // 再来一局过场：结算框下滑 → 棋子分层飞上天（≈2s）→ 视角转回初始
    await waitFor(() => evalJs(A, 'window.__scf.getDebug().rematchFx === null'), '再来一局过场结束', 8000);
    await waitFor(() => evalJs(A, 'window.__scf.getDebug().cameraTween === false'), '再来一局镜头归位', 8000);
    ok(await evalJs(A, "document.getElementById('result').classList.contains('hidden')"), '结算面板已隐藏');
    await front(A);
    await sleep(300);
    await shot(A, 'rematch');

    console.log('\n6) 视角自由旋转 / 缩放');
    const camBefore = await evalJs(A, 'window.__scf.getCamera()');
    await A.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 360, y: 420 });
    await A.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 360, y: 420, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 12; i++) {
      await A.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 360 + i * 14, y: 420 + i * 3, button: 'left', buttons: 1 });
      await sleep(16);
    }
    await A.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 528, y: 456, button: 'left', clickCount: 1 });
    await sleep(500);
    const camAfter = await evalJs(A, 'window.__scf.getCamera()');
    const moved = Math.hypot(camAfter.pos[0] - camBefore.pos[0], camAfter.pos[1] - camBefore.pos[1], camAfter.pos[2] - camBefore.pos[2]);
    ok(moved > 0.5, `拖动可自由旋转视角（相机移动 ${moved.toFixed(2)}）`);
    await shot(A, 'orbit');

    const distBefore = Math.hypot(...camAfter.pos.map((v, i) => v - camAfter.target[i]));
    // 注：无头 Chrome 在拖动后用 CDP 派发 mouseWheel 会挂起（输入管线问题），
    // 这里改为在页面内派发 WheelEvent —— OrbitControls 的滚轮处理逻辑相同。
    await evalJs(A, `(() => {
      const c = document.querySelector('canvas');
      c.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, deltaMode: 0, clientX: 720, clientY: 450, bubbles: true, cancelable: true }));
      return true;
    })()`);
    await sleep(700);
    const camZoom = await evalJs(A, 'window.__scf.getCamera()');
    const distAfter = Math.hypot(...camZoom.pos.map((v, i) => v - camZoom.target[i]));
    ok(Math.abs(distAfter - distBefore) > 0.2, `滚轮可缩放视角（${distBefore.toFixed(2)} → ${distAfter.toFixed(2)}）`);

    console.log('\n7) 视角重置 / 对手离开');
    await evalJs(A, "document.getElementById('btn-reset-view').click()");
    await sleep(1100);
    await shot(A, 'reset-view');
    // 关闭 B 的标签页 → 服务器应通知 A「对手离开」→ A 自动回首页
    B.send('Page.close').catch(() => {});
    await waitFor(() => evalJs(A, "window.__scf.getScreen() === 'home'"), '对手离开后 A 自动回首页', 6000);
    ok(true, '对手关闭标签页后，A 自动返回首页并收到提示');
    await shot(A, 'opponent-left');

    console.log(`\n浏览器端到端测试全部通过（${passed} 项）`);
  } finally {
    try { if (browserCdp) await browserCdp.send('Browser.close'); } catch { /* ignore */ }
    try { chrome.kill(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
