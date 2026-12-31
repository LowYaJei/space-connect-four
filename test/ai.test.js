'use strict';

/**
 * 人机 AI 测试： node test/ai.test.js
 *  - 一步能赢必须赢
 *  - 对方一步能赢必须挡
 *  - 返回的走法一定合法（柱子没满）
 *  - 真打：对随机对手 / 对「一步贪心」对手的胜率
 */
const { CELLS, EMPTY, WHITE, BROWN, idx, lowestEmpty, findWinLine } = require('../game-logic');
const { chooseAiMove } = require('../ai');

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed++;
  console.log('  ✓', label);
}
const place = (b, x, y, z, p) => { b[idx(x, y, z)] = p; };

function randomMove(board) {
  const cols = [];
  for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) if (lowestEmpty(board, x, z) >= 0) cols.push({ x, z });
  return cols[Math.floor(Math.random() * cols.length)];
}

function legalMoves(board) {
  const out = [];
  for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) if (lowestEmpty(board, x, z) >= 0) out.push(x + ',' + z);
  return out;
}

function winsAt(board, player) {
  const out = [];
  for (const key of legalMoves(board)) {
    const [x, z] = key.split(',').map(Number);
    const y = lowestEmpty(board, x, z);
    const c = idx(x, y, z);
    board[c] = player;
    if (findWinLine(board)) out.push(key);
    board[c] = EMPTY;
  }
  return out;
}

// 「一步贪心」对手：赢 → 挡 → 选走后评估最好的（没有搜索）
function greedyMove(board, player) {
  const w = winsAt(board, player);
  if (w.length) { const [x, z] = w[0].split(',').map(Number); return { x, z }; }
  const opp = player === WHITE ? BROWN : WHITE;
  const blocks = winsAt(board, opp);
  if (blocks.length) { const [x, z] = blocks[0].split(',').map(Number); return { x, z }; }
  // 简单评分：每条线自己独占的棋子数加权
  const scoreAfter = (m) => {
    const y = lowestEmpty(board, m.x, m.z);
    const c = idx(m.x, y, m.z);
    board[c] = player;
    let s = 0;
    for (const line of require('../game-logic').LINES) {
      let a = 0, h = 0;
      for (const [x, yy, z] of line) { const v = board[idx(x, yy, z)]; if (v === player) a++; else if (v === opp) h++; }
      if (a && !h) s += [0, 1, 8, 60, 0][a];
      else if (h && !a) s -= [0, 1, 8, 60, 0][h];
    }
    board[c] = EMPTY;
    return s;
  };
  let best = null, bs = -Infinity;
  for (const key of legalMoves(board)) {
    const [x, z] = key.split(',').map(Number);
    const s = scoreAfter({ x, z });
    if (s > bs) { bs = s; best = { x, z }; }
  }
  return best;
}

function playGame(whiteFn, brownFn) {
  const board = new Uint8Array(CELLS);
  let turn = WHITE;
  for (let ply = 0; ply < 64; ply++) {
    const m = turn === WHITE ? whiteFn(board, WHITE) : brownFn(board, BROWN);
    if (!m) return -1;
    const y = lowestEmpty(board, m.x, m.z);
    board[idx(m.x, m.y === undefined ? y : m.y, m.z)] = turn;
    if (findWinLine(board)) return turn;
    if (board.every((v) => v !== 0)) return -1;
    turn = turn === WHITE ? BROWN : WHITE;
  }
  return -1;
}

// ---------- 1) 一步赢 ----------
console.log('\n1) 战术：一步能赢必须赢');
{
  const b = new Uint8Array(CELLS);
  place(b, 1, 0, 1, BROWN); place(b, 1, 1, 1, BROWN); place(b, 1, 2, 1, BROWN);
  const m = chooseAiMove(b, { timeBudget: 500 });
  ok(m && m.x === 1 && m.z === 1, `3 子在柱 (1,1) → 补第 4 子取胜（返回 ${m && (m.x + ',' + m.z)}）`);
}
{
  // 横线差一子：白方在 y=0,z=2 有 3 连（x=0..2），AI 在 x=3 处补（若 AI 自己也能赢则优先自己赢）
  const b = new Uint8Array(CELLS);
  place(b, 0, 0, 2, BROWN); place(b, 1, 0, 2, BROWN); place(b, 2, 0, 2, BROWN);
  const m = chooseAiMove(b, { timeBudget: 500 });
  ok(m && m.x === 3 && m.z === 2, `3 子横线 (y=0,z=2) → 落在 (3,2) 获胜（返回 ${m && (m.x + ',' + m.z)}）`);
}

