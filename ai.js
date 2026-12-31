'use strict';

/**
 * 人机对战 AI —— 4×4×4 重力四子棋（空间四子棋）
 * ------------------------------------------------------------
 * 玩家执白先手（WHITE=1），电脑执棕（BROWN=2）。
 * 思路：
 *   1. 能一步赢 → 立刻赢；
 *   2. 否则做 α-β 迭代加深搜索（默认最多 6 ply，时间预算 ~600ms）；
 *   3. 叶子节点用「76 条获胜线的潜在线数」评估：3 子 60 分、2 子 8 分、1 子 1 分；
 *   4. 走法排序：能赢的最前 → 按走后局面评估排序（中间柱优先），提高剪枝效率。
 * 返回 { x, z } 列坐标；无路可走返回 null。
 */
const { CELLS, EMPTY, WHITE, BROWN, idx, LINES, lowestEmpty } = require('./game-logic');

const AI = BROWN;
const HUMAN = WHITE;

// 每条获胜线的 64 格索引；每个格子经过哪些线（快速判胜）
const LINES_I = LINES.map((line) => line.map(([x, y, z]) => idx(x, y, z)));
const LINES_BY_CELL = Array.from({ length: CELLS }, () => []);
for (const li of LINES_I) for (const c of li) LINES_BY_CELL[c].push(li);

// 16 根柱子，中间优先（用于走法排序 / 平局偏好）
const COLS = [];
for (let x = 0; x < 4; x++) {
  for (let z = 0; z < 4; z++) {
    COLS.push({ x, z, center: Math.hypot(x - 1.5, z - 1.5) });
  }
}
COLS.sort((a, b) => a.center - b.center || a.x - b.x || a.z - b.z);

const W = [0, 1, 8, 60, 0]; // 一条线上「只有自己」的棋子数 → 潜在价值（4 子已在落子时判胜）
const MATE = 100000;
const TIMEOUT = Symbol('ai-timeout');
let deadline = 0;

/** 假设 (x,y,z) 已经是 player 的子，检查是否成四连线 */
function isWinAt(board, x, y, z, player) {
  for (const li of LINES_BY_CELL[idx(x, y, z)]) {
    let ok = true;
    for (let k = 0; k < 4; k++) {
      if (board[li[k]] !== player) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

/** 从 player 视角评估整个局面（越大越好） */
function evaluate(board, player) {
  const opp = player === AI ? HUMAN : AI;
  let score = 0;
  for (let l = 0; l < LINES_I.length; l++) {
    const li = LINES_I[l];
    let a = 0;
    let h = 0;
    for (let k = 0; k < 4; k++) {
      const v = board[li[k]];
      if (v === player) a++;
      else if (v === opp) h++;
    }
    if (a && h) continue; // 双方都有子 → 这条线作废
    if (a) score += W[a];
    else if (h) score -= W[h];
  }
  return score;
}

/** 生成某方所有可下柱，并按「走完后的局面」降序排序 */
function orderedMoves(board, player) {
  const list = [];
  for (let i = 0; i < COLS.length; i++) {
    const col = COLS[i];
    const y = lowestEmpty(board, col.x, col.z);
    if (y < 0) continue;
    const cell = idx(col.x, y, col.z);
    board[cell] = player;
    const win = isWinAt(board, col.x, y, col.z, player);
    const score = win ? MATE : evaluate(board, player);
    board[cell] = EMPTY;
    list.push({ x: col.x, z: col.z, y, cell, win, score });
  }
  list.sort((a, b) => b.score - a.score);
  return list;
}

function negamax(board, depth, alpha, beta, player) {
  if ((++nodeCount & 255) === 0 && Date.now() > deadline) throw TIMEOUT;
  const moves = orderedMoves(board, player);
  if (!moves.length) return 0; // 棋盘满了 → 平局
  let best = -Infinity;
  const opp = player === AI ? HUMAN : AI;
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    board[mv.cell] = player;
    let score;
    if (mv.win) {
      score = MATE + depth * 100; // 越早赢分越高
    } else if (depth <= 1) {
      score = evaluate(board, player);
    } else {
      score = -negamax(board, depth - 1, -beta, -alpha, opp);
    }
    board[mv.cell] = EMPTY;
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

let nodeCount = 0;

/**
 * 选一手：返回 { x, z }；无棋可下返回 null。
 * @param {Uint8Array|number[]} board 64 格棋盘（0 空 / 1 白 / 2 棕）
 * @param {{ timeBudget?: number, maxDepth?: number }} [options]
 */
function chooseAiMove(board, options = {}) {
  const timeBudget = options.timeBudget != null ? options.timeBudget : 600;
  const maxDepth = options.maxDepth != null ? options.maxDepth : 6;
  const b = Uint8Array.from(board);

  const rootMoves = orderedMoves(b, AI);
  if (!rootMoves.length) return null;

  // 1) 能一步成四 → 直接赢
  if (rootMoves[0].win) return { x: rootMoves[0].x, z: rootMoves[0].z };

  deadline = Date.now() + timeBudget;
  nodeCount = 0;

  let best = rootMoves[0];
  let bestScore = -Infinity;

  for (let depth = 2; depth <= maxDepth; depth++) {
    let iterBest = null;
    let iterScore = -Infinity;
    let alpha = -Infinity;
    try {
      for (let i = 0; i < rootMoves.length; i++) {
        const mv = rootMoves[i];
        b[mv.cell] = AI;
        let score;
        if (mv.win) score = MATE + depth * 100;
        else if (depth <= 1) score = evaluate(b, AI);
        else score = -negamax(b, depth - 1, -Infinity, -alpha, HUMAN);
        b[mv.cell] = EMPTY;
        if (score > iterScore) { iterScore = score; iterBest = mv; }
        if (score > alpha) alpha = score;
      }
    } catch (e) {
      if (e !== TIMEOUT) throw e;
      if (iterBest) { best = iterBest; bestScore = iterScore; }
      break;
    }
    if (iterBest) { best = iterBest; bestScore = iterScore; }
    // 已找到必胜（或必败）→ 不用再深搜
    if (bestScore >= MATE - 10000) break;
    if (bestScore <= -MATE + 10000) break;
    if (Date.now() > deadline) break;
  }

  return { x: best.x, z: best.z };
}

module.exports = { chooseAiMove, evaluate, isWinAt, orderedMoves, MATE };
