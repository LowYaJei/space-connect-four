'use strict';

/**
 * 联机协议端到端测试： node test/ws.test.js
 * 会自己启动一个临时端口上的服务器，模拟两位玩家完成一局。
 */
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');

const PORT = 8123;
const ROOT = path.join(__dirname, '..');
const URL = `ws://127.0.0.1:${PORT}/ws`;

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log('  ✓', label);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function connectClient() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const inbox = [];
    const waiters = [];

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const i = waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) {
        const w = waiters.splice(i, 1)[0];
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        inbox.push(msg);
      }
    });

    ws.on('open', () => resolve({
      ws,
      send: (o) => ws.send(JSON.stringify(o)),
      waitFor(pred, ms = 3000) {
        const i = inbox.findIndex(pred);
        if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
        return new Promise((res, rej) => {
          const w = { pred, resolve: res };
          w.timer = setTimeout(() => {
            const j = waiters.indexOf(w);
            if (j >= 0) waiters.splice(j, 1);
            rej(new Error('timeout waiting for message'));
          }, ms);
          waiters.push(w);
        });
      },
      close: () => ws.close(),
    }));

    ws.on('error', reject);
  });
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return;
    } catch { /* not ready */ }
    await sleep(100);
  }
  throw new Error('server did not start');
}

async function main() {
  // 注意：沙箱环境下不能用 pipe 捕获子进程输出，这里直接 ignore
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });

  try {
    await waitForServer();
    console.log('服务器已启动，开始联机测试');

    const a = await connectClient();
    const b = await connectClient();

    // --- 创建房间 ---
    a.send({ type: 'create', name: '甲' });
    const assignedA = await a.waitFor((m) => m.type === 'assigned');
    ok(assignedA.playerIndex === 0, '创建者被分配为白方（0）');
    const code = assignedA.code;
    ok(typeof code === 'string' && code.length === 5, `生成 5 位房间号：${code}`);

    const stateWaitA = await a.waitFor((m) => m.type === 'state' && m.status === 'waiting');
    ok(stateWaitA.code === code && stateWaitA.players.length === 1, '房间进入等待状态');

    // --- 加入不存在的房间 ---
    b.send({ type: 'join', code: 'ZZZZZ', name: '乙' });
    const err = await b.waitFor((m) => m.type === 'error');
    ok(/找不到/.test(err.message), '错误房间号得到友好提示');
    b.send({ type: 'leave' });

    // --- 加入房间 ---
    b.send({ type: 'join', code, name: '乙' });
    const assignedB = await b.waitFor((m) => m.type === 'assigned');
    ok(assignedB.playerIndex === 1, '加入者被分配为棕方（1）');

    const startA = await a.waitFor((m) => m.type === 'state' && m.status === 'playing');
    const startB = await b.waitFor((m) => m.type === 'state' && m.status === 'playing');
    ok(startA.board.length === 64 && startA.board.every((v) => v === 0), '对局开始时棋盘为空');
    ok(startA.turn === 0 && startB.turn === 0, '白方先手');
    ok(startA.players.length === 2, '两位玩家就位');

    // --- 白方落子 ---
    a.send({ type: 'move', x: 0, z: 0 });
    const afterMove = await a.waitFor((m) => m.type === 'state' && m.turn === 1);
    ok(afterMove.board[0] === 1, '白方棋子落在 (0,0,0)');
    ok(afterMove.lastMove && afterMove.lastMove.y === 0, '落子记录 y=0');
    await b.waitFor((m) => m.type === 'state' && m.turn === 1);

    // --- 现在轮到棕方，白方不能抢先落子 ---
    a.send({ type: 'move', x: 2, z: 0 });
    const err2 = await a.waitFor((m) => m.type === 'error');
    ok(/没到你的回合/.test(err2.message), '非当前回合的落子被拒绝');

    // --- 棕方落子 ---
    b.send({ type: 'move', x: 1, z: 0 });
    const afterB = await b.waitFor((m) => m.type === 'state' && m.turn === 0);
    ok(afterB.board[1] === 2, '棕方棋子落在 (1,0,0)');

    // --- 白方在同一柱上继续叠，最后由白方竖直四连 ---
    const seq = [
      ['a', 0, 0], ['b', 1, 0], ['a', 0, 0], ['b', 1, 0], ['a', 0, 0], ['b', 1, 0], ['a', 0, 0],
    ];
    void seq;
    // 已经走过: A(0,0)→y0, B(1,0)→y0
    // 继续: A(0,0)→y1, B(1,0)→y1, A(0,0)→y2, B(1,0)→y2, A(0,0)→y3 → 白方竖直四连
    let finalState = null;
    for (let step = 0; step < 5; step++) {
      const player = step % 2 === 0 ? a : b;
      player.send({ type: 'move', x: step % 2 === 0 ? 0 : 1, z: 0 });
      if (step < 4) {
        await a.waitFor((m) => m.type === 'state' && m.moveCount === afterB.moveCount + step + 1);
      } else {
        finalState = await a.waitFor((m) => m.type === 'state' && m.status === 'over');
      }
    }

    ok(finalState && finalState.status === 'over', '白方竖直四连 → 对局结束');
    ok(finalState.winner === 0, '胜者为白方');
    ok(Array.isArray(finalState.winLine) && finalState.winLine.length === 4, '广播了 4 个获胜格');
    ok(
      finalState.winLine.every(([x, , z]) => x === 0 && z === 0) &&
        new Set(finalState.winLine.map(([, y]) => y)).size === 4,
      '获胜线是同一柱上的 4 层'
    );

    // 结束后不能继续落子
    b.send({ type: 'move', x: 2, z: 2 });
    const err3 = await b.waitFor((m) => m.type === 'error');
    ok(/结束了/.test(err3.message), '对局结束后拒绝落子');

    // --- 再来一局（棕方点击，先手交换）---
    b.send({ type: 'rematch' });
    const rematch = await a.waitFor((m) => m.type === 'state' && m.status === 'playing' && m.moveCount === 0);
    ok(rematch.starter === 1 && rematch.turn === 1, '再来一局：先手交换为棕方');
    ok(rematch.board.every((v) => v === 0), '再来一局：棋盘清空');

    // --- 离开房间 ---
    a.close();
    const left = await b.waitFor((m) => m.type === 'opponentLeft');
    ok(!!left, '一方离开 → 另一方收到 opponentLeft');

    b.close();
    await sleep(120);

    const health = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
    ok(health.ok === true && health.rooms === 0, '房间结束后被正确回收');
    ok(health.lines === 76, '健康检查报告 76 条获胜线');

    console.log(`\n联机测试全部通过 (${passed} 项)`);
  } finally {
    server.kill();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
