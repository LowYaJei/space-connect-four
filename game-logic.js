'use strict';

/**
 * 空间四子棋核心规则
 * ---------------------------------
 * 棋盘：4 × 4 × 4 的立方体网格。
 *   - 底面 4 × 4 = 16 根柱子（x, z）
 *   - 每根柱子从下往上最多堆 4 枚棋子（y = 0..3）
 *   - 重力：棋子只会落在该柱当前最下面的空位上
 * 胜负：任意一条由 4 格组成的直线被同一方占满即获胜。
 *   - 三个坐标轴方向的直线
 *   - 每个面（及所有平行截面）上的面对角线
 *   - 4 条立方体体对角线
 * 在 4×4×4 中，这样的获胜线一共有 76 条。
 */

const SIZE = 4;
const CELLS = SIZE * SIZE * SIZE; // 64
const EMPTY = 0;
const WHITE = 1;
const BROWN = 2;

/** 把 (x, y, z) 映射到 0..63 的一维索引 */
function idx(x, y, z) {
  return x + SIZE * (z + SIZE * y);
}

function inBounds(x, y, z) {
  return x >= 0 && x < SIZE && y >= 0 && y < SIZE && z >= 0 && z < SIZE;
}

/** 枚举 4×4×4 中所有长度为 4 的直线（76 条） */
function generateLines() {
  const lines = [];
  const dirs = [];

  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        // 每个方向只保留一个代表，避免正反方向重复计数
        if (dx < 0) continue;
        if (dx === 0 && dy < 0) continue;
        if (dx === 0 && dy === 0 && dz < 0) continue;
        dirs.push([dx, dy, dz]);
      }
    }
  }

  for (const [dx, dy, dz] of dirs) {
    for (let x = 0; x < SIZE; x++) {
      for (let y = 0; y < SIZE; y++) {
        for (let z = 0; z < SIZE; z++) {
          const cells = [];
          for (let t = 0; t < SIZE; t++) {
            const nx = x + dx * t;
            const ny = y + dy * t;
            const nz = z + dz * t;
            if (!inBounds(nx, ny, nz)) break;
            cells.push([nx, ny, nz]);
          }
          if (cells.length === SIZE) lines.push(cells);
        }
      }
    }
  }

  return lines;
}

const LINES = generateLines();

/** 扫描棋盘，返回**所有**被同一方占满的直线（一手同时连成多条时会有多条）；没有则返回 [] */
function findWinLines(board) {
  const out = [];
  for (const line of LINES) {
    const first = board[idx(line[0][0], line[0][1], line[0][2])];
    if (first === EMPTY) continue;
    let ok = true;
    for (let i = 1; i < line.length; i++) {
      const [x, y, z] = line[i];
      if (board[idx(x, y, z)] !== first) { ok = false; break; }
    }
    if (ok) out.push({ player: first, line });
  }
  return out;
}

/** 扫描棋盘，返回任意一条被同一方占满的直线；没有则返回 null（兼容旧调用） */
function findWinLine(board) {
  const wins = findWinLines(board);
  return wins.length ? wins[0] : null;
}

/** 该柱受重力影响、下一枚棋子会落到的层数；满了返回 -1 */
function lowestEmpty(board, x, z) {
  for (let y = 0; y < SIZE; y++) {
    if (board[idx(x, y, z)] === EMPTY) return y;
  }
  return -1;
}

/** 只检查「经过某一格」的直线 —— 一次落子后可用作快速判胜 */
function linesThrough(x, y, z) {
  return LINES.filter((line) => line.some((c) => c[0] === x && c[1] === y && c[2] === z));
}

module.exports = {
  SIZE,
  CELLS,
  EMPTY,
  WHITE,
  BROWN,
  idx,
  inBounds,
  LINES,
  generateLines,
  findWinLine,
  findWinLines,
  lowestEmpty,
  linesThrough,
};
