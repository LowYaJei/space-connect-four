'use strict';

/**
 * 空间四子棋 — 联机服务器
 * ---------------------------------
 *  - 静态托管 public/ 下的客户端
 *  - WebSocket (/ws) 负责房间、轮流落子、判胜与状态同步
 *  - 服务器是权威：所有落子都在服务器校验后广播
 *
 * 启动： node server.js
 * 环境变量： PORT（默认 8000）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const {
  SIZE,
  CELLS,
  EMPTY,
  WHITE,
  BROWN,
  idx,
  LINES,
  findWinLine,
  findWinLines,
  lowestEmpty,
} = require('./game-logic');
const { chooseAiMove, LEVELS: AI_LEVELS } = require('./ai');

const PORT = Number(process.env.PORT) || 8000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------------------------------------------------------------------------
// 静态文件服务
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size, lines: LINES.length }));
      return;
    }

    // ---- 客户端错误上报（手机内置浏览器黑屏排查）：POST 写日志，GET 查看最近 40 条 ----
    if (url.pathname === '/api/client-error' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 20000) req.destroy(); });
      req.on('end', () => {
        try {
          const e = JSON.parse(body || '{}');
          const rec = {
            at: new Date().toISOString(),
            message: String(e.message || '').slice(0, 600),
            extra: e.extra || null,
            quality: String(e.quality || '').slice(0, 20),
            ua: String(e.ua || '').slice(0, 260),
          };
          clientErrors.push(rec);
          if (clientErrors.length > 40) clientErrors.shift();
          console.log(`[client-error] ${rec.message} | quality=${rec.quality} | ${rec.ua.slice(0, 90)}`);
        } catch { /* ignore */ }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end('{"ok":true}');
      });
      return;
    }
    if (url.pathname === '/api/client-errors') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(clientErrors));
      return;
    }

    // ---- HTTP 轮询传输（给不支持 WebSocket 的公网隧道用，如 tunnelmole）；WS 仍走 /ws ----
    if (url.pathname === '/api/action' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 20000) req.destroy(); });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        try {
          const msg = JSON.parse(body || '{}');
          const id = String(msg.id || '').slice(0, 80);
          if (!id || typeof msg.type !== 'string') { res.writeHead(400); res.end(JSON.stringify({ messages: [] })); return; }
          const conn = getHttpConn(id);
          conn.lastSeen = Date.now();
          dispatch(conn, msg);
          res.writeHead(200);
          res.end(JSON.stringify({ messages: takeHttpMessages(conn) }));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ messages: [] }));
        }
      });
      return;
    }

    if (url.pathname === '/api/poll' && req.method === 'GET') {
      const id = String(url.searchParams.get('id') || '').slice(0, 80);
      if (!id) { res.writeHead(400); res.end('bad id'); return; }
      const conn = getHttpConn(id);
      conn.lastSeen = Date.now();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      const respond = (messages) => {
        if (res.writableEnded) return;
        res.writeHead(200);
        res.end(JSON.stringify({ messages }));
      };
      if (conn.queue.length) { respond(takeHttpMessages(conn)); return; }
      let done = false;
      const waiter = (messages) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (conn.waiter === waiter) conn.waiter = null;
        respond(messages);
      };
      conn.waiter = waiter;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        if (conn.waiter === waiter) conn.waiter = null;
        respond([]);
      }, 20000);
      req.on('close', () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (conn.waiter === waiter) conn.waiter = null;
      });
      return;
    }

    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';

    const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
    if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      });
      res.end(data);
    });
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error');
  }
});

// ---------------------------------------------------------------------------
// 房间与游戏状态
// ---------------------------------------------------------------------------
/** @type {Map<string, Room>} */
const rooms = new Map();
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆的 I O 0 1
const clientErrors = []; // 最近 40 条客户端错误（/api/client-error 上报）

/**
 * @typedef {{ ws: import('ws').WebSocket, name: string, index: number }} Player
 * @typedef {{
 *   code: string, players: Player[], board: Uint8Array,
 *   turn: number, starter: number, status: 'waiting'|'playing'|'over',
 *   winner: number, winLine: [number,number,number][]|null, winLines: [number,number,number][][],
 *   moveCount: number, lastMove: {x:number,y:number,z:number,player:number}|null
 * }} Room
 */

function makeCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
}

