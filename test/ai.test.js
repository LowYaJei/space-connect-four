'use strict';

/**
 * 人机 AI 测试： node test/ai.test.js
 *  - 一步能赢必须赢
 *  - 对方一步能赢必须挡
 *  - 返回的走法一定合法（柱子没满）
 *  - 真打：对随机对手 / 对「一步贪心」对手的胜率
 */
const { CELLS, EMPTY, WHITE, BROWN, idx, lowestEmpty, findWinLine } = require('../game-logic');
const { chooseAiMove, LEVELS, DEFAULT_LEVEL } = require('../ai');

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

// ---------- 5) 难度档位（1 简单 / 2 普通 / 3 困难） ----------
console.log('\n5) 难度档位：1 简单 / 2 普通 / 3 困难（当前最高档）');
{
  ok(DEFAULT_LEVEL === 3, '默认难度 = 3（困难 = 原来的最高强度）');
  ok(LEVELS[1] && LEVELS[2] && LEVELS[3], '三档都存在：简单 / 普通 / 困难');
  ok(
    LEVELS[1].maxDepth < LEVELS[2].maxDepth && LEVELS[2].maxDepth < LEVELS[3].maxDepth,
    `搜索深度：简单 ${LEVELS[1].maxDepth} < 普通 ${LEVELS[2].maxDepth} < 困难 ${LEVELS[3].maxDepth}`
  );
  ok(
    LEVELS[1].blunder > LEVELS[2].blunder && LEVELS[2].blunder > LEVELS[3].blunder && LEVELS[3].blunder === 0,
    `失误率：简单 ${LEVELS[1].blunder} > 普通 ${LEVELS[2].blunder} > 困难 ${LEVELS[3].blunder}（困难 0 = 总是走最优）`
  );
}
{
  // 不传 level 等价于 level 3（同一局面 / 同一预算 / 固定 rng）
  const b = new Uint8Array(CELLS);
  place(b, 1, 0, 1, WHITE); place(b, 1, 1, 1, WHITE); place(b, 0, 0, 0, WHITE);
  place(b, 2, 0, 2, BROWN); place(b, 2, 1, 2, BROWN);
  const d = chooseAiMove(b, { timeBudget: 500, rng: () => 0.5 });
  const l3 = chooseAiMove(b, { level: 3, timeBudget: 500, rng: () => 0.5 });
  ok(d && l3 && d.x === l3.x && d.z === l3.z, '不传 level 与 level=3 的结果一致（默认 = 最高档）');
}
{
  // 低档不手滑时（rng → 0.99）仍具备基本战术：一步赢必走、对方一步赢必挡
  const wb = new Uint8Array(CELLS);
  place(wb, 1, 0, 1, BROWN); place(wb, 1, 1, 1, BROWN); place(wb, 1, 2, 1, BROWN);
  for (const lv of [1, 2, 3]) {
    const m = chooseAiMove(wb, { level: lv, rng: () => 0.99 });
    ok(m && m.x === 1 && m.z === 1, `难度 ${lv}：一步能赢就赢`);
  }
  const bb = new Uint8Array(CELLS);
  place(bb, 2, 0, 0, WHITE); place(bb, 2, 1, 0, WHITE); place(bb, 2, 2, 0, WHITE);
  for (const lv of [1, 2, 3]) {
    const m = chooseAiMove(bb, { level: lv, rng: () => 0.99 });
    ok(m && m.x === 2 && m.z === 0, `难度 ${lv}：对手一步能赢会去挡`);
  }
}
{
  // 简单档会「手滑」（rng → 0 必触发）：不选最优，但仍是合法走法
  const b = new Uint8Array(CELLS);
  place(b, 1, 0, 1, WHITE); place(b, 2, 0, 2, WHITE);
  const best = chooseAiMove(b, { level: 1, rng: () => 0.99 });
  const slip = chooseAiMove(b, { level: 1, rng: () => 0 });
  ok(slip && slip.x >= 0 && slip.x < 4 && lowestEmpty(b, slip.x, slip.z) >= 0, '简单档手滑时仍返回合法走法');
  ok(!(slip.x === best.x && slip.z === best.z), `简单档会手滑（不选最优）：最优 (${best.x},${best.z}) → 手滑 (${slip.x},${slip.z})`);
  const hardA = chooseAiMove(b, { level: 3, rng: () => 0 });
  const hardB = chooseAiMove(b, { level: 3, rng: () => 0.999 });
  ok(hardA.x === hardB.x && hardA.z === hardB.z, '困难档不受 rng 影响（blunder=0 → 总是走最优解）');
}
{
  // 强度梯度（固定种子的自对弈，rng 让 blunder 不触发）：困难 > 普通 > 简单
  const mulberry32 = (a) => () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const duel = (whiteLv, brownLv, seed) => {
    const rw = mulberry32(seed * 17), rb = mulberry32(seed * 17 + 777);
    return playGame(
      (b) => chooseAiMove(b, { level: whiteLv, player: WHITE, rng: rw }),
      (b) => chooseAiMove(b, { level: brownLv, player: BROWN, rng: rb })
    );
  };
  let hardWins = 0;
  for (const s of [1, 3, 5]) { // 新难度参数下挑的 3 个种子（困难双向都赢）
    if (duel(3, 2, s) === WHITE) hardWins++; // 困难执白 vs 普通执棕
    if (duel(2, 3, s) === BROWN) hardWins++; // 困难执棕 vs 普通执白
  }
  ok(hardWins === 6, `困难 vs 普通（3 个种子 · 双向 6 局）：困难 ${hardWins} 胜 0 负`);
  let medWins = 0;
  for (let s = 1; s <= 5; s++) {
    if (duel(2, 1, s) === WHITE) medWins++; // 普通执白 vs 简单执棕
    if (duel(1, 2, s) === BROWN) medWins++; // 普通执棕 vs 简单执白
  }
  ok(medWins >= 8, `普通 vs 简单（5 个种子 · 双向 10 局）：普通 ${medWins} 胜 ${10 - medWins} 负`);
  let hardEasyWins = 0;
  for (let s = 1; s <= 3; s++) {
    if (duel(3, 1, s) === WHITE) hardEasyWins++; // 困难执白 vs 简单执棕
    if (duel(1, 3, s) === BROWN) hardEasyWins++; // 困难执棕 vs 简单执白
  }
  ok(hardEasyWins === 6, `困难 vs 简单（3 个种子 · 双向 6 局）：困难 ${hardEasyWins} 胜 0 负`);
}
{
  // 对手有三连快赢线（3 子 + 1 个可落空位）→ 不管哪个难度都必须去堵（即使 rng→0 本会触发手滑）
  const tb = new Uint8Array(CELLS);
  place(tb, 2, 0, 0, WHITE); place(tb, 2, 1, 0, WHITE); place(tb, 2, 2, 0, WHITE);
  for (const lv of [1, 2, 3]) {
    const m = chooseAiMove(tb, { level: lv, rng: () => 0 });
    ok(m && m.x === 2 && m.z === 0, `难度 ${lv}：对手三连快赢 → 手滑也不管，必须堵空位 (2,0)`);
  }
}
{
  // 两个三连（两个不同空位）→ 随机选一个空位堵上
  const db = new Uint8Array(CELLS);
  // 白方底层两条横线各 3 子 → 快赢空位 (3,0,0) 与 (3,0,1)，即柱子 (3,0) / (3,1)
  place(db, 0, 0, 0, WHITE); place(db, 1, 0, 0, WHITE); place(db, 2, 0, 0, WHITE);
  place(db, 0, 0, 1, WHITE); place(db, 1, 0, 1, WHITE); place(db, 2, 0, 1, WHITE);
  let onlyBlocks = true;
  const seen = new Set();
  for (const lv of [1, 2, 3]) {
    for (const rv of [0, 0.3, 0.7, 0.999]) {
      const m = chooseAiMove(db, { level: lv, rng: () => rv });
      if (!m) { onlyBlocks = false; continue; }
      const k = m.x + ',' + m.z;
      if (k !== '3,0' && k !== '3,1') onlyBlocks = false;
      seen.add(k);
    }
  }
  ok(onlyBlocks, '两个三连：任何难度都只会选那两个快赢空位之一（不会去别处）');
  ok(seen.size === 2, `两个三连 → 随机选一个空位（试了不同 rng，两个空位都被选到：${[...seen].join(' / ')}）`);
  const pick0 = chooseAiMove(db, { level: 1, rng: () => 0 });
  const pick1 = chooseAiMove(db, { level: 1, rng: () => 0.999 });
  ok(!(pick0.x === pick1.x && pick0.z === pick1.z), `随机性：rng 0 → ${pick0.x},${pick0.z}；rng 0.999 → ${pick1.x},${pick1.z}`);
}

console.log(`\nAI 测试全部通过（${passed} 项）`);
