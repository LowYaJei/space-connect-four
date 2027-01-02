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

/**
 * 难度档位（1 = 简单 / 2 = 普通 / 3 = 困难=原来的最高强度）
 *  - maxDepth / timeBudget：搜索深度与时间预算（低档搜得浅）
 *  - blunder：每步「不走最优」的概率；blunderTop：手滑时从「次优的前几个候选」里随机挑
 *    （不是随机乱下 —— 仍从搜索出的候选里选，只是偶尔看漏/走软）
 *  - 困难档：blunder = 0 → 和以前完全一样，总是走搜索最优解
 *  - 简单档更「送」：深度 2、70% 手滑 + 候选池放到 #2~#9 → 明显更容易被打败；
 *    普通档：深度 3、18% 手滑 + 池 4；困难不变 → 三档梯度拉开。
 */
const LEVELS = {
  1: { name: '简单', maxDepth: 2, timeBudget: 110, blunder: 0.7, blunderTop: 8 },
  2: { name: '普通', maxDepth: 3, timeBudget: 220, blunder: 0.18, blunderTop: 4 },
  3: { name: '困难', maxDepth: 6, timeBudget: 650, blunder: 0, blunderTop: 0 },
};
const DEFAULT_LEVEL = 3;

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
 * @param {{ level?: number, timeBudget?: number, maxDepth?: number, player?: number, rng?: () => number }} [options]
 *   level 1=简单 2=普通 3=困难（默认 3，即原来的最高强度）；player 默认棕方（AI），传 1 可让白方用同一套搜索（自对弈测试用）
 */
function chooseAiMove(board, options = {}) {
  const level = LEVELS[options.level] ? Number(options.level) : DEFAULT_LEVEL;
  const prof = LEVELS[level];
  const player = options.player === HUMAN ? HUMAN : AI;
  const opp = player === AI ? HUMAN : AI;
  const timeBudget = options.timeBudget != null ? options.timeBudget : prof.timeBudget;
  const maxDepth = options.maxDepth != null ? options.maxDepth : prof.maxDepth;
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const b = Uint8Array.from(board);

  const rootMoves = orderedMoves(b, player);
  if (!rootMoves.length) return null;

  // 1) 能一步成四 → 直接赢（所有难度都会）
  if (rootMoves[0].win) return { x: rootMoves[0].x, z: rootMoves[0].z };

  // 2) 对手有「一步赢」的快赢线路（3 子 + 1 个可落空位 —— 也就是三连提示会亮的局面）：
  //    不管哪个难度，都必须去堵一个空位（多个威胁就随机选一个），
  //    不然低难度的「手滑」在这种局面会看起来像放水。
  const oppWins = orderedMoves(b, opp).filter((m) => m.win);
  if (oppWins.length) {
    const pick = oppWins[Math.floor(rng() * oppWins.length)];
    return { x: pick.x, z: pick.z };
  }

  deadline = Date.now() + timeBudget;
  nodeCount = 0;

  let best = rootMoves[0];
  let bestScore = -Infinity;
  let lastScores = null; // 最近一轮「完整跑完」的根节点分数（用于低难度的 blunder）

  for (let depth = 2; depth <= maxDepth; depth++) {
    const iterScores = new Array(rootMoves.length).fill(-Infinity);
    let iterBest = null;
    let iterScore = -Infinity;
    let alpha = -Infinity;
    let completed = true;
    try {
      for (let i = 0; i < rootMoves.length; i++) {
        const mv = rootMoves[i];
        b[mv.cell] = player;
        let score;
        if (mv.win) score = MATE + depth * 100;
        else if (depth <= 1) score = evaluate(b, player);
        else score = -negamax(b, depth - 1, -Infinity, -alpha, opp);
        b[mv.cell] = EMPTY;
        iterScores[i] = score;
        if (score > iterScore) { iterScore = score; iterBest = mv; }
        if (score > alpha) alpha = score;
      }
    } catch (e) {
      if (e !== TIMEOUT) throw e;
      completed = false;
      if (iterBest) { best = iterBest; bestScore = iterScore; }
      break;
    }
    if (iterBest) { best = iterBest; bestScore = iterScore; }
    if (completed) lastScores = iterScores;
    // 已找到必胜（或必败）→ 不用再深搜
    if (bestScore >= MATE - 10000) break;
    if (bestScore <= -MATE + 10000) break;
    if (Date.now() > deadline) break;
  }

  // 难度：低档有概率「手滑」——不选最优，从次优的候选里随机挑（仍是搜索出的合理走法）
  if (prof.blunder > 0 && lastScores && rng() < prof.blunder) {
    const ranked = rootMoves
      .map((mv, i) => ({ mv, s: lastScores[i] }))
      .filter((x) => x.s > -Infinity)
      .sort((a, b2) => b2.s - a.s);
    const pool = ranked.slice(1, 1 + prof.blunderTop);
    if (pool.length) {
      const pick = pool[Math.floor(rng() * pool.length)];
      best = pick.mv;
    }
  }

  return { x: best.x, z: best.z };
}

module.exports = { chooseAiMove, evaluate, isWinAt, orderedMoves, MATE, LEVELS, DEFAULT_LEVEL };
