'use strict';

// 规则自检： node test/logic.test.js
const assert = require('assert');
const L = require('../game-logic.js');

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log('  ✓', label);
}

console.log('空间四子棋 · 规则测试');
ok(L.LINES.length === 76, '共 76 条获胜直线');

const cats = { axis: 0, face: 0, body: 0 };
const seen = new Set();
for (const line of L.LINES) {
  const d = [0, 1, 2].map((i) => Math.sign(line[1][i] - line[0][i]));
  const nz = d.filter((v) => v !== 0).length;
  if (nz === 1) cats.axis++;
  else if (nz === 2) cats.face++;
  else cats.body++;

  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      assert.ok(!line[i].every((v, k) => v === line[j][k]), '直线内不能有重复格子');
    }
  }
  const key = line.map((c) => c.join(',')).join('|');
  assert.ok(!seen.has(key), '不能有重复直线');
  seen.add(key);
}
ok(cats.axis === 48, '轴向直线 48 条');
ok(cats.face === 24, '面对角线 24 条');
ok(cats.body === 4, '体对角线 4 条');

{
  const b = new Uint8Array(64);
  for (let y = 0; y < 4; y++) b[L.idx(2, y, 1)] = L.WHITE;
  const win = L.findWinLine(b);
  ok(!!win && win.player === L.WHITE, '柱子竖直四连 → 获胜');
}

{
  const b = new Uint8Array(64);
  for (let i = 0; i < 4; i++) b[L.idx(i, i, i)] = L.BROWN;
  ok(!!L.findWinLine(b), '体对角线四连 → 获胜');
}

{
  const b = new Uint8Array(64);
  for (let i = 0; i < 4; i++) b[L.idx(i, 0, i)] = L.WHITE;
  ok(!!L.findWinLine(b), '面对角线四连 → 获胜');
}

{
  const b = new Uint8Array(64);
  for (let i = 0; i < 4; i++) b[L.idx(0, 0, i)] = L.WHITE;
  ok(!!L.findWinLine(b), '底行水平四连 → 获胜');
}

{
  const b = new Uint8Array(64);
  for (let i = 0; i < 3; i++) b[L.idx(i, 0, 0)] = L.WHITE;
  ok(!L.findWinLine(b), '只有三连不算赢');
}

{
  const b = new Uint8Array(64);
  for (let i = 0; i < 4; i++) b[L.idx(i, 1, 1)] = i % 2 ? L.WHITE : L.BROWN;
  ok(!L.findWinLine(b), '混合颜色的直线不算赢');
}

{
  const b = new Uint8Array(64);
  ok(L.lowestEmpty(b, 0, 0) === 0, '空柱落子落在第 0 层');
  b[L.idx(0, 0, 0)] = L.WHITE;
  ok(L.lowestEmpty(b, 0, 0) === 1, '已有一枚时落在第 1 层');
  b[L.idx(0, 1, 0)] = L.BROWN;
  b[L.idx(0, 2, 0)] = L.WHITE;
  ok(L.lowestEmpty(b, 0, 0) === 3, '已有三枚时落在第 3 层');
  b[L.idx(0, 3, 0)] = L.BROWN;
  ok(L.lowestEmpty(b, 0, 0) === -1, '四层放满 → 该柱不可再落子');
}

{
  ok(L.linesThrough(0, 0, 0).length === 7, '角格经过 7 条获胜线（3 轴 + 3 面对角 + 1 体对角）');
  ok(L.linesThrough(1, 1, 1).length === 7, '中心格经过 7 条获胜线');
  ok(L.linesThrough(0, 1, 1).length === 4, '棱上格经过 4 条获胜线');
}

console.log(`\n全部通过 (${passed} 项)`);