function newRoom() {
  /** @type {Room} */
  const room = {
    code: makeCode(),
    players: [],
    board: new Uint8Array(CELLS),
    turn: 0,
    starter: 0,
    status: 'waiting',
    winner: -1,
    winLine: null,
    winLines: [],
    moveCount: 0,
    lastMove: null,
    threatHint: false, // 三连提示：3 子 + 1 可落空位 → 那条线闪烁（房主开局前决定）
    aiLevel: 3,        // 人机对战难度：1 简单 / 2 普通 / 3 困难（当前最高档）
  };
  rooms.set(room.code, room);
  return room;
}

function resetRound(room) {
  room.board = new Uint8Array(CELLS);
  room.turn = room.starter;
  room.winner = -1;
  room.winLine = null;
  room.winLines = [];
  room.moveCount = 0;
  room.lastMove = null;
  room.status = room.players.length >= 2 ? 'playing' : 'waiting';
}

function publicState(room) {
  return {
    type: 'state',
    code: room.code,
    solo: !!room.solo,
    status: room.status,
    players: room.players.map((p) => ({ index: p.index, name: p.name })),
    board: Array.from(room.board),
    turn: room.turn,
    starter: room.starter,
    winner: room.winner,
    winLine: room.winLine,
    winLines: room.winLines || [],
    moveCount: room.moveCount,
    lastMove: room.lastMove,
    threatHint: !!room.threatHint,
    aiLevel: room.solo ? room.aiLevel : 0,
  };
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function fail(ws, message) {
  send(ws, { type: 'error', message });
}

function broadcast(room) {
  const payload = JSON.stringify(publicState(room));
  for (const p of room.players) {
    if (p.ws.readyState === 1) p.ws.send(payload);
  }
}

// ---------------------------------------------------------------------------
// HTTP 轮询传输：把每个 HTTP 客户端包成一个「假 ws」连接对象，
// 这样 create / join / move / rematch / leave 的房间逻辑可以完全复用。
// ---------------------------------------------------------------------------
const httpConns = new Map();

class HttpConn {
  constructor(id) {
    this.id = id;
    this.readyState = 1; // 对 send/broadcast 来说和 OPEN 的 WebSocket 一样
    this.roomCode = undefined;
    this.playerIndex = undefined;
    this.queue = [];
    this.waiter = null;
    this.lastSeen = Date.now();
  }
  send(payload) {
    this.queue.push(payload);
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w(takeHttpMessages(this));
    }
  }
}

function getHttpConn(id) {
  let conn = httpConns.get(id);
  if (!conn) {
    conn = new HttpConn(id);
    httpConns.set(id, conn);
  }
  return conn;
}

function takeHttpMessages(conn) {
  return conn.queue.splice(0).map((s) => {
    try { return JSON.parse(s); } catch { return null; }
  }).filter(Boolean);
}

function sanitizeName(name) {
  const s = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  return (s || '玩家').slice(0, 12);
}

function addPlayer(room, ws, rawName) {
  const index = room.players.length;
  const player = { ws, name: sanitizeName(rawName), index };
  room.players.push(player);
  ws.roomCode = room.code;
  ws.playerIndex = index;
  send(ws, { type: 'assigned', code: room.code, playerIndex: index, name: player.name });
  return player;
}

/** 玩家离开 / 断线：通知对手并回收房间 */
function leaveRoom(ws) {
  const code = ws.roomCode;
  if (!code) return;
  ws.roomCode = undefined;
  ws.playerIndex = undefined;

  const room = rooms.get(code);
  if (!room) return;
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }

  room.players = room.players.filter((p) => p.ws !== ws);
  if (room.players.length === 0) {
    rooms.delete(code);
    console.log(`[room ${code}] closed (empty)`);
    return;
  }

  // 对手还在：告诉他对手离开了，然后关闭这个房间
  for (const p of room.players) {
    send(p.ws, { type: 'opponentLeft' });
    p.ws.roomCode = undefined;
    p.ws.playerIndex = undefined;
  }
  rooms.delete(code);
  console.log(`[room ${code}] closed (a player left)`);
}

// ---------------------------------------------------------------------------
// WebSocket 消息处理
// ---------------------------------------------------------------------------
function handleCreate(ws, msg) {
  leaveRoom(ws);
  const room = newRoom();
  room.threatHint = !!msg.threatHint; // 房主在首页的「三连提示」开关（等待时还能再改）
  room.starter = normalizeStarter(msg.starter); // 先手：0 房主先手（默认）/ 1 客人先手（等待时还能再改）
  addPlayer(room, ws, msg.name);
  broadcast(room);
  console.log(`[room ${room.code}] created by ${sanitizeName(msg.name)}`);
}