// ---------- 2) 必须挡 ----------
console.log('\n2) 战术：对手一步能赢必须挡');
{
  const b = new Uint8Array(CELLS);
  place(b, 2, 0, 0, WHITE); place(b, 2, 1, 0, WHITE); place(b, 2, 2, 0, WHITE);
  const m = chooseAiMove(b, { timeBudget: 500 });
  ok(m && m.x === 2 && m.z === 0, `白方 3 子在柱 (2,0) → AI 必须挡 (2,0)（返回 ${m && (m.x + ',' + m.z)}）`);
}
{
  // 白方底层横向 3 连（y=0,z=1,x=0..2，合法摆法），唯一堵点 (3,1)
  const b = new Uint8Array(CELLS);
  place(b, 0, 0, 1, WHITE); place(b, 1, 0, 1, WHITE); place(b, 2, 0, 1, WHITE);
  const m = chooseAiMove(b, { timeBudget: 500 });
  ok(m && m.x === 3 && m.z === 1, `白方 3 子横线 → AI 必须挡 (3,1)（返回 ${m && (m.x + ',' + m.z)}）`);
}

// ---------- 3) 合法性 ----------
console.log('\n3) 走法合法性');
{
  let allLegal = true;
  let fullBoard = new Uint8Array(CELLS).fill(WHITE);
  ok(chooseAiMove(fullBoard, { timeBudget: 100 }) === null, '棋盘下满 → 返回 null');
  const board = new Uint8Array(CELLS);
  for (let g = 0; g < 12; g++) {
    const legal = legalMoves(board);
    if (!legal.length) break;
    // 随机走 2 步再让 AI 选
    const r1 = randomMove(board);
    place(board, r1.x, lowestEmpty(board, r1.x, r1.z), r1.z, WHITE);
    if (findWinLine(board)) break;
    const legal2 = legalMoves(board);
    if (!legal2.length) break;
    const m = chooseAiMove(board, { timeBudget: 150 });
    if (!m || lowestEmpty(board, m.x, m.z) < 0) { allLegal = false; break; }
    place(board, m.x, lowestEmpty(board, m.x, m.z), m.z, BROWN);
    if (findWinLine(board)) break;
  }
  ok(allLegal, '随机局面下 AI 每次都能给出合法的落子');
}

// ---------- 4) 真打：对随机 / 对贪心 ----------
console.log('\n4) 棋力：对随机 / 对一步贪心');
{
  let w = 0, l = 0, d = 0;
  const N = 12;
  for (let g = 0; g < N; g++) {
    const r = playGame((b) => randomMove(b), (b) => chooseAiMove(b, { timeBudget: 200 }));
    if (r === BROWN) w++; else if (r === WHITE) l++; else d++;
  }
  ok(w === N, `对随机对手 ${N} 局：${w} 胜 ${l} 负 ${d} 平`);
}
{
  let w = 0, l = 0, d = 0;
  const N = 6;
  for (let g = 0; g < N; g++) {
    const r = playGame((b) => greedyMove(b, WHITE), (b) => chooseAiMove(b, { timeBudget: 400 }));
    if (r === BROWN) w++; else if (r === WHITE) l++; else d++;
  }
  ok(w === N, `对「一步贪心」对手 ${N} 局：${w} 胜 ${l} 负 ${d} 平`);
}
{
  // 响应时间：单步不超过 ~1.2s
  const b = new Uint8Array(CELLS);
  place(b, 1, 0, 1, WHITE); place(b, 2, 0, 2, BROWN);
  const t = Date.now();
  chooseAiMove(b, { timeBudget: 650 });
  const ms = Date.now() - t;
  ok(ms < 1200, `单步思考耗时 ${ms}ms（预算 650ms）`);
}

console.log(`\nAI 测试全部通过（${passed} 项）`);