function handleJoin(ws, msg) {
  leaveRoom(ws);

  const code = String(msg.code || '').trim().toUpperCase();
  const room = rooms.get(code);

  if (!room) return fail(ws, '找不到这个房间，请检查房间号是否输入正确。');
  if (room.players.length >= 2) return fail(ws, '这个房间已经满员（已有两位玩家）。');
  if (room.status !== 'waiting') return fail(ws, '这个房间正在游戏或已结束，请让房主重新建房。');

  addPlayer(room, ws, msg.name);

  // 第二位玩家加入 → 开始对局（先手 = 房主开局前选的 starter：0 房主 / 1 客人）
  resetRound(room);
  broadcast(room);
  console.log(`[room ${code}] game started (${room.players.map((p) => p.name).join(' vs ')}) — starter: ${room.players[room.starter].name}`);
}

// ---------------------------------------------------------------------------
// 人机对战：房间由「玩家 + 电脑」两人组成，电脑用假 ws 连接，走子复用 handleMove
// ---------------------------------------------------------------------------
function handleSolo(ws, msg) {
  leaveRoom(ws);
  const room = newRoom();
  room.solo = true;
  room.aiLevel = normalizeAiLevel(msg.difficulty);
  room.threatHint = !!msg.threatHint;
  room.starter = normalizeStarter(msg.starter); // 0 玩家先手（默认）/ 1 电脑先手
  addPlayer(room, ws, msg.name); // index 0 = 玩家（白方先手）
  const aiWs = { readyState: 1, send() {} };
  addPlayer(room, aiWs, '电脑'); // index 1 = 电脑（棕方）
  resetRound(room);
  broadcast(room);
  console.log(`[room ${room.code}] solo game created by ${sanitizeName(msg.name)} (难度: ${(AI_LEVELS[room.aiLevel] || {}).name || room.aiLevel}, 三连提示: ${room.threatHint ? 'on' : 'off'}, 先手: ${room.starter === 1 ? '电脑' : '玩家'})`);
  scheduleAiMove(room); // 电脑先手（starter=1）→ 开局立刻安排电脑落子
}

/** 难度归一化：1 简单 / 2 普通 / 3 困难（默认 3 = 原来的最高强度） */
function normalizeAiLevel(v) {
  const n = Number(v);
  return AI_LEVELS[n] ? n : 3;
}

/** 先手归一化：0 = 房主/玩家（index 0）先手（默认），1 = 客人/电脑（index 1）先手 */
function normalizeStarter(v) {
  return Number(v) === 1 ? 1 : 0;
}

/** 轮到电脑（turn=1）时，延迟一下再算一步（用 ai.js 的搜索，有水平） */
function scheduleAiMove(room) {
  if (!room.solo || room.aiTimer) return;
  if (room.status !== 'playing' || room.turn !== 1) return;
  // 像在思考：1.45~2.8s 延迟（原来 0.45~0.8s，再多想 1~2 秒，别秒下）
  const delay = 1450 + Math.floor(Math.random() * 1350);
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    if (rooms.get(room.code) !== room) return;
    if (room.status !== 'playing' || room.turn !== 1) return;
    try {
      const mv = chooseAiMove(room.board, { level: room.aiLevel || 3 });
      if (!mv) return;
      handleMove(room.players[1].ws, { type: 'move', x: mv.x, z: mv.z });
    } catch (err) {
      console.error('[ai] move error:', err);
    }
  }, delay);
}

function handleMove(ws, msg) {
  const room = rooms.get(ws.roomCode || '');
  const player = room && room.players.find((p) => p.ws === ws);
  if (!room || !player) return fail(ws, '你当前不在任何房间中。');

  if (room.status === 'waiting') return fail(ws, '还在等待对手加入。');
  if (room.status !== 'playing') return fail(ws, '本局已经结束了。');
  if (room.turn !== player.index) return fail(ws, '还没到你的回合。');

  const x = Number(msg.x);
  const z = Number(msg.z);
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || x >= SIZE || z < 0 || z >= SIZE) {
    return fail(ws, '无效的柱子。');
  }

  const y = lowestEmpty(room.board, x, z);
  if (y < 0) return fail(ws, '这根柱子已经放满了。');

  const color = player.index === 0 ? WHITE : BROWN;
  room.board[idx(x, y, z)] = color;
  room.moveCount += 1;
  room.lastMove = { x, y, z, player: player.index };

  const wins = findWinLines(room.board);
  if (wins.length) {
    room.status = 'over';
    room.winner = player.index;
    room.winLines = wins.map((w) => w.line); // 一手连成多条时全部记下
    room.winLine = room.winLines[0];         // 兼容旧字段：第一条
  } else if (room.moveCount >= CELLS) {
    // 64 格全满且无人连线 → 平局
    room.status = 'over';
    room.winner = -1;
    room.winLine = null;
    room.winLines = [];
  } else {
    room.turn = 1 - room.turn;
  }

  broadcast(room);

  if (room.status === 'over') {
    console.log(`[room ${room.code}] game over — winner: ${room.winner >= 0 ? room.players[room.winner].name : 'draw'}`);
  }

  if (room.solo) scheduleAiMove(room);
}

function handleRematch(ws) {
  const room = rooms.get(ws.roomCode || '');
  if (!room) return fail(ws, '你当前不在任何房间中。');
  if (room.players.length < 2) return fail(ws, '还在等待对手加入。');
  if (room.status !== 'over') return fail(ws, '本局还没有结束。');

  // 交换先手，保证公平
  room.starter = 1 - room.starter;
  resetRound(room);
  broadcast(room);
  console.log(`[room ${room.code}] rematch — starter: ${room.players[room.starter].name}`);
  if (room.solo) scheduleAiMove(room);
}

/** 房主在等待界面切换开局选项（三连提示 / 谁先手）；开局后锁定 */
function handleOption(ws, msg) {
  const room = rooms.get(ws.roomCode || '');
  const player = room && room.players.find((p) => p.ws === ws);
  if (!room || !player) return fail(ws, '你当前不在任何房间中。');
  if (room.status !== 'waiting') return fail(ws, '开局后不能再改设置了。');
  if (player.index !== 0) return fail(ws, '只有房主可以设置开局选项。');
  if (msg.key === 'threatHint') {
    room.threatHint = !!msg.value;
    broadcast(room);
    console.log(`[room ${room.code}] option threatHint=${room.threatHint ? 'on' : 'off'}`);
    return;
  }
  if (msg.key === 'starter') {
    room.starter = normalizeStarter(msg.value);
    broadcast(room);
    console.log(`[room ${room.code}] option starter=${room.starter === 0 ? '房主' : '客人'}（${room.players[room.starter] ? room.players[room.starter].name : '?'} 先手）`);
    return;
  }
  fail(ws, '未知选项。');
}

/** 统一的动作分发：WS 和 HTTP 轮询两种连接都用同一套房间逻辑 */
function dispatch(ws, msg) {
  if (!msg || typeof msg.type !== 'string') return;
  try {
    switch (msg.type) {
      case 'create': handleCreate(ws, msg); break;
      case 'join': handleJoin(ws, msg); break;
      case 'solo': handleSolo(ws, msg); break;
      case 'option': handleOption(ws, msg); break;
      case 'move': handleMove(ws, msg); break;
      case 'rematch': handleRematch(ws); break;
      case 'leave': leaveRoom(ws); break;
      default: break;
    }
  } catch (err) {
    console.error('message handler error:', err);
    fail(ws, '服务器处理出错，请重试。');
  }
}

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    dispatch(ws, msg);
  });

  ws.on('close', () => leaveRoom(ws));
  ws.on('error', () => {});
});

// 心跳：清理掉线的僵尸连接
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

// HTTP 轮询连接的清理：超过 60 秒没来轮询 → 视为掉线，等同 WS close 时离房
const httpGc = setInterval(() => {
  for (const [id, conn] of httpConns) {
    if (conn.waiter) continue;
    if (Date.now() - conn.lastSeen > 60000) {
      leaveRoom(conn);
      httpConns.delete(id);
    }
  }
}, 15000);
httpGc.unref?.();

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
function getLanAddresses() {
  const result = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) result.push(net.address);
    }
  }
  return result;
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ⬤ 空间四子棋 · Space Connect Four');
  console.log('  ─────────────────────────────────────');
  console.log(`  本机打开:   http://localhost:${PORT}`);
  for (const ip of getLanAddresses()) {
    console.log(`  局域网联机: http://${ip}:${PORT}`);
  }
  console.log(`  获胜直线:   ${LINES.length} 条（含 4 条体对角线）`);
  console.log('  按 Ctrl+C 停止服务器');
  console.log('');
});

process.on('SIGINT', () => {
  console.log('\n服务器已停止。');
  process.exit(0);
});
