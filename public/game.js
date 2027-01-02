import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { LINES as WIN_LINES } from '../game-logic.js';

/* ============================================================
   空间四子棋 · 客户端
   ------------------------------------------------------------
   - 4×4×4 棋盘：16 根柱子，每柱 4 层
   - 棋子是圆润的球珠（中间有孔），套在柱子上，受重力下落
   - 点击柱子落子（服务器权威判定）
   - 四子连线 → 自动取景 + 棋子发光
   ============================================================ */

// ---------- 常量 ----------
const SIZE = 4;
const CELLS = SIZE * SIZE * SIZE;
const SPACING = 2.15;
const PIECE_SPACING = 1.23;                     // 略小于球直径（1.24）→ 上下棋子贴合、没有缝
const BEAD_RADIUS = 0.62;                       // 棋子（实心球珠）外半径
const PIECE_BASE_Y = BEAD_RADIUS + 0.01;        // 第 0 层棋子中心高度
const POLE_HEIGHT = 5.0;                        // 满柱时只露出柱顶的小圆帽
const POLE_RADIUS = 0.16;
const DROP_START_Y = 6.5;
const GRAVITY = 26;
const BASE_SIZE = (SIZE - 1) * SPACING + 2.7;

// 房间尺寸（加大加高：默认视角旋转时镜头始终留在室内，不会穿越墙面）
const FLOOR_Y = -2.8;
const ROOM_HALF = 27;     // 横向 54×54（原 19→38）：镜头能退得更远 → 棋盘可以缩得更小（仍不越墙）
const CEIL_Y = 16;
const TABLE_LEG_TOP = -0.6;

const DEFAULT_CAM_POS = new THREE.Vector3(10.5, 10.3, 13.2);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 2.4, 0);
const MIN_ZOOM = 13.5;   // 最近只到「看清半张棋盘」，不允许贴脸
const MAX_ZOOM = 32;     // 最远能把整间房收进画面
const ROOM_SCALE = ROOM_HALF / 19; // 墙面布景横向位置/宽度按房间放大比例同步（高度 / 天花板不变）
const WINVIEW_BOUND = 18.1;        // 获胜取景候选的水平活动范围（= 旧房间 19−0.9，冻结 → 房间放大不改变取景结果）

const COL_GLOW = 0xffc247;        // 白方获胜：暖金色发光
const COL_GLOW_BROWN = 0x8a4b22;  // 棕方获胜：用和木色一样的棕色发光（保持棕色，别被金色染成和白色一样）
const LINE_GLOW = 0xffd470;       // 白方获胜连线：金色
const LINE_GLOW_BROWN = 0xd98a3a; // 棕方获胜连线：棕金色
const COARSE_POINTER = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
let lastVW = 0; // 上一次视口尺寸：万一浏览器旋转时不发 resize，也在 animate 里兜底检测
let lastVH = 0;

// 画质：统一高画质（手机不再降档；之前给 X5 的低画质分档已撤回）
const UA_STR = navigator.userAgent || '';
const URL_QS = new URLSearchParams(location.search);
const IS_MOBILE = COARSE_POINTER || /Android|iPhone|iPad|iPod|Mobile/i.test(UA_STR);

// ---- 客户端错误上报：POST /api/client-error → 服务器日志（方便定位手机内置浏览器黑屏） ----
let lastErrReport = { key: '', t: 0 };
function reportClientError(message, extra) {
  try {
    const text = String(message || '').slice(0, 600);
    const key = text.slice(0, 120);
    const now = Date.now();
    if (key === lastErrReport.key && now - lastErrReport.t < 5000) return;
    lastErrReport = { key, t: now };
    fetch('./api/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, extra: extra || null, ua: UA_STR, href: location.href }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* ignore */ }
}
window.addEventListener('error', (e) => {
  reportClientError(e.message || 'error', { file: e.filename, line: e.lineno, col: e.colno });
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  reportClientError('unhandledrejection: ' + ((r && (r.stack || r.message)) || r));
});

const idx = (x, y, z) => x + SIZE * (z + SIZE * y);
const wx = (x) => (x - (SIZE - 1) / 2) * SPACING;
const wz = (z) => (z - (SIZE - 1) / 2) * SPACING;
const restY = (level) => PIECE_BASE_Y + level * PIECE_SPACING;

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const dom = {
  scene: $('scene'),
  hud: $('hud'), hudCode: $('hud-code'), hudCodeLabel: $('hud-code-label'), hudTurn: $('hud-turn'), turnDot: $('turn-dot'), turnText: $('turn-text'),
  meDot: $('me-dot'), meText: $('me-text'),
  home: $('screen-home'), wait: $('screen-wait'), connLost: $('conn-lost'),
  inputName: $('input-name'), inputCode: $('input-code'),
  aiLevel: $('ai-level'), aiLevelName: $('ai-level-name'),
  optThreat: $('opt-threat'), waitThreat: $('wait-threat'),
  soloStarter: $('solo-starter'), waitStarter: $('wait-starter'),
  btnCreate: $('btn-create'), btnJoin: $('btn-join'), btnSolo: $('btn-solo'),
  waitCode: $('wait-code'), btnCopyCode: $('btn-copy-code'), waitMe: $('wait-me'), btnCancelWait: $('btn-cancel-wait'),
  result: $('result'), resultTitle: $('result-title'), resultSub: $('result-sub'),
  btnRematch: $('btn-rematch'), btnResultLeave: $('btn-result-leave'),
  hint: $('hint'), hintText: $('hint-text'),
  toolbar: $('toolbar'), btnResetView: $('btn-reset-view'), btnLeave: $('btn-leave'), btnLandscape: $('btn-landscape'),
  toast: $('toast'), btnReload: $('btn-reload'),
};

// ---------- 客户端状态 ----------
let state = null;              // 服务器最新状态
let myIndex = -1;              // 我的座位：0 = 白，1 = 棕
let myName = '';
let currentScreen = 'home';
let pendingMove = false;       // 已发送落子，等待服务器回执
let awaitingRoom = false;      // 已请求创建/加入，允许处理 state
let roundSeq = 0;              // 每开一局 +1（让过期计时器失效）
let pendingEndState = null;   // 等最后一枚棋子落地后再演示结算
let pendingEndSeq = -1;
let scheduledWinKey = '';
let toastTimer = null;
const AI_LEVEL_NAMES = ['', '简单', '普通', '困难'];
let aiLevelPref = 3;        // 人机对战难度偏好（1 简单 / 2 普通 / 3 困难），存 localStorage
let threatHintPref = false; // 三连提示开关偏好（房主开局前决定），存 localStorage
let soloStarterPref = 0;    // 人机对战先手偏好：0 我先手 / 1 电脑先手，存 localStorage
let rematchFx = null;           // 再来一局过场：{ code, start, items, total }（棋子分层错峰飞上天）
let rematchResultTimer = null;  // 结算框下滑后真正隐藏的计时器
let rematchGate = false;        // 过场还没彻底结束（飞完 + 镜头归位）：期间到达的新 state 先挂起
let rematchDeferred = null;     // 挂起的最新 state（等过场结束再应用，避免「机器抢着落子」）
let winPerf = null;             // 结算取景各步耗时（排查「弹『你赢了』那一下卡」用；getDebug().winPerf）
let winViewInfo = null;         // 本次获胜取景信息（线数 / 遮挡 / 出画 / 机位；getDebug().winViewInfo）

// ---------- Three.js 状态 ----------
let renderer, scene, camera, controls, clock;
let sunLight = null;
let pieceGeo, ghostMesh;
let beadWoodLight = null, beadWoodDark = null;
const pieceMeshes = new Map();       // cellIndex -> Mesh
const falling = [];                  // { mesh, restY, vy, bounced }
const pickables = [];                // 可点击的真实几何体：柱身 / 柱帽 / 柱脚 / 棋子
const columnByKey = new Map();       // key -> {x,z,key}
const poleByColumn = new Map();      // "x,z" -> { mat }
let hoverCol = null;                 // { x, z, key }
let touchPinned = false;             // 触屏：第一次点柱子后保持高亮，等第二次点同一根确认落子
let winGlow = null;                  // { meshes, line, start }
let glowLine = null;
let cameraTween = null;
let lastWinViewCandidates = null;    // 调试：上一次获胜取景的候选评分
const wallGroups = []; // { group, nx, nz } — 镜头在墙外侧时整组隐藏（剖面房间效果）
let ceilingMesh = null; // 镜头出房间 / 贴近天花板时也要隐藏（防止近平面切出穿模线）

const raycaster = new THREE.Raycaster();
const pointerVec = new THREE.Vector2();
const scratchVec = new THREE.Vector3();
const scratchVec2 = new THREE.Vector3();

/* ============================================================
   Three.js 初始化
   ============================================================ */

/* ============================================================
   近似的 PCSS 软阴影：运行时替换 three 的 shadowmap 片段里的 getShadow
   ------------------------------------------------------------
   原版是固定半径的 PCF，影子边缘硬度一致、看起来偏"假"。
   这里改成：先 16 点搜索遮挡物平均深度 → 接收点离遮挡物越远 →
   模糊半径越大 → 16 点 PCF。于是近处（贴着柱子根部）的影子边缘较实，
   越往外、越远的影子越柔、越淡。
   ============================================================ */
let softShadowInstalled = false;

function installSoftShadowChunk() {
  if (softShadowInstalled) return;
  const src = THREE.ShaderChunk.shadowmap_pars_fragment;
  const start = src.indexOf('float getShadow(');
  if (start < 0) return;

  let i = src.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let k = i; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}') {
      depth--;
      if (depth === 0) { end = k + 1; break; }
    }
  }
  if (end < 0) return;

  const fn = [
    'float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowBias, float shadowRadius, vec4 shadowCoord ) {',
    '  float shadow = 1.0;',
    '  shadowCoord.xyz /= shadowCoord.w;',
    '  shadowCoord.z += shadowBias;',
    '  bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;',
    '  bool frustumTest = inFrustum && shadowCoord.z <= 1.0;',
    '  if ( frustumTest ) {',
    '    vec2 texel = vec2( 1.0 ) / shadowMapSize;',
    '    float blockerSum = 0.0;',
    '    float blockerCount = 0.0;',
    '    for ( int i = 0; i < 16; i ++ ) {',
    '      float ang = float( i ) * 2.39996323;',
    '      float rad = sqrt( ( float( i ) + 0.5 ) / 16.0 );',
    '      vec2 off = vec2( cos( ang ), sin( ang ) ) * rad * texel * 10.0;',
    '      float depthSample = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + off ) );',
    '      if ( depthSample < shadowCoord.z - 0.00005 ) { blockerSum += depthSample; blockerCount += 1.0; }',
    '    }',
    '    if ( blockerCount < 0.5 ) return 1.0;',
    '    float blockerDepth = blockerSum / blockerCount;',
    '    float receiverDist = max( shadowCoord.z - blockerDepth, 0.0 );',
    '    float r = clamp( receiverDist * 400.0, 1.5, 12.0 );',
    '    float sum = 0.0;',
    '    for ( int i = 0; i < 24; i ++ ) {',
    '      float ang = float( i ) * 2.39996323 + 0.7;',
    '      float rad = sqrt( ( float( i ) + 0.5 ) / 24.0 );',
    '      vec2 off = vec2( cos( ang ), sin( ang ) ) * rad * texel * r;',
    '      sum += texture2DCompare( shadowMap, shadowCoord.xy + off, shadowCoord.z );',
    '    }',
    '    shadow = sum / 24.0;',
    '    shadow = mix( shadow, 1.0, clamp( receiverDist * 4.0, 0.0, 0.3 ) );',
    '  }',
    '  return shadow;',
    '}',
  ].join('\n');

  THREE.ShaderChunk.shadowmap_pars_fragment = src.slice(0, start) + fn + src.slice(end);
  softShadowInstalled = true;
}

function initThree() {
  const vp0 = viewportSize();
  lastVW = vp0.w;
  lastVH = vp0.h;
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(vp0.w, vp0.h);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  dom.scene.appendChild(renderer.domElement);
  // 丢 WebGL 上下文时只上报 + 让 three 自己尝试恢复（不再自动降画质）
  renderer.domElement.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
    reportClientError('webglcontextlost');
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    reportClientError('webglcontextrestored');
  });

  scene = new THREE.Scene();

  camera = new THREE.PerspectiveCamera(
    fovForAspect(vp0.w / vp0.h),
    vp0.w / vp0.h,
    0.1,
    300
  );
  camera.position.copy(DEFAULT_CAM_POS);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(DEFAULT_CAM_TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.rotateSpeed = 0.78;
  controls.zoomSpeed = 0.9;
  controls.minDistance = MIN_ZOOM;
  controls.maxDistance = MAX_ZOOM;
  controls.minPolarAngle = 0.12;           // 可以自由俯仰（从近乎俯视到平视）
  controls.maxPolarAngle = Math.PI * 0.47; // 不低于水平面 → 不会看到桌子底下
  controls.maxTargetRadius = 5;
  controls.screenSpacePanning = true;
  controls.autoRotateSpeed = 0.55;
  controls.autoRotate = true;
  controls.update();

  // ---- 房间灯光：一盏固定的“太阳”平行光从右侧窗户一侧射入并负责投影，环境光整体提亮 ----
  scene.add(new THREE.HemisphereLight(0xfff1dd, 0x9a7d62, 1.25));
  scene.add(new THREE.AmbientLight(0xffe9d2, 0.24));

  sunLight = new THREE.DirectionalLight(0xfff1da, 2.5);
  sunLight.target.position.set(0, 1.5, 0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 60;
  sunLight.shadow.camera.left = -12;
  sunLight.shadow.camera.right = 12;
  sunLight.shadow.camera.top = 12;
  sunLight.shadow.camera.bottom = -12;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.02;
  sunLight.shadow.camera.updateProjectionMatrix();
  scene.add(sunLight);
  scene.add(sunLight.target);
  // 固定方向（不再随视角转）：光源在 +X 墙窗户那一侧的上方，带明显 z 分量斜射进来
  // 角度更高一些（约 46°）→ 影子长度适中；方向斜着穿过棋盘，不与任何一排四柱组成的面平行
  sunLight.position.set(18, 24, -12);

  // 窗外透进来的冷色天光
  const windowLight = new THREE.DirectionalLight(0xbcd4f2, 1.0);
  windowLight.position.set(16, 8, 3);
  windowLight.target.position.set(0, 2, 0);
  scene.add(windowLight);
  scene.add(windowLight.target);

  // 房间角落的辅助暖光，提亮墙面
  const fillA = new THREE.PointLight(0xffd9ae, 180, 40, 2);
  fillA.position.set(-13, 13, -12);
  scene.add(fillA);
  const fillB = new THREE.PointLight(0xffd9ae, 180, 40, 2);
  fillB.position.set(12, 12.5, 13);
  scene.add(fillB);

  clock = new THREE.Clock();
}

/* ============================================================
   房间布景：木地板 / 地毯 / 墙纸 / 护墙板 / 装饰
   ============================================================ */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(w, h, draw) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d');
  draw(g, w, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeFloorTexture() {
  const rnd = mulberry32(7);
  const tex = canvasTexture(512, 512, (g, w, h) => {
    const rows = 8;
    const ph = h / rows;
    for (let r = 0; r < rows; r++) {
      g.fillStyle = `hsl(27, 42%, ${40 + Math.floor(rnd() * 10)}%)`;
      g.fillRect(0, r * ph, w, ph);
      for (let k = 0; k < 10; k++) {
        g.strokeStyle = `rgba(70, 35, 12, ${0.05 + rnd() * 0.08})`;
        g.lineWidth = 1 + rnd() * 1.5;
        g.beginPath();
        const y0 = r * ph + rnd() * ph;
        g.moveTo(0, y0);
        g.bezierCurveTo(w * 0.3, y0 + (rnd() - 0.5) * 8, w * 0.65, y0 + (rnd() - 0.5) * 8, w, y0 + (rnd() - 0.5) * 4);
        g.stroke();
      }
      g.strokeStyle = 'rgba(35, 18, 6, 0.55)';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, r * ph);
      g.lineTo(w, r * ph);
      g.stroke();
      const jx = (r % 2 ? 0.28 : 0.62) * w + rnd() * 40;
      g.beginPath();
      g.moveTo(jx, r * ph);
      g.lineTo(jx, (r + 1) * ph);
      g.stroke();
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(9 * ROOM_SCALE, 9 * ROOM_SCALE); // 地板随房间放大（现在 162×162）：平铺同步放大 → 木板大小不变
  return tex;
}

function makeTableTexture() {
  const rnd = mulberry32(21);
  return canvasTexture(512, 512, (g, w, h) => {
    g.fillStyle = '#8a5a30';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 120; i++) {
      g.strokeStyle = `rgba(${70 + Math.floor(rnd() * 30)}, ${35 + Math.floor(rnd() * 18)}, 12, ${0.04 + rnd() * 0.09})`;
      g.lineWidth = 1 + rnd() * 3;
      g.beginPath();
      const y0 = rnd() * h;
      g.moveTo(0, y0);
      g.bezierCurveTo(w * 0.3, y0 + (rnd() - 0.5) * 30, w * 0.65, y0 + (rnd() - 0.5) * 30, w, y0 + (rnd() - 0.5) * 18);
      g.stroke();
    }
    for (let i = 0; i < 5; i++) {
      g.fillStyle = `rgba(230, 180, 110, ${0.05 + rnd() * 0.05})`;
      g.fillRect(0, rnd() * h, w, 6 + rnd() * 18);
    }
  });
}

function makeWallTexture() {
  return canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#ecdfc8';
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(196, 170, 126, 0.22)';
    for (let x = 0; x < w; x += 32) g.fillRect(x, 0, 11, h);
  });
}

function makeArtTexture(kind) {
  return canvasTexture(384, 288, (g, w, h) => {
    if (kind === 0) {
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#8fb9df');
      sky.addColorStop(0.55, '#f1d3a4');
      sky.addColorStop(1, '#e59a58');
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#fff4cc';
      g.beginPath();
      g.arc(w * 0.72, h * 0.3, 32, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#6e8069';
      g.beginPath();
      g.moveTo(0, h);
      g.lineTo(w * 0.24, h * 0.55);
      g.lineTo(w * 0.5, h);
      g.closePath();
      g.fill();
      g.fillStyle = '#8b9a79';
      g.beginPath();
      g.moveTo(w * 0.3, h);
      g.lineTo(w * 0.62, h * 0.62);
      g.lineTo(w, h);
      g.closePath();
      g.fill();
      g.fillStyle = '#55654f';
      g.beginPath();
      g.moveTo(w * 0.55, h);
      g.lineTo(w * 0.8, h * 0.68);
      g.lineTo(w, h * 0.92);
      g.lineTo(w, h);
      g.closePath();
      g.fill();
    } else if (kind === 1) {
      g.fillStyle = '#f4e7ce';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#d98b62';
      g.beginPath();
      g.arc(w * 0.34, h * 0.56, 82, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#3f6d7a';
      g.fillRect(w * 0.5, h * 0.18, 108, 170);
      g.fillStyle = '#e8bd56';
      g.beginPath();
      g.arc(w * 0.69, h * 0.7, 46, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#3a2d24';
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(w * 0.14, h * 0.82);
      g.lineTo(w * 0.86, h * 0.82);
      g.stroke();
    } else {
      g.fillStyle = '#20414a';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#e9c46a';
      g.beginPath();
      g.arc(w * 0.5, h, h * 0.62, Math.PI, 0);
      g.fill();
      g.fillStyle = '#e76f51';
      g.beginPath();
      g.arc(w * 0.5, h, h * 0.42, Math.PI, 0);
      g.fill();
      g.fillStyle = '#f4e7ce';
      g.beginPath();
      g.arc(w * 0.5, h, h * 0.24, Math.PI, 0);
      g.fill();
      g.fillStyle = '#e9c46a';
      g.beginPath();
      g.arc(w * 0.16, h * 0.2, 16, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.arc(w * 0.84, h * 0.28, 10, 0, Math.PI * 2);
      g.fill();
    }
  });
}

function makeSkyTexture() {
  return canvasTexture(512, 512, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, '#83bdf1');
    grd.addColorStop(0.55, '#cfe8fb');
    grd.addColorStop(1, '#f8fcff');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (const [cx, cy, r] of [
      [120, 160, 48], [170, 140, 38], [70, 180, 30], [350, 250, 55], [410, 230, 40],
      [310, 270, 32], [180, 380, 40], [240, 360, 30], [60, 90, 26], [430, 120, 30],
    ]) {
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
    }
  });
}

function addBox(parent, w, h, d, x, y, z, mat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function addFramedArt(parent, x, y, w, h, kind) {
  const g = new THREE.Group();
  g.position.set(x, y, 0.06);

  const frameMat = new THREE.MeshStandardMaterial({ color: 0x6b4626, roughness: 0.45, metalness: 0.25 });
  const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, h + 0.3, 0.12), frameMat);
  frame.position.z = 0.04;
  g.add(frame);

  const art = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({ map: makeArtTexture(kind), roughness: 0.85 })
  );
  art.position.z = 0.11;
  g.add(art);

  parent.add(g);
}

function addBookshelf(parent, cx, bottomY, w, h) {
  const wood = new THREE.MeshStandardMaterial({ color: 0x5f3d22, roughness: 0.55 });
  const woodBack = new THREE.MeshStandardMaterial({ color: 0x3d2a1a, roughness: 0.85 });
  const g = new THREE.Group();
  g.position.set(cx, bottomY, 0.06);
  const depth = 0.52;

  addBox(g, w, h, 0.05, 0, h / 2, 0.03, woodBack);
  for (const s of [-1, 1]) addBox(g, 0.16, h, depth, s * (w / 2 - 0.08), h / 2, depth / 2, wood);
  for (const y of [0.08, h - 0.08]) addBox(g, w, 0.16, depth, 0, y, depth / 2, wood);

  const shelves = 5;
  const innerW = w - 0.32;
  const compH = (h - 0.32) / shelves;
  for (let k = 1; k < shelves; k++) addBox(g, innerW, 0.1, depth, 0, 0.16 + k * compH, depth / 2, wood);

  const rnd = mulberry32(99);
  const palette = [0xd3524f, 0xe0a33b, 0x4f7dbb, 0x4f9d6b, 0x8b5fa8, 0xd9c16b, 0x3f8f9a, 0xb06a4a, 0xc95f7c];
  for (let k = 0; k < shelves; k++) {
    let cur = -innerW / 2 + 0.05;
    const baseY = 0.16 + k * compH + 0.05;
    while (cur < innerW / 2 - 0.25) {
      if (rnd() < 0.07) { cur += 0.25 + rnd() * 0.25; continue; }
      const bw = 0.13 + rnd() * 0.2;
      if (cur + bw > innerW / 2 - 0.05) break;
      const bh = compH * (0.55 + rnd() * 0.3);
      const book = new THREE.Mesh(
        new THREE.BoxGeometry(bw, bh, depth - 0.22),
        new THREE.MeshStandardMaterial({ color: palette[Math.floor(rnd() * palette.length)], roughness: 0.78 })
      );
      book.position.set(cur + bw / 2, baseY + bh / 2, depth / 2 + 0.02);
      g.add(book);
      cur += bw + 0.015;
    }
  }

  parent.add(g);
}

function addWallClock(parent, x, y, r) {
  const g = new THREE.Group();
  g.position.set(x, y, 0.1);

  const face = new THREE.Mesh(new THREE.CircleGeometry(r, 40), new THREE.MeshStandardMaterial({ color: 0xf7efdc, roughness: 0.7 }));
  g.add(face);
  const rim = new THREE.Mesh(new THREE.RingGeometry(r, r * 1.16, 40), new THREE.MeshStandardMaterial({ color: 0x3d2b1a, roughness: 0.5 }));
  rim.position.z = 0.01;
  g.add(rim);

  const handMat = new THREE.MeshBasicMaterial({ color: 0x2a1c10 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const tick = new THREE.Mesh(new THREE.BoxGeometry(i % 3 === 0 ? 0.05 : 0.025, i % 3 === 0 ? 0.13 : 0.08, 0.01), handMat);
    tick.position.set(Math.sin(a) * r * 0.83, Math.cos(a) * r * 0.83, 0.02);
    tick.rotation.z = -a;
    g.add(tick);
  }

  const hour = new THREE.Mesh(new THREE.BoxGeometry(0.06, r * 0.5, 0.02), handMat);
  hour.geometry.translate(0, r * 0.25, 0);
  hour.position.z = 0.03;
  hour.rotation.z = Math.PI * 0.55;
  g.add(hour);

  const minute = new THREE.Mesh(new THREE.BoxGeometry(0.045, r * 0.76, 0.02), handMat);
  minute.geometry.translate(0, r * 0.38, 0);
  minute.position.z = 0.035;
  minute.rotation.z = -Math.PI / 3;
  g.add(minute);

  const pin = new THREE.Mesh(new THREE.CircleGeometry(0.05, 12), handMat);
  pin.position.z = 0.04;
  g.add(pin);

  parent.add(g);
}

function addWindow(parent, cx, cy, w, h) {
  const g = new THREE.Group();
  g.position.set(cx, cy, 0);

  const sky = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: makeSkyTexture() }));
  sky.position.z = 0.05;
  g.add(sky);

  const frameMat = new THREE.MeshStandardMaterial({ color: 0xf3ead8, roughness: 0.6 });
  const ft = 0.22;
  addBox(g, w + ft * 2, ft, 0.24, 0, h / 2 + ft / 2, 0.1, frameMat);
  addBox(g, w + ft * 2, ft, 0.24, 0, -h / 2 - ft / 2, 0.1, frameMat);
  addBox(g, ft, h, 0.24, -w / 2 - ft / 2, 0, 0.1, frameMat);
  addBox(g, ft, h, 0.24, w / 2 + ft / 2, 0, 0.1, frameMat);
  addBox(g, 0.1, h, 0.16, 0, 0, 0.12, frameMat);
  addBox(g, w, 0.1, 0.16, 0, 0, 0.12, frameMat);
  addBox(g, w + 0.9, 0.16, 0.55, 0, -h / 2 - ft - 0.05, 0.28, frameMat);

  const curtainMat = new THREE.MeshStandardMaterial({ color: 0xb3727c, roughness: 0.95 });
  for (const s of [-1, 1]) addBox(g, 0.8, h + 1.3, 0.16, s * (w / 2 + 0.5), 0.1, 0.32, curtainMat);

  const rod = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.05, w + 2.3, 10),
    new THREE.MeshStandardMaterial({ color: 0xb18b4b, roughness: 0.35, metalness: 0.6 })
  );
  rod.rotation.z = Math.PI / 2;
  rod.position.set(0, h / 2 + 0.8, 0.32);
  g.add(rod);

  parent.add(g);
}

function addPlant(x, z) {
  const g = new THREE.Group();
  g.position.set(x, FLOOR_Y, z);

  const pot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.62, 0.45, 1.0, 18),
    new THREE.MeshStandardMaterial({ color: 0xb56a4a, roughness: 0.8 })
  );
  pot.position.y = 0.5;
  g.add(pot);

  const stem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.09, 1.7, 8),
    new THREE.MeshStandardMaterial({ color: 0x4c6b3a, roughness: 0.8 })
  );
  stem.position.y = 1.5;
  g.add(stem);

  const leafMat = new THREE.MeshStandardMaterial({ color: 0x4f7d45, roughness: 0.85 });
  for (let i = 0; i < 7; i++) {
    const ang = (i / 7) * Math.PI * 2;
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 10), leafMat);
    leaf.scale.set(1.05, 0.2, 0.55);
    leaf.position.set(Math.cos(ang) * 0.8, 2.5 + i * 0.16, Math.sin(ang) * 0.8);
    leaf.rotation.set(0.28, -ang, 0.28);
    g.add(leaf);
  }

  g.scale.setScalar(1.4);
  scene.add(g);
}

function buildRoom() {
  // ---- 地板 ----
  // 地板平面放大到房间的 3 倍（114×114）：拉远/宽屏看剖面时，屏幕下角不会露出黑色背景
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_HALF * 6, ROOM_HALF * 6),
    new THREE.MeshStandardMaterial({ map: makeFloorTexture(), roughness: 0.8 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = FLOOR_Y;
  floor.receiveShadow = true;
  scene.add(floor);

  // 圆地毯
  const rug = new THREE.Mesh(new THREE.CircleGeometry(10.5 * ROOM_SCALE, 64), new THREE.MeshStandardMaterial({ color: 0x5b3d56, roughness: 1 }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.y = FLOOR_Y + 0.02;
  rug.receiveShadow = true;
  scene.add(rug);

  const rugRing = new THREE.Mesh(new THREE.RingGeometry(8.9 * ROOM_SCALE, 9.8 * ROOM_SCALE, 64), new THREE.MeshStandardMaterial({ color: 0x8f6a83, roughness: 1 }));
  rugRing.rotation.x = -Math.PI / 2;
  rugRing.position.y = FLOOR_Y + 0.03;
  rugRing.receiveShadow = true;
  scene.add(rugRing);

  // ---- 四面墙 + 天花板 ----
  const wallTex = makeWallTexture();
  wallTex.wrapS = wallTex.wrapT = THREE.RepeatWrapping;
  wallTex.repeat.set(8 * ROOM_SCALE, 4); // 墙面变宽 → 平铺同步加多，墙纸密度不变
  const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.95 });
  const wallH = CEIL_Y - FLOOR_Y;
  const wallCY = (CEIL_Y + FLOOR_Y) / 2;

  function makeWall(rotY, x, z) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    scene.add(g);
    wallGroups.push({ group: g, nx: Math.sin(rotY), nz: Math.cos(rotY) });

    const plane = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_HALF * 2, wallH), wallMat);
    plane.position.y = wallCY;
    plane.receiveShadow = true;
    g.add(plane);
    return g;
  }

  const walls = {
    back: makeWall(0, 0, -ROOM_HALF),
    front: makeWall(Math.PI, 0, ROOM_HALF),
    left: makeWall(Math.PI / 2, -ROOM_HALF, 0),
    right: makeWall(-Math.PI / 2, ROOM_HALF, 0),
  };

  const ceiling = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_HALF * 2, ROOM_HALF * 2),
    new THREE.MeshStandardMaterial({ color: 0xf4e9d4, roughness: 1 })
  );
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.y = CEIL_Y;
  scene.add(ceiling);
  ceilingMesh = ceiling;

  // 护墙板、腰线、踢脚线（四周）
  const wainsMat = new THREE.MeshStandardMaterial({ color: 0x9a6a40, roughness: 0.62 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0xe2cfae, roughness: 0.6 });
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x4d3220, roughness: 0.7 });
  const WAINS_H = 3.0;
  for (const g of Object.values(walls)) {
    addBox(g, ROOM_HALF * 2, WAINS_H, 0.12, 0, FLOOR_Y + WAINS_H / 2, 0.06, wainsMat);
    addBox(g, ROOM_HALF * 2, 0.16, 0.22, 0, FLOOR_Y + WAINS_H, 0.11, railMat);
    addBox(g, ROOM_HALF * 2, 0.28, 0.2, 0, FLOOR_Y + 0.14, 0.1, baseMat);
  }

  // ---- 背墙：三幅画（位置/尺寸随房间横向等比放大 ROOM_SCALE；高度方向不动，仍在天花板之下）----
  addFramedArt(walls.back, -9.0 * ROOM_SCALE, 9.6, 5.0 * ROOM_SCALE, 3.6 * ROOM_SCALE, 0);
  addFramedArt(walls.back, -0.5 * ROOM_SCALE, 9.8, 6.4 * ROOM_SCALE, 4.4 * ROOM_SCALE, 1);
  addFramedArt(walls.back, 8.2 * ROOM_SCALE, 9.4, 3.8 * ROOM_SCALE, 4.6 * ROOM_SCALE, 2);

  // ---- 左墙：书架 + 挂钟 + 小画 ----
  addBookshelf(walls.left, -2.0 * ROOM_SCALE, FLOOR_Y + 0.4, 6.4 * ROOM_SCALE, 9.0 * ROOM_SCALE);
  addWallClock(walls.left, 6.5 * ROOM_SCALE, 10.5, 1.25 * ROOM_SCALE);
  addFramedArt(walls.left, -9.5 * ROOM_SCALE, 9.0, 4.0 * ROOM_SCALE, 3.0 * ROOM_SCALE, 2);

  // ---- 右墙：窗户 + 窗帘 + 两侧挂画 ----
  addWindow(walls.right, 0, 8.5, 8.0 * ROOM_SCALE, 6.0 * ROOM_SCALE);
  addFramedArt(walls.right, -11.5 * ROOM_SCALE, 9.2, 3.4 * ROOM_SCALE, 4.4 * ROOM_SCALE, 0);
  addFramedArt(walls.right, 11.5 * ROOM_SCALE, 9.2, 3.0 * ROOM_SCALE, 4.0 * ROOM_SCALE, 1);

  // ---- 前墙：照片墙（原来门的位置换成了其他挂画）----
  addFramedArt(walls.front, -8.6 * ROOM_SCALE, 9.2, 4.6 * ROOM_SCALE, 3.4 * ROOM_SCALE, 0);
  addFramedArt(walls.front, -2.2 * ROOM_SCALE, 9.8, 3.2 * ROOM_SCALE, 4.2 * ROOM_SCALE, 1);
  addFramedArt(walls.front, 3.4 * ROOM_SCALE, 9.0, 4.8 * ROOM_SCALE, 3.4 * ROOM_SCALE, 2);
  addFramedArt(walls.front, 9.6 * ROOM_SCALE, 9.4, 2.8 * ROOM_SCALE, 3.8 * ROOM_SCALE, 0);

  // ---- 角落的盆栽（随房间放大挪到新的角落）----
  addPlant(-15.4 * ROOM_SCALE, -15.4 * ROOM_SCALE);
  addPlant(15.2 * ROOM_SCALE, -15.2 * ROOM_SCALE);
}

function buildBoard() {
  // 棕色木质桌面（带清漆反光）
  const slabGeo = new THREE.BoxGeometry(BASE_SIZE, 0.6, BASE_SIZE);
  const slabMat = new THREE.MeshPhysicalMaterial({
    map: makeTableTexture(),
    roughness: 0.42,
    metalness: 0.05,
    clearcoat: 0.45,
    clearcoatRoughness: 0.25,
  });
  const slab = new THREE.Mesh(slabGeo, slabMat);
  slab.position.y = -0.3;
  slab.receiveShadow = true;
  slab.castShadow = true;
  scene.add(slab);

  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(slabGeo),
    new THREE.LineBasicMaterial({ color: 0xd7b07a, transparent: true, opacity: 0.45 })
  );
  edges.position.copy(slab.position);
  scene.add(edges);

  // 桌腿（落到房间地板）
  const legMat = new THREE.MeshStandardMaterial({ color: 0x54351d, roughness: 0.55, metalness: 0.05 });
  const legH = TABLE_LEG_TOP - FLOOR_Y;
  const legOff = BASE_SIZE / 2 - 0.9;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.55, legH, 0.55), legMat);
      leg.position.set(sx * legOff, FLOOR_Y + legH / 2, sz * legOff);
      leg.castShadow = true;
      leg.receiveShadow = true;
      scene.add(leg);
    }
  }

  // 桌面下的一圈围裙
  const apronMat = new THREE.MeshStandardMaterial({ color: 0x6b4224, roughness: 0.55 });
  const apronLen = BASE_SIZE - 0.9;
  for (const dir of [-1, 1]) {
    const a1 = new THREE.Mesh(new THREE.BoxGeometry(apronLen, 0.38, 0.18), apronMat);
    a1.position.set(0, -0.82, dir * (BASE_SIZE / 2 - 0.45));
    scene.add(a1);
    const a2 = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.38, apronLen), apronMat);
    a2.position.set(dir * (BASE_SIZE / 2 - 0.45), -0.82, 0);
    scene.add(a2);
  }

  // 柱子
  const poleGeo = new THREE.CylinderGeometry(POLE_RADIUS, POLE_RADIUS, POLE_HEIGHT, 18, 1);
  const collarGeo = new THREE.CylinderGeometry(0.34, 0.44, 0.16, 18);
  const capGeo = new THREE.SphereGeometry(POLE_RADIUS * 1.4, 14, 10);
  const collarMat = new THREE.MeshStandardMaterial({ color: 0x2a3550, roughness: 0.45, metalness: 0.75 });

  for (let x = 0; x < SIZE; x++) {
    for (let z = 0; z < SIZE; z++) {
      const keyId = x + ',' + z;
      const col = { x, z, key: keyId };
      columnByKey.set(keyId, col);
      const mat = new THREE.MeshStandardMaterial({
        color: 0x6b7c9b, roughness: 0.28, metalness: 0.9, emissive: 0x000000, emissiveIntensity: 0,
      });

      const pole = new THREE.Mesh(poleGeo, mat);
      pole.position.set(wx(x), POLE_HEIGHT / 2, wz(z));
      pole.castShadow = true;
      pole.receiveShadow = true;
      pole.userData.col = col;
      scene.add(pole);
      pickables.push(pole);

      const cap = new THREE.Mesh(capGeo, mat);
      cap.position.set(wx(x), POLE_HEIGHT, wz(z));
      cap.userData.col = col;
      scene.add(cap);
      pickables.push(cap);

      const collar = new THREE.Mesh(collarGeo, collarMat);
      collar.position.set(wx(x), 0.08, wz(z));
      collar.castShadow = true;
      collar.userData.col = col;
      scene.add(collar);
      pickables.push(collar);

      poleByColumn.set(keyId, { mat });
    }
  }

  // 实心球珠（没有穿孔）：柱子从球体内部穿过，从外面看不到孔和柱芯
  pieceGeo = new THREE.SphereGeometry(BEAD_RADIUS, 48, 32);
  beadWoodLight = makeBeadWoodTexture(true);
  beadWoodDark = makeBeadWoodTexture(false);
}

/** 棋子木纹贴图：浅色木（白方）/ 深胡桃木（棕方），带细纹与木结 */
function makeBeadWoodTexture(light) {
  const rnd = mulberry32(light ? 501 : 777);
  const base = light ? '#f4ecdc' : '#8a4b22';
  const rgb = light ? '150, 118, 78' : '30, 15, 5';
  const tex = canvasTexture(512, 256, (g, w, h) => {
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 16; i++) {
      g.fillStyle = light
        ? `rgba(255, 251, 240, ${0.05 + rnd() * 0.06})`
        : `rgba(170, 110, 55, ${0.05 + rnd() * 0.06})`;
      g.fillRect(0, rnd() * h, w, 3 + rnd() * 14);
    }
    for (let i = 0; i < 46; i++) {
      g.strokeStyle = `rgba(${rgb}, ${(light ? 0.05 : 0.08) + rnd() * (light ? 0.09 : 0.14)})`;
      g.lineWidth = 0.8 + rnd() * 1.8;
      g.beginPath();
      const y0 = rnd() * h;
      g.moveTo(0, y0);
      g.bezierCurveTo(w * 0.3, y0 + (rnd() - 0.5) * 18, w * 0.65, y0 + (rnd() - 0.5) * 18, w, y0 + (rnd() - 0.5) * 12);
      g.stroke();
    }
    for (let k = 0; k < 2; k++) {
      const cx = rnd() * w;
      const cy = rnd() * h;
      g.strokeStyle = `rgba(${rgb}, ${light ? 0.1 : 0.18})`;
      g.lineWidth = 2;
      for (let r = 96; r > 8; r -= 12) {
        g.beginPath();
        g.ellipse(cx, cy, r * 1.4, r * 0.36, 0.15, 0, Math.PI * 2);
        g.stroke();
      }
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createGhost() {
  ghostMesh = new THREE.Mesh(
    pieceGeo,
    new THREE.MeshBasicMaterial({ color: 0xffe6a8, transparent: true, opacity: 0.24, depthWrite: false })
  );
  ghostMesh.visible = false;
  ghostMesh.userData.noOcclude = true;
  scene.add(ghostMesh);
}

function createPiece(colorNum) {
  const isWhite = colorNum === 1;
  const mat = new THREE.MeshStandardMaterial({
    map: isWhite ? beadWoodLight : beadWoodDark,
    roughness: isWhite ? 0.82 : 0.85,
    metalness: 0,
    emissive: 0x000000,
    emissiveIntensity: 0,
  });
  const mesh = new THREE.Mesh(pieceGeo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/* ============================================================
   棋盘同步 / 重力动画
   ============================================================ */
function reconcileBoard(board) {
  // 1) 移除棋盘上已不存在的棋子（例如新开一局）
  for (const [i, mesh] of Array.from(pieceMeshes.entries())) {
    if (!board[i]) {
      scene.remove(mesh);
      mesh.material.dispose();
      pieceMeshes.delete(i);
      const pi = pickables.indexOf(mesh);
      if (pi >= 0) pickables.splice(pi, 1);
    }
  }
  // 2) 清理失效的掉落动画
  for (let i = falling.length - 1; i >= 0; i--) {
    if (!falling[i].mesh.parent) falling.splice(i, 1);
  }
  // 3) 添加新棋子
  const added = [];
  for (let i = 0; i < CELLS; i++) {
    if (board[i] && !pieceMeshes.has(i)) added.push(i);
  }
  const animateOne = added.length === 1; // 一次正常落子 → 只新增一枚

  for (const i of added) {
    const x = i % SIZE;
    const z = Math.floor(i / SIZE) % SIZE;
    const y = Math.floor(i / (SIZE * SIZE));
    const mesh = createPiece(board[i]);
    mesh.userData.col = columnByKey.get(x + ',' + z);
    pickables.push(mesh);
    scene.add(mesh);
    pieceMeshes.set(i, mesh);

    if (animateOne) {
      mesh.position.set(wx(x), DROP_START_Y, wz(z));
      falling.push({ mesh, restY: restY(y), vy: 0, bounced: false });
    } else {
      mesh.position.set(wx(x), restY(y), wz(z));
    }
  }
}

function updateFalling(dt) {
  // 用子步积分：即使帧率低（如 5fps），下落速度也与真实时间一致
  const MAX_STEP = 1 / 90;
  let remaining = dt;
  while (remaining > 1e-6) {
    const h = Math.min(MAX_STEP, remaining);
    remaining -= h;

    for (let i = falling.length - 1; i >= 0; i--) {
      const f = falling[i];
      f.vy -= GRAVITY * h;
      f.mesh.position.y += f.vy * h;

      if (f.mesh.position.y <= f.restY) {
        f.mesh.position.y = f.restY;
        if (!f.bounced) {
          f.bounced = true;
          f.vy = Math.abs(f.vy) * 0.2; // 落地轻弹一下
          playMarbleBounce(); // 弹珠落下：嗒嗒嗒的弹跳声
        } else {
          f.vy = 0;
          falling.splice(i, 1);
        }
      }
    }
  }
}

/* ============================================================
   获胜特效：发光 + 自动取景
   ============================================================ */
function startGlow(lines, winner) {
  clearWinFx();
  const brownWin = winner === 1;
  const glowHex = brownWin ? COL_GLOW_BROWN : COL_GLOW;
  const lineHex = brownWin ? LINE_GLOW_BROWN : LINE_GLOW;
  const meshes = [];
  const seen = new Set();
  const glowLines = [];

  // 一手连成多条四连时：所有连线的棋子都发光（同一枚只算一次），每条线各画一条发光连线
  for (const line of lines) {
    const pts = [];
    for (const [x, y, z] of line) {
      const cellIdx = idx(x, y, z);
      const mesh = pieceMeshes.get(cellIdx);
      if (mesh && !seen.has(cellIdx)) {
        seen.add(cellIdx);
        meshes.push(mesh);
        mesh.material.emissive.setHex(glowHex);
        mesh.material.emissiveIntensity = 0.8;
      }
      pts.push(new THREE.Vector3(wx(x), restY(y), wz(z)));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: lineHex, transparent: true, opacity: 0.75 });
    const obj = new THREE.Line(geo, mat);
    scene.add(obj);
    glowLines.push(obj);
  }

  glowLine = glowLines[0] || null;
  winGlow = {
    meshes, line: glowLine, lines: glowLines, lineCount: glowLines.length,
    start: performance.now(), winner, glowHex, brownWin,
  };
}

function clearWinFx() {
  const oldLines = winGlow && winGlow.lines ? winGlow.lines : (glowLine ? [glowLine] : []);
  if (winGlow) {
    for (const m of winGlow.meshes) {
      m.material.emissiveIntensity = 0;
      m.material.emissive.setHex(0x000000);
      m.scale.setScalar(1);
    }
  }
  winGlow = null;

  for (const l of oldLines) {
    scene.remove(l);
    l.geometry.dispose();
    l.material.dispose();
  }
  glowLine = null;

  for (const m of pieceMeshes.values()) {
    m.material.emissiveIntensity = 0;
    m.material.emissive.setHex(0x000000);
    m.scale.setScalar(1);
  }
}

function updateGlow(now) {
  if (!winGlow) return;
  const t = (now - winGlow.start) / 1000;
  const pulse = 0.5 + 0.5 * Math.sin(t * 4.4);
  for (const m of winGlow.meshes) {
    // 棕方：发光弱很多、偏暖棕 —— 保持棕色，只是「亮起来闪」；白方维持原样金色
    m.material.emissiveIntensity = winGlow.brownWin ? 0.2 + pulse * 0.8 : 0.75 + pulse * 1.5;
    m.scale.setScalar(1 + 0.05 * pulse);
  }
  for (const l of winGlow.lines || []) l.material.opacity = 0.45 + pulse * 0.5;
}

/* ============================================================
   三连提示（可选）：某方有「3 子 + 1 个可落空位」的快赢线路时，
   让那 3 枚棋子 + 空位 闪一会儿，提醒双方这里有快赢的线路。
   只在房间选项 threatHint=true（房主开局前决定）时生效。
   - 等第三颗棋子彻底落稳（falling 清空）才开始闪；
   - 同样的 3 颗棋子（同一条线）一局只提示一次（对手没挡也不再提示）；
   - 只闪烁（3 子脉冲发光 + 空位光球），不画线。
   ============================================================ */
let threatFx = [];
let pendingThreatSync = false;    // 棋子还在下落：等落稳再开始闪
let announcedThreats = new Set(); // 本局已提示过的快赢线路 key（同一组 3 子只提示一次）
const THREAT_FLASH_MS = 2600;     // 每次闪多久
const THREAT_HZ = 2.2;            // 闪烁频率

function threatKeyOf(th) {
  return th.player + ':' + th.cells.map(([x, y, z]) => idx(x, y, z)).sort((a, b) => a - b).join(',');
}

/** 从棋盘找「快赢线路」：3 个同色子 + 1 个空位，且空位现在就能落（该柱最下面的空位） */
function findThreatLines(board) {
  const out = [];
  const low = (x, z) => {
    for (let y = 0; y < SIZE; y++) if (board[idx(x, y, z)] === 0) return y;
    return -1;
  };
  for (const line of WIN_LINES) {
    let w = 0, b = 0, empty = null, multi = false;
    for (const [x, y, z] of line) {
      const v = board[idx(x, y, z)];
      if (v === 1) w++;
      else if (v === 2) b++;
      else if (empty) { multi = true; break; }
      else empty = [x, y, z];
    }
    if (multi || !empty) continue;
    if (w !== 3 && b !== 3) continue;
    const [ex, ey, ez] = empty;
    if (low(ex, ez) !== ey) continue; // 空位现在落不到 → 还不是「一步就能赢」的线路
    const th = { player: w === 3 ? 1 : 2, cells: line, empty };
    th.key = threatKeyOf(th);
    out.push(th);
  }
  return out;
}

function spawnThreatFlash(th, now) {
  const white = th.player === 1;
  const glowColor = white ? 0xffc96a : 0xffa14a;
  const stoneColor = white ? COL_GLOW : COL_GLOW_BROWN;

  // 空位处放一个半透明「准落子」光球：一眼看出「这里落子就能赢」（它也在闪）
  const markMat = new THREE.MeshBasicMaterial({ color: glowColor, transparent: true, opacity: 0, depthWrite: false });
  const mark = new THREE.Mesh(pieceGeo, markMat);
  mark.position.set(wx(th.empty[0]), restY(th.empty[1]), wz(th.empty[2]));
  mark.renderOrder = 6;
  scene.add(mark);

  // 那 3 枚棋子按它们自己的颜色脉冲发光 —— 「闪烁」本体
  const stones = [];
  for (const [x, y, z] of th.cells) {
    const m = pieceMeshes.get(idx(x, y, z));
    if (m) { m.material.emissive.setHex(stoneColor); stones.push(m); }
  }
  threatFx.push({ key: th.key, player: th.player, mark, markMat, stones, start: now });
}

function disposeThreatFx(fx) {
  scene.remove(fx.mark);
  fx.markMat.dispose();
  for (const m of fx.stones) {
    if (!threatFx.some((f) => f !== fx && f.stones.includes(m))) {
      m.material.emissiveIntensity = 0;
      m.material.emissive.setHex(0x000000);
    }
  }
}

function clearThreatFx() {
  for (const fx of threatFx) disposeThreatFx(fx);
  threatFx = [];
}

function updateThreatFx(now) {
  if (!threatFx.length) return;
  for (let i = threatFx.length - 1; i >= 0; i--) {
    const fx = threatFx[i];
    const ms = now - fx.start;
    if (ms >= THREAT_FLASH_MS) { disposeThreatFx(fx); threatFx.splice(i, 1); continue; }
    const fade = Math.min(1, (THREAT_FLASH_MS - ms) / 350); // 结尾 0.35s 淡出
    const blink = 0.5 + 0.5 * Math.sin((ms / 1000) * Math.PI * 2 * THREAT_HZ);
    fx.markMat.opacity = (0.08 + blink * 0.34) * fade;
    fx.mark.scale.setScalar(1 + 0.09 * blink);
    for (const m of fx.stones) m.material.emissiveIntensity = (0.12 + blink * 0.8) * fade;
  }
}

/** 状态更新后调用：
 *  - 已经不存在（被挡 / 赢了）的线路立刻停闪；
 *  - 新的快赢线路要等第三颗棋子彻底落稳（falling 清空）再开始闪（见 finishThreatSync）；
 *  - 同一条线（同样的 3 颗棋子）一局只提示一次。 */
function syncThreatHints(st) {
  if (!st || !st.threatHint || st.status !== 'playing') {
    clearThreatFx();
    pendingThreatSync = false;
    return;
  }
  const threats = findThreatLines(st.board);
  const keys = new Set(threats.map((t) => t.key));
  for (let i = threatFx.length - 1; i >= 0; i--) {
    if (!keys.has(threatFx[i].key)) { disposeThreatFx(threatFx[i]); threatFx.splice(i, 1); }
  }
  if (falling.length === 0) finishThreatSync();
  else pendingThreatSync = true; // 第三颗棋子还在下落 → 等落稳再闪
}

/** 棋子彻底落稳后：给「这一局还没提示过」的快赢线路开始闪烁 */
function finishThreatSync() {
  pendingThreatSync = false;
  if (!state || !state.threatHint || state.status !== 'playing') return;
  const now = performance.now();
  for (const th of findThreatLines(state.board)) {
    if (announcedThreats.has(th.key)) continue; // 同一组 3 子只提示一次
    if (threatFx.some((f) => f.key === th.key)) continue;
    announcedThreats.add(th.key);
    spawnThreatFlash(th, now);
  }
}

function collectOccluders() {
  const arr = [];
  scene.traverse((o) => {
    if (o.isMesh && !o.userData.noOcclude) arr.push(o);
  });
  return arr;
}

/** 从相机位置看向 4 个获胜棋子中心，统计被别的东西挡住的条数 */
function countBlockedTargets(camPos, targets, occluders) {
  const rc = new THREE.Raycaster();
  let blocked = 0;
  for (const t of targets) {
    const dv = t.clone().sub(camPos);
    const len = dv.length();
    rc.set(camPos, dv.normalize());
    rc.near = 0.05;
    rc.far = len - 0.72; // 到棋子外表面之前停
    if (rc.intersectObjects(occluders, false).length) blocked++;
  }
  return blocked;
}

/** 计算「最清楚地看到这条线」的相机位置：
 *  在 36 个水平方向里挑 —— 镜头必须在房间内、不被其它柱子/棋子遮挡、
 *  不顺着连线方向看（避免透视缩短），并且尽量用够大的取景距离。
 */
/** 获胜取景：与方位无关的上下文（pts / 相机参数 / 遮挡物 / 外表面判断…） */
function makeWinViewCtx(line) {
  const pts = line.map(([x, y, z]) => new THREE.Vector3(wx(x), restY(y), wz(z)));
  const center = new THREE.Vector3();
  for (const p of pts) center.add(p);
  center.multiplyScalar(1 / pts.length);

  const dir = pts[pts.length - 1].clone().sub(pts[0]).normalize();
  const up = new THREE.Vector3(0, 1, 0);

  const extent = pts[pts.length - 1].distanceTo(pts[0]);
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const tanHalfView = Math.tan(fov / 2) * Math.min(1, camera.aspect);
  const baseDist = Math.max(MIN_ZOOM, (extent / 2) / tanHalfView * 1.45 + 1.8);

  const bound = WINVIEW_BOUND;
  const maxY = CEIL_Y - 0.8;
  const occluders = collectOccluders();
  const plantSpots = [{ x: -15.4, z: -15.4 }, { x: 15.2, z: -15.2 }];

  // 这条线的 4 颗棋子是否都贴在某个「外表面」上（x / z 外表面决定从哪一侧看）
  const xs = line.map((c) => c[0]);
  const zs = line.map((c) => c[2]);
  const outer = [];
  if (xs.every((v) => v === 0)) outer.push([-1, 0]);
  if (xs.every((v) => v === 3)) outer.push([1, 0]);
  if (zs.every((v) => v === 0)) outer.push([0, -1]);
  if (zs.every((v) => v === 3)) outer.push([0, 1]);
  const hasOuter = outer.length > 0;
  // 中间层：连线中心的格坐标 → 判断从一侧看「要穿过几层柱子」
  const cxg = xs.reduce((s, v) => s + v, 0) / xs.length;
  const czg = zs.reduce((s, v) => s + v, 0) / zs.length;

  return {
    line, pts, center, dir, up, fov, tanHalfView, baseDist, bound, maxY, occluders, plantSpots,
    xs, zs, outer, hasOuter, cxg, czg,
    ELEVS: [0.22, 0.38, 0.62],
    candidates: [],
    best: null,
  };
}

const WINVIEW_AZ = 36; // 36 个水平方位

/** 评估第 i 个水平方位（36 个方位之一）的全部仰角候选（打分逻辑与原 computeWinView 完全一致） */
function scoreWinViewAzimuth(ctx, i) {
  const { pts, center, dir, baseDist, bound, maxY, occluders, plantSpots, outer, hasOuter, cxg, czg, ELEVS, candidates } = ctx;
  const th = (i / WINVIEW_AZ) * Math.PI * 2;
  const hx = Math.cos(th);
  const hz = Math.sin(th);

  // 外表面上的线：只从外表面「外侧」看（比如 z=3 面上的线 → 镜头在 +z 一侧）
  let faceDot = 1;
  if (hasOuter) {
    faceDot = -1;
    for (const n of outer) faceDot = Math.max(faceDot, hx * n[0] + hz * n[1]);
    if (faceDot < 0.15) return;
  }

  for (const elev of ELEVS) {
    const vd = new THREE.Vector3(hx, elev, hz).normalize();
    const align = Math.abs(vd.dot(dir));
    if (align > 0.86) continue; // 几乎顺着线条看 → 透视缩短，看不清
    // 穿过几层柱子：线在中间层（如 z=1）时，从 z=0 那侧看只穿 1 层；从 +z 侧要穿 z=2、z=3 两层
    const depth = Math.abs(hx) * (hx > 0 ? 3 - cxg : cxg) + Math.abs(hz) * (hz > 0 ? 3 - czg : czg);

    // 距离受房间边界约束（镜头必须在房间中）
    let d = baseDist;
    if (Math.abs(vd.x) > 1e-5) d = Math.min(d, ((vd.x > 0 ? bound : -bound) - center.x) / vd.x);
    if (Math.abs(vd.z) > 1e-5) d = Math.min(d, ((vd.z > 0 ? bound : -bound) - center.z) / vd.z);
    if (vd.y > 1e-5) d = Math.min(d, (maxY - center.y) / vd.y);
    if (d < 8.0) continue;

    const pos = center.clone().addScaledVector(vd, d);

    // 别让镜头撞进角落的盆栽
    let inPlant = false;
    for (const pl of plantSpots) {
      const qx = pos.x - pl.x;
      const qz = pos.z - pl.z;
      if (qx * qx + qz * qz < 10.24) { inPlant = true; break; }
    }
    if (inPlant) continue;

    const blocked = countBlockedTargets(pos, pts, occluders);
    // 评分：被挡 >> 外表面没正对 >> 透视缩短（align 越小越「正对这条线」） >> 距离 / 仰角偏好
    const score =
      blocked * 100 +
      (hasOuter ? (1 - faceDot) * 70 : 0) +
      depth * 25 +
      align * 55 +
      (baseDist - d) * 3 +
      Math.abs(elev - 0.38) * 25;
    candidates.push({
      deg: Math.round((th * 180) / Math.PI), elev, faceDot: +faceDot.toFixed(2),
      align: +align.toFixed(2), blocked, depth: +depth.toFixed(2), d: +d.toFixed(1), score: +score.toFixed(1),
    });
    if (!ctx.best || score < ctx.best.score) {
      ctx.best = { pos, dist: d, score, deg: Math.round((th * 180) / Math.PI), elev };
    }
  }
}

/** 收尾：记录候选、兜底、视线中心下移 → 返回 { pos, center, dist, deg, elev } */
function finishWinViewCtx(ctx) {
  lastWinViewCandidates = ctx.candidates;
  let best = ctx.best;

  // 兜底（理论上不会走到）：朝房间中心方向给一个中距离视角
  if (!best) {
    const horiz = new THREE.Vector3(-ctx.center.x, 0, -ctx.center.z);
    if (horiz.lengthSq() < 1e-4) horiz.set(1, 0, 0);
    horiz.normalize();
    const vd = horiz.clone().addScaledVector(ctx.up, 0.38).normalize();
    const d = Math.min(ctx.baseDist, 10);
    best = { pos: ctx.center.clone().addScaledVector(vd, d), dist: d };
  }

  // 视线中心略向下移 → 整条获胜线在画面里偏上，不被底部结算面板遮住
  const aim = ctx.center.clone().addScaledVector(ctx.up, -best.dist * Math.tan(ctx.fov / 2) * 0.13);
  return { pos: best.pos, center: aim, dist: best.dist, deg: best.deg, elev: best.elev };
}

function computeWinView(line) {
  const ctx = makeWinViewCtx(line);
  for (let i = 0; i < WINVIEW_AZ; i++) scoreWinViewAzimuth(ctx, i);
  return finishWinViewCtx(ctx);
}

/* ---------- 多条四连（一手同时连成 N 条线）的取景 ----------
   要求：所有连线上的棋子都进画面、不被挡，且视线不要顺着某条线看（会把那条线压成一个点）。
   单线时仍用上面的 computeWinView（结果完全不变）；这里只在 lines.length > 1 时使用。 */
function makeWinViewCtxMulti(lines) {
  const seen = new Set();
  const pts = [];
  for (const line of lines) {
    for (const [x, y, z] of line) {
      const i = idx(x, y, z);
      if (seen.has(i)) continue;
      seen.add(i);
      pts.push(new THREE.Vector3(wx(x), restY(y), wz(z)));
    }
  }
  const center = new THREE.Vector3();
  for (const p of pts) center.add(p);
  center.multiplyScalar(1 / pts.length);

  const dirs = lines.map((line) => {
    const a = new THREE.Vector3(wx(line[0][0]), restY(line[0][1]), wz(line[0][2]));
    const b = new THREE.Vector3(wx(line[3][0]), restY(line[3][1]), wz(line[3][2]));
    return b.sub(a).normalize();
  });
  let extent = 0;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) extent = Math.max(extent, pts[i].distanceTo(pts[j]));

  const fov = THREE.MathUtils.degToRad(camera.fov);
  const tanHalfView = Math.tan(fov / 2) * Math.min(1, camera.aspect);
  const baseDist = Math.max(MIN_ZOOM, (extent / 2) / tanHalfView * 1.45 + 1.8);
  const bound = WINVIEW_BOUND;
  const maxY = CEIL_Y - 0.8;
  return {
    multi: true, lines, pts, center, dirs, fov,
    baseDist, bound, maxY,
    occluders: collectOccluders(),
    plantSpots: [{ x: -15.4, z: -15.4 }, { x: 15.2, z: -15.2 }],
    ELEVS: [0.22, 0.38, 0.62, 0.9, 1.2, 1.6], // 多线时也试更高的俯角：两条线在屏幕上分得更开
    candidates: [],
    best: null,
  };
}

function scoreWinViewAzimuthMulti(ctx, i) {
  const { pts, center, dirs, baseDist, bound, maxY, occluders, plantSpots, ELEVS, candidates, fov } = ctx;
  const th = (i / WINVIEW_AZ) * Math.PI * 2;
  const hx = Math.cos(th);
  const hz = Math.sin(th);

  for (const elev of ELEVS) {
    const vd = new THREE.Vector3(hx, elev, hz).normalize();
    let alignMax = 0;
    let alignSum = 0;
    for (const d of dirs) {
      const a = Math.abs(vd.dot(d));
      if (a > alignMax) alignMax = a;
      alignSum += a;
    }
    if (alignMax > 0.9) continue; // 几乎顺着某条线看 → 那条线被压成一个点
    const alignAvg = alignSum / dirs.length;

    let d = baseDist;
    if (Math.abs(vd.x) > 1e-5) d = Math.min(d, ((vd.x > 0 ? bound : -bound) - center.x) / vd.x);
    if (Math.abs(vd.z) > 1e-5) d = Math.min(d, ((vd.z > 0 ? bound : -bound) - center.z) / vd.z);
    if (vd.y > 1e-5) d = Math.min(d, (maxY - center.y) / vd.y);
    if (d < 8.0) continue;

    const pos = center.clone().addScaledVector(vd, d);

    let inPlant = false;
    for (const pl of plantSpots) {
      const qx = pos.x - pl.x;
      const qz = pos.z - pl.z;
      if (qx * qx + qz * qz < 10.24) { inPlant = true; break; }
    }
    if (inPlant) continue;

    const blocked = countBlockedTargets(pos, pts, occluders);

    // 所有棋子都得在画面里：与视线中心的最大夹角要小于 fov/2 的 82%（留边给画框/结算条）
    let outOfFrame = 0;
    const back = vd.clone().negate();
    for (const p of pts) {
      if (p.clone().sub(pos).angleTo(back) > fov * 0.5 * 0.82) outOfFrame++;
    }

    // 多条线在屏幕上的投影夹角：太小就会叠在一起 → 罚（要能把多条线分开看）
    let minSep = Math.PI;
    const projDirs = [];
    for (const dir of dirs) {
      const dd = dir.clone().addScaledVector(vd, -dir.dot(vd));
      projDirs.push(dd.lengthSq() < 1e-6 ? null : dd.normalize());
    }
    for (let a = 0; a < projDirs.length; a++) {
      for (let b = a + 1; b < projDirs.length; b++) {
        if (!projDirs[a] || !projDirs[b]) { minSep = 0; continue; }
        const ang = Math.acos(Math.max(-1, Math.min(1, projDirs[a].dot(projDirs[b]))));
        if (ang < minSep) minSep = ang;
      }
    }
    const sepPenalty = Math.max(0, 1.0 - minSep) * 55;

    const score =
      blocked * 120 +
      outOfFrame * 45 +
      alignMax * 70 +
      alignAvg * 25 +
      sepPenalty +
      (baseDist - d) * 3 +
      Math.abs(elev - 0.38) * 25;
    candidates.push({
      deg: Math.round((th * 180) / Math.PI), elev,
      alignMax: +alignMax.toFixed(2), alignAvg: +alignAvg.toFixed(2),
      sep: +(minSep * 180 / Math.PI).toFixed(1),
      blocked, outOfFrame, d: +d.toFixed(1), score: +score.toFixed(1),
    });
    if (!ctx.best || score < ctx.best.score) {
      ctx.best = { pos, dist: d, score, deg: Math.round((th * 180) / Math.PI), elev, blocked, outOfFrame };
    }
  }
}

function finishWinViewCtxMulti(ctx) {
  lastWinViewCandidates = ctx.candidates;
  const best = ctx.best;
  if (!best) return computeWinView(ctx.lines[0]); // 兜底（几乎不会走到）
  const up = new THREE.Vector3(0, 1, 0);
  const aim = ctx.center.clone().addScaledVector(up, -best.dist * Math.tan(ctx.fov / 2) * 0.13);
  return { pos: best.pos, center: aim, dist: best.dist, deg: best.deg, elev: best.elev, blocked: best.blocked, outOfFrame: best.outOfFrame };
}

function computeWinViewMulti(lines) {
  const ctx = makeWinViewCtxMulti(lines);
  for (let i = 0; i < WINVIEW_AZ; i++) scoreWinViewAzimuthMulti(ctx, i);
  return finishWinViewCtxMulti(ctx);
}

/** 统一入口：单线 → 原来的 computeWinView（结果不变）；多线 → computeWinViewMulti */
function computeWinViewAny(lines) {
  return lines.length > 1 ? computeWinViewMulti(lines) : computeWinView(lines[0]);
}

/* 提前算好获胜取景：最后一枚棋子下落（约 0.7s）的空闲时间里分小段算完，
   这样「弹出你赢了 + 开始转镜头」那一帧不用再同步算 ~13ms 的遮挡检测（不掉帧）。 */
let winViewPrep = null; // { key, ready }
function winViewKeyOf(lines) { return lines.map((line) => line.map((c) => c.join(',')).join('|')).join('||'); }
function prepareWinView(lines) {
  try {
    const key = winViewKeyOf(lines);
    if (winViewPrep && winViewPrep.key === key) return;
    const ctx = lines.length > 1 ? makeWinViewCtxMulti(lines) : makeWinViewCtx(lines[0]);
    const prep = { key, ready: null };
    winViewPrep = prep;
    let i = 0;
    const wantIdle = typeof window.requestIdleCallback === 'function';
    const step = (deadline) => {
      if (winViewPrep !== prep) return;
      const t0 = performance.now();
      while (i < WINVIEW_AZ) {
        if (ctx.multi) scoreWinViewAzimuthMulti(ctx, i++);
        else scoreWinViewAzimuth(ctx, i++);
        const elapsed = performance.now() - t0;
        const idleLeft = deadline && typeof deadline.timeRemaining === 'function' ? deadline.timeRemaining() : 6 - elapsed;
        if (elapsed > 3.5 || idleLeft < 1.5) break;
      }
      if (i < WINVIEW_AZ) {
        if (wantIdle) window.requestIdleCallback(step, { timeout: 150 });
        else setTimeout(() => step(), 0);
      } else if (winViewPrep === prep) {
        prep.ready = ctx.multi ? finishWinViewCtxMulti(ctx) : finishWinViewCtx(ctx);
      }
    };
    if (wantIdle) window.requestIdleCallback(step, { timeout: 150 });
    else setTimeout(() => step(), 0);
  } catch { /* 预计算失败 → presentWin 里退回同步 computeWinView */ }
}

function tweenCamera(toPos, toTarget, duration = 1200) {
  cameraTween = {
    fromPos: camera.position.clone(),
    toPos: toPos.clone(),
    fromTarget: controls.target.clone(),
    toTarget: toTarget.clone(),
    start: performance.now(),
    duration,
  };
  controls.enabled = false;
}

function updateCameraTween(now) {
  if (!cameraTween) return;
  const tw = cameraTween;
  const t = Math.min(1, (now - tw.start) / tw.duration);
  // 视角缓动：由快变慢（ease-out cubic）—— 起步转得快，临近到位慢慢停住
  const e = 1 - Math.pow(1 - t, 3);
  camera.position.lerpVectors(tw.fromPos, tw.toPos, e);
  controls.target.lerpVectors(tw.fromTarget, tw.toTarget, e);
  camera.lookAt(controls.target);

  if (t >= 1) {
    cameraTween = null;
    controls.enabled = !rematchFx; // 过场（镜头到位→起飞中）不还控制权，飞完回初始视角才还
    controls.update();
    // 若这是「再来一局」过场最后的镜头归位 → 过场彻底结束，放行期间挂起的新 state
    if (rematchGate && !rematchFx) finishRematchGate();
  }
}

function resetCameraToDefault(animate = true, duration = 900) {
  controls.minDistance = MIN_ZOOM; // 恢复常规缩放范围
  if (!animate) {
    cameraTween = null;
    camera.position.copy(DEFAULT_CAM_POS);
    controls.target.copy(DEFAULT_CAM_TARGET);
    controls.enabled = true;
    controls.update();
    return;
  }
  tweenCamera(DEFAULT_CAM_POS, DEFAULT_CAM_TARGET, duration);
}

/* ============================================================
   悬停 / 点击落子
   ============================================================ */
function lowestEmptyClient(x, z) {
  if (!state) return -1;
  for (let y = 0; y < SIZE; y++) {
    if (state.board[idx(x, y, z)] === 0) return y;
  }
  return -1;
}

function canPlayNow() {
  return (
    currentScreen === 'game' &&
    !!state &&
    state.status === 'playing' &&
    state.turn === myIndex &&
    !pendingMove &&
    !cameraTween &&
    !rematchFx &&
    myIndex >= 0
  );
}

/** 柱顶（柱帽球心）投影到屏幕上的 CSS 像素位置 */
function topScreenPoint(col) {
  const rect = renderer.domElement.getBoundingClientRect();
  scratchVec.set(wx(col.x), POLE_HEIGHT, wz(col.z)).project(camera);
  return {
    x: rect.left + ((scratchVec.x + 1) / 2) * rect.width,
    y: rect.top + ((1 - scratchVec.y) / 2) * rect.height,
  };
}

/** 从镜头看过去，这根柱子的柱顶有没有被别的柱子/棋子挡住 */
function isTopVisible(col) {
  scratchVec.set(wx(col.x), POLE_HEIGHT, wz(col.z));
  scratchVec2.copy(scratchVec).sub(camera.position).normalize();
  raycaster.set(camera.position, scratchVec2);
  const hits = raycaster.intersectObjects(pickables, false);
  return !hits.length || hits[0].object.userData.col.key === col.key;
}

function pickColumn(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerVec.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerVec.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerVec, camera);

  // 1) 精准：直接打真实可见的几何体（柱身 r=0.16 / 柱帽 / 柱脚 / 棋子）
  //    低视角下不会再被「隐形大热区」抢走 —— 点到哪根就是哪根。
  const hits = raycaster.intersectObjects(pickables, false);
  if (hits.length) return hits[0].object.userData.col;

  // 2) 宽容兜底：没打中几何体时，取离点击点最近、且从镜头看没被挡住的「柱顶」
  //    （鼠标 28px / 触屏 46px）—— 点柱顶附近仍然好选，又不会选到前面一根。
  const threshold = e.pointerType === 'touch' ? 46 : 28;
  let best = null;
  let bestD = Infinity;
  for (const col of columnByKey.values()) {
    const s = topScreenPoint(col);
    const d = Math.hypot(e.clientX - s.x, e.clientY - s.y);
    if (d > threshold || d >= bestD) continue;
    if (!isTopVisible(col)) continue;
    bestD = d;
    best = col;
  }
  return best;
}

function setHover(col) {
  if (hoverCol && (!col || hoverCol.key !== col.key)) {
    const prev = poleByColumn.get(hoverCol.key);
    if (prev) { prev.mat.emissive.setHex(0x000000); prev.mat.emissiveIntensity = 0; }
  }
  hoverCol = col || null;

  if (!hoverCol) {
    ghostMesh.visible = false;
    touchPinned = false;
    return;
  }

  const entry = poleByColumn.get(hoverCol.key);
  if (entry) { entry.mat.emissive.setHex(0x3a6ad8); entry.mat.emissiveIntensity = 0.6; }

  const level = lowestEmptyClient(hoverCol.x, hoverCol.z);
  if (level >= 0 && canPlayNow()) {
    ghostMesh.visible = true;
    ghostMesh.position.set(wx(hoverCol.x), restY(level), wz(hoverCol.z));
    ghostMesh.material.color.setHex(myIndex === 0 ? 0xfff2cf : 0xd99257);
  } else {
    ghostMesh.visible = false;
  }
}

function handleClick(e) {
  if (!canPlayNow()) return;
  const col = pickColumn(e);
  if (!col) return;

  const level = lowestEmptyClient(col.x, col.z);
  if (level < 0) {
    showToast('这根柱子已经放满了，换一根吧');
    return;
  }

  pendingMove = true;
  wsSend({ type: 'move', x: col.x, z: col.z });
  setHover(null);
  refreshHud();
}

/** 触屏点击（两段式）：第一次点柱子 → 选中高亮；再点同一根亮着的柱子 → 才落子 */
function handleTouchTap(e) {
  retryLandscapeOnTouch(); // 进对局后第一次触屏：这是新的用户手势，再试一次自动横屏
  if (!canPlayNow()) return;
  const col = pickColumn(e);
  if (!col) { setHover(null); refreshHud(); return; }

  if (touchPinned && hoverCol && hoverCol.key === col.key) {
    const level = lowestEmptyClient(col.x, col.z);
    if (level < 0) {
      showToast('这根柱子已经放满了，换一根吧');
      setHover(null);
      refreshHud();
      return;
    }
    pendingMove = true;
    wsSend({ type: 'move', x: col.x, z: col.z });
    setHover(null);
    refreshHud();
    return;
  }

  // 第一次点（或换了一根柱子）：高亮 + 显示落点预览，等待再次点击确认
  setHover(col);
  touchPinned = true;
  refreshHud();
}

function bindPointer() {
  const el = renderer.domElement;
  let down = null;

  el.addEventListener('pointerdown', (e) => {
    if (e.button === 0) down = { x: e.clientX, y: e.clientY };
  });

  el.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    if (touchPinned) { touchPinned = false; refreshHud(); }
    if (!canPlayNow()) {
      if (hoverCol) setHover(null);
      return;
    }
    const hit = pickColumn(e);
    if (!hit) {
      if (hoverCol) setHover(null);
      return;
    }
    if (!hoverCol || hoverCol.key !== hit.key) setHover(hit);
  });

  el.addEventListener('pointerleave', () => {
    if (hoverCol && !touchPinned) setHover(null);
  });

  el.addEventListener('pointerup', (e) => {
    if (!down) return;
    const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (dist > 6) return; // 拖动视角，不算点击
    if (e.button !== 0) return;
    if (e.pointerType === 'touch') handleTouchTap(e);
    else handleClick(e);
  });

  el.addEventListener('pointercancel', () => { down = null; });
}

/* ============================================================
   音效：落子「嗒嗒嗒」用真实录音（public/audio/marble-bounce.mp3）；
   胜利音用 WebAudio 合成
   ============================================================ */
let audioCtx = null;

function getAudio() {
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch {
    return null;
  }
}

// 落子音效：用户提供的「弹珠桌面弹跳_嗒嗒嗒片段」录音（public/audio/marble-bounce.mp3）
let bounceAudio = null;
function primeBounceAudio() {
  try {
    if (!bounceAudio) {
      bounceAudio = new Audio('./audio/marble-bounce.mp3');
      bounceAudio.preload = 'auto';
      bounceAudio.volume = 0.9;
      if (bounceAudio.load) bounceAudio.load();
    }
  } catch { /* ignore */ }
}

/** 落子：棋子第一次碰到桌面时播放弹珠弹跳录音（嗒嗒嗒） */
function playMarbleBounce() {
  try {
    primeBounceAudio();
    if (!bounceAudio) return;
    try { bounceAudio.currentTime = 0; } catch { /* ignore */ }
    const p = bounceAudio.play();
    if (p && p.catch) p.catch(() => {});
  } catch { /* ignore */ }
}

function playWinChime() {
  const ctx = getAudio();
  if (!ctx) return;
  try {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const t = ctx.currentTime + i * 0.1;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.085, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.5);
    });
  } catch { /* ignore */ }
}

/* ============================================================
   WebSocket 联机
   ============================================================ */
let ws = null;
let wsConnected = false;
let everConnected = false;
let usingHttp = false;   // WS 连不上时自动降级为 HTTP 长轮询（公网隧道不支持 WS 时用）
let httpId = null;

function wsSend(obj) {
  if (usingHttp) {
    httpAction(obj);
    return true;
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  showToast('还没连上服务器，请稍等片刻…');
  return false;
}

function connect() {
  // 调试：URL 加 ?http 可强制走 HTTP 轮询传输（正常会自动降级）
  if (new URLSearchParams(location.search).has('http')) {
    tryHttpFallback();
    return;
  }
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const sock = new WebSocket(proto + location.host + '/ws');
  ws = sock;
  let opened = false;
  const fallbackTimer = setTimeout(() => { if (!opened) tryHttpFallback(); }, 5000);

  sock.addEventListener('open', () => {
    opened = true;
    clearTimeout(fallbackTimer);
    wsConnected = true;
    everConnected = true;
  });

  sock.addEventListener('message', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    onMessage(m);
  });

  sock.addEventListener('close', () => {
    clearTimeout(fallbackTimer);
    wsConnected = false;
    if (usingHttp) return;
    if (!opened) { tryHttpFallback(); return; } // WS 握手失败（如隧道不支持）→ 自动降级
    if (everConnected && currentScreen !== 'connlost') showConnLost();
  });

  sock.addEventListener('error', () => { /* close 事件会处理 */ });
}

/** 降级：用 HTTP 长轮询（/api/action + /api/poll）继续游戏 */
function tryHttpFallback() {
  if (usingHttp) return;
  usingHttp = true;
  try { if (ws && ws.readyState === WebSocket.OPEN) ws.close(); } catch { /* ignore */ }
  httpId = 'h' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  wsConnected = true;
  everConnected = true;
  httpPollLoop();
}

async function httpAction(msg) {
  if (!httpId) return;
  try {
    const res = await fetch('./api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: httpId, ...msg }),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    for (const m of data.messages || []) onMessage(m);
  } catch (e) {
    pendingMove = false;
    refreshHud();
    showToast('连接服务器失败，请稍后重试');
  }
}

async function httpPollLoop() {
  while (usingHttp) {
    try {
      const res = await fetch('./api/poll?id=' + encodeURIComponent(httpId), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      for (const m of data.messages || []) onMessage(m);
    } catch (e) {
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
}

function onMessage(m) {
  switch (m.type) {
    case 'assigned':
      myIndex = m.playerIndex;
      myName = m.name || myName;
      break;
    case 'state':
      onState(m);
      break;
    case 'error':
      pendingMove = false;
      showToast(m.message || '出错了');
      refreshHud();
      break;
    case 'opponentLeft':
      showToast('对手离开了房间');
      goHome();
      break;
    default:
      break;
  }
}

/* ============================================================
   服务器状态处理
   ============================================================ */
/** 等待页「谁先手」分段按钮与房间当前 starter 同步 */
function syncWaitStarterUi(st) {
  const cur = st && st.starter === 1 ? 1 : 0;
  for (const b of dom.waitStarter.querySelectorAll('.seg-btn')) {
    b.setAttribute('aria-pressed', Number(b.dataset.starter) === cur ? 'true' : 'false');
  }
}

function onState(st) {
  if (!awaitingRoom) return;

  // 过场（棋子飞行 + 镜头归位）还没结束 → 新 state 先挂起，等彻底结束再应用
  // （人机先手时：机器算好的那一步要等飞完 + 视角调好之后才落下）
  if (rematchGate) { rematchDeferred = st; return; }

  const prev = state;
  state = st;
  pendingMove = false;

  if (st.status === 'waiting') {
    setScreen('wait');
    dom.waitCode.textContent = st.code;
    dom.hudCode.textContent = st.code;
    dom.hudCodeLabel.textContent = '房间';
    dom.waitThreat.checked = !!st.threatHint;
    syncWaitStarterUi(st);
    const host = st.players[0];
    dom.waitMe.textContent = `你执白 · ${st.starter === 1 ? '客人先手' : '你先手'}${host ? ' · ' + host.name : ''}`;
    return;
  }

  const isNewRound =
    st.moveCount === 0 &&
    (!prev || prev.code !== st.code || prev.moveCount !== 0 || prev.status === 'waiting');

  // 「再来一局」：同一房间、上一局刚结束（over 且有棋子）→ 新一局 moveCount=0
  const isRematch =
    isNewRound && !!prev && prev.code === st.code && prev.status === 'over' && prev.moveCount > 0 &&
    st.status === 'playing';

  if (isNewRound) {
    roundSeq++;
    scheduledWinKey = '';
    pendingEndState = null;
    pendingEndSeq = -1;
    clearWinFx();
    clearThreatFx();
    announcedThreats.clear();
    pendingThreatSync = false;
    if (isRematch && pieceMeshes.size > 0 && !rematchFx) {
      // 过场：结算框下滑 → 棋子分层错峰飞上天 → 飞完才把视角转回初始
      startRematchTransition(st);
    } else {
      hideResult();
      resetCameraToDefault(true);
    }
  }

  if (!rematchFx) reconcileBoard(st.board);
  setHover(null);
  setScreen('game');
  refreshHud();
  syncThreatHints(st);
  if (rematchFx) dom.hintText.textContent = '新的一局开始…';

  // 手机竖屏进对局：如果自动横屏被浏览器拒绝，提示一次怎么手动横屏
  if (!landscapeHintShown && IS_MOBILE && window.innerHeight > window.innerWidth) {
    landscapeHintShown = true;
    setTimeout(() => {
      if (!isLandscapeNow()) {
        showToast(
          IS_WECHAT
            ? '微信里横屏：先到微信「我 → 设置 → 通用」开启「横屏模式」再把手机横过来；或点右上角 ··· → 在浏览器中打开'
            : IS_QUARK
              ? '夸克：设置里打开「全屏显示」后可自动横屏；也可点右下角「⇄ 横屏全屏」，或开「自动旋转」把手机横过来'
              : '横屏体验更好：点右下角「⇄ 横屏全屏」，或打开手机「自动旋转」后把手机横过来',
          'ok',
          (IS_WECHAT || IS_QUARK) ? 5200 : 4200
        );
      }
    }, 900);
  }

  if (st.status === 'over') {
    const key = `${st.code}|${st.moveCount}|${st.winner}`;
    if (scheduledWinKey !== key) {
      scheduledWinKey = key;
      pendingEndState = st;
      pendingEndSeq = roundSeq;
      // 最后一枚棋子还要下落 ~0.7s → 趁这会的空闲时间把获胜取景预计算好（弹结算那帧不卡）
      if (st.winner >= 0 && st.winLine) prepareWinView(winLinesOf(st));
    }
  }
}

/** 从 state 取全部获胜线（新字段 winLines；兼容旧字段 winLine） */
function winLinesOf(st) {
  if (!st) return [];
  if (Array.isArray(st.winLines) && st.winLines.length) return st.winLines;
  return st.winLine ? [st.winLine] : [];
}

function lineTypeName(line) {
  if (!line) return '';
  const a = line[0];
  const b = line[line.length - 1];
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const n = d.filter((v) => v !== 0).length;
  if (n === 3) return '体对角线四连';
  if (n === 2) return '面对角线四连';
  if (d[1] !== 0) return '竖直四连';
  return '水平四连';
}

function presentWin(st) {
  const tp0 = performance.now();
  const winLineList = winLinesOf(st);
  startGlow(winLineList, st.winner);
  const tp1 = performance.now();
  // 优先用「棋子下落期间」预计算好的取景（没有就现场算，结果一致）
  let view = null;
  const vKey = winViewKeyOf(winLineList);
  if (winViewPrep && winViewPrep.key === vKey && winViewPrep.ready) view = winViewPrep.ready;
  if (!view) view = computeWinViewAny(winLineList);
  winViewPrep = null;
  const tp2 = performance.now();
  winViewInfo = {
    lineCount: winLineList.length,
    blocked: view.blocked != null ? view.blocked : null,
    outOfFrame: view.outOfFrame != null ? view.outOfFrame : null,
    dist: +view.dist.toFixed(2),
    deg: view.deg != null ? view.deg : null,
    elev: view.elev != null ? view.elev : null,
    pos: view.pos.toArray().map((v) => +v.toFixed(2)),
    target: view.center.toArray().map((v) => +v.toFixed(2)),
  };
  // 获胜取景可能比平时允许的最近距离更近一点：临时放宽 minDistance
  controls.minDistance = Math.min(MIN_ZOOM, view.dist - 0.05);
  tweenCamera(view.pos, view.center, 3000); // 慢两倍（原 1500ms）+ ease-out 由快变慢
  const tp2c = performance.now();
  playWinChime();
  const tp2b = performance.now();

  const win = st.winner === myIndex;
  dom.resultTitle.textContent = win ? '你赢了！' : '你输了';
  const winLabels = winLineList.map(lineTypeName);
  const colorTxt = st.winner === 0 ? '白' : '棕';
  dom.resultSub.textContent = winLineList.length > 1
    ? `一手连成 ${winLineList.length} 条四子线（${winLabels.join(' + ')}） · ${colorTxt}色棋子`
    : `${winLabels[0] || ''} · ${colorTxt}色棋子连成一线`;
  dom.btnRematch.disabled = false;
  dom.btnRematch.textContent = '再来一局';
  dom.result.classList.remove('leaving');
  dom.result.classList.remove('hidden');
  dom.hint.classList.add('hidden');
  dom.toolbar.classList.add('hidden');
  const tp3 = performance.now();
  winPerf = {
    glow: +(tp1 - tp0).toFixed(1),
    view: +(tp2 - tp1).toFixed(1),
    cam: +(tp2b - tp2).toFixed(1),
    tween: +(tp2c - tp2).toFixed(1),
    chime: +(tp2b - tp2c).toFixed(1),
    dom: +(tp3 - tp2b).toFixed(1),
    rest: +(tp3 - tp2).toFixed(1),
    total: +(tp3 - tp0).toFixed(1),
  };
}

function presentDraw() {
  dom.resultTitle.textContent = '平局';
  dom.resultSub.textContent = '棋盘已满，双方都没能连成四子。';
  dom.btnRematch.disabled = false;
  dom.btnRematch.textContent = '再来一局';
  dom.result.classList.remove('leaving');
  dom.result.classList.remove('hidden');
  dom.hint.classList.add('hidden');
  dom.toolbar.classList.add('hidden');
}

function hideResult() {
  clearTimeout(rematchResultTimer);
  rematchResultTimer = null;
  dom.result.classList.remove('leaving');
  dom.result.classList.add('hidden');
  dom.btnRematch.disabled = false;
  dom.btnRematch.textContent = '再来一局';
}

/* ============================================================
   再来一局过场（收到新一局 state 时触发）
   ① 结算框（你赢了 / 你输了）向下滑出画面
   ② 旧棋子从最高层到最底层依次起飞，层内随机顺序、每枚错峰；
      各自加速往天上飞（后段淡出），整段 ≈ 2s
   ③ 飞完立刻把镜头缓动回初始视角（900ms）
   过场期间不能落子（canPlayNow 检查 rematchFx）；若过场中对手 / 电脑已经落子
   （新 state 到达），立刻收尾并把最新棋盘同步上来。
   ============================================================ */
const REMATCH_FLIGHT_TOTAL = 1080; // 最后一批棋子的起飞时刻（飞行段 ≈ 1.08s）
const REMATCH_RESULT_MS = 320;     // 结算框下滑动画时长
const REMATCH_CAM_IN_MS = 640;     // 起飞前：镜头先「拉到最远 + 转向俯视全景」的时间（原 320 ×2）
const REMATCH_BACK_MS = 600;       // 飞完：镜头转回初始视角的时间（原 300 ×2）
const REMATCH_FADE_FROM = 0.72;    // 飞行进度超过这个值开始淡出
// 整体 ≈ 2.3s：镜头 640 + 飞行 ~1080 + 归位 600（视角缓动都是「由快变慢」ease-out）

/** 再来一局过场用：最远的俯视全景机位（同时缩小 + 转向看得最清楚的角度）
 *  - 方位角跟初始机位一致，俯角抬到 42° → 整个棋盘 + 上空都看得清（棋子往天上飞）
 *  - 距离取规则允许的最远：镜头水平投影不超出墙面（ROOM_HALF - 0.45），且 ≤ MAX_ZOOM */
function rematchOverviewView() {
  const elev = THREE.MathUtils.degToRad(42);
  const az = Math.atan2(DEFAULT_CAM_POS.x - DEFAULT_CAM_TARGET.x, DEFAULT_CAM_POS.z - DEFAULT_CAM_TARGET.z);
  const dir = new THREE.Vector3(
    Math.cos(elev) * Math.sin(az),
    Math.sin(elev),
    Math.cos(elev) * Math.cos(az)
  );
  const horiz = Math.hypot(dir.x, dir.z);
  const dist = Math.min(MAX_ZOOM, (ROOM_HALF - 0.45) / horiz);
  return { pos: DEFAULT_CAM_TARGET.clone().addScaledVector(dir, dist), target: DEFAULT_CAM_TARGET.clone(), dist };
}

function startRematchTransition(st) {
  controls.enabled = false; // 过场期间不让人拖视角（飞完会自动转回初始视角）
  rematchGate = true;       // 过场彻底结束前（飞完 + 镜头归位），新 state 一律先挂起
  rematchDeferred = null;
  // ① 结算框向下滑出（CSS 动画 .leaving），动画播完再真正隐藏
  dom.result.classList.remove('hidden');
  dom.result.classList.add('leaving');
  clearTimeout(rematchResultTimer);
  rematchResultTimer = setTimeout(() => {
    rematchResultTimer = null;
    dom.result.classList.add('hidden');
    dom.result.classList.remove('leaving');
    dom.btnRematch.disabled = false;
    dom.btnRematch.textContent = '再来一局';
  }, REMATCH_RESULT_MS);

  // ② 收集旧棋子 → 按层（y=3 最高 → y=0 最低），层内 Fisher–Yates 洗牌 → 依次错峰起飞
  const layers = [[], [], [], []];
  for (const [i, mesh] of pieceMeshes.entries()) layers[Math.floor(i / (SIZE * SIZE))].push({ i, mesh });
  const ordered = [];
  for (let y = SIZE - 1; y >= 0; y--) {
    const layer = layers[y];
    for (let k = layer.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [layer[k], layer[j]] = [layer[j], layer[k]];
    }
    ordered.push(...layer);
  }
  const n = ordered.length;
  const span = Math.max(0, REMATCH_FLIGHT_TOTAL - 700); // 最后一批的起飞时间（留 ~0.7s 飞行）
  const items = ordered.map((it, idx) => {
    const mesh = it.mesh;
    mesh.material.transparent = true;
    return {
      i: it.i,
      mesh,
      delay: n > 1 ? (idx / (n - 1)) * span : 400, // 每枚的起飞时刻都不同 → 上层先、下层后
      dur: 520 + Math.random() * 180,              // 每枚飞行时间也略有不同（0.52~0.7s）
      fromX: mesh.position.x,
      fromY: mesh.position.y,
      fromZ: mesh.position.z,
      driftX: (Math.random() - 0.5) * 1.1,
      driftZ: (Math.random() - 0.5) * 1.1,
      spinX: (Math.random() - 0.5) * 5,
      spinZ: (Math.random() - 0.5) * 5,
      rise: 15 + Math.random() * 6,
    };
  });
  const total = items.reduce((m, it) => Math.max(m, it.delay + it.dur), 0);
  rematchFx = { code: st.code, start: performance.now(), pre: REMATCH_CAM_IN_MS, items, total };

  // ③ 先动镜头：从获胜特写一路「拉到最远 + 同时转向俯视全景」（边缩边转，750ms），到位后才起飞
  controls.minDistance = MIN_ZOOM;
  controls.maxDistance = MAX_ZOOM;
  const ov = rematchOverviewView();
  tweenCamera(ov.pos, ov.target, REMATCH_CAM_IN_MS);

  dom.hintText.textContent = '新的一局开始…';
}

function updateRematchFx(now) {
  if (!rematchFx) return;
  const fx = rematchFx;
  const t = now - fx.start;
  if (t < fx.pre) return; // 镜头还在「推远 + 转向全景」，棋子先不动
  controls.enabled = false; // 飞行期间也不让用户拖视角（飞完自动转回初始视角）
  const ft = t - fx.pre;    // 飞行段已过时间
  let allDone = true;
  for (const it of fx.items) {
    const ms = ft - it.delay;
    if (ms < 0) { allDone = false; continue; }
    const p = Math.min(1, ms / it.dur);
    if (p < 1) allDone = false;
    const e = p * p * p; // 由慢到快（ease-in cubic：越飞越快，变速）
    it.mesh.position.set(it.fromX + it.driftX * p, it.fromY + e * it.rise, it.fromZ + it.driftZ * p);
    it.mesh.rotation.x = it.spinX * p;
    it.mesh.rotation.z = it.spinZ * p;
    it.mesh.material.opacity = p <= REMATCH_FADE_FROM ? 1 : Math.max(0, 1 - (p - REMATCH_FADE_FROM) / (1 - REMATCH_FADE_FROM));
  }
  if (allDone || ft >= fx.total + 60) finishRematchFx();
}

/** 飞完：清掉旧棋子 → 同步棋盘（空）→ 镜头立刻转回初始视角（REMATCH_BACK_MS） */
function finishRematchFx() {
  const fx = rematchFx;
  if (!fx) return;
  rematchFx = null;
  clearTimeout(rematchResultTimer);
  rematchResultTimer = null;
  dom.result.classList.remove('leaving');
  dom.result.classList.add('hidden');
  dom.btnRematch.disabled = false;
  dom.btnRematch.textContent = '再来一局';
  for (const it of fx.items) {
    if (pieceMeshes.get(it.i) === it.mesh) pieceMeshes.delete(it.i);
    if (it.mesh.parent) scene.remove(it.mesh);
    const pi = pickables.indexOf(it.mesh);
    if (pi >= 0) pickables.splice(pi, 1);
    it.mesh.material.dispose();
  }
  for (let i = falling.length - 1; i >= 0; i--) if (!falling[i].mesh.parent) falling.splice(i, 1);
  if (state) {
    reconcileBoard(state.board);              // 空棋盘
    resetCameraToDefault(true, REMATCH_BACK_MS); // 飞完立刻转动视角回初始视角
    refreshHud();
  } else {
    rematchGate = false;
  }
}

/** 镜头也归位了 → 过场彻底结束；若期间有挂起的新 state（例如人机先手已经算好一步），此时才应用 */
function finishRematchGate() {
  if (!rematchGate) return;
  rematchGate = false;
  if (rematchDeferred) {
    const st = rematchDeferred;
    rematchDeferred = null;
    onState(st);
  }
}

/** 回首页 / 离开房间时取消过场并清理干净 */
function cancelRematchFx() {
  if (rematchFx) {
    for (const it of rematchFx.items) {
      if (pieceMeshes.get(it.i) === it.mesh) pieceMeshes.delete(it.i);
      if (it.mesh.parent) scene.remove(it.mesh);
      const pi = pickables.indexOf(it.mesh);
      if (pi >= 0) pickables.splice(pi, 1);
      it.mesh.material.dispose();
    }
    rematchFx = null;
  }
  clearTimeout(rematchResultTimer);
  rematchResultTimer = null;
  dom.result.classList.remove('leaving');
  rematchGate = false;
  rematchDeferred = null;
}

/* ============================================================
   界面
   ============================================================ */
function setScreen(name) {
  currentScreen = name;
  dom.home.classList.toggle('hidden', name !== 'home');
  dom.wait.classList.toggle('hidden', name !== 'wait');
  dom.connLost.classList.toggle('hidden', name !== 'connlost');
  dom.hud.classList.toggle('hidden', name !== 'game');
  dom.hint.classList.toggle('hidden', name !== 'game');
  dom.toolbar.classList.toggle('hidden', name !== 'game');

  if (name === 'game') controls.autoRotate = false;
  else if (name === 'home' || name === 'wait') controls.autoRotate = true;
  else controls.autoRotate = false;
}

function refreshHud() {
  if (!state) return;
  if (state.solo) {
    dom.hudCodeLabel.textContent = '难度';
    dom.hudCode.textContent = AI_LEVEL_NAMES[state.aiLevel] || '困难';
  } else {
    dom.hudCodeLabel.textContent = '房间';
    dom.hudCode.textContent = state.code || '—';
  }

  dom.meDot.className = 'dot ' + (myIndex === 0 ? 'white' : 'brown');
  dom.meText.textContent = myIndex === 0 ? '你执白' : '你执棕';

  if (state.status === 'playing') {
    const myTurn = state.turn === myIndex;
    dom.hudTurn.classList.toggle('my-turn', myTurn);
    dom.turnDot.className = 'dot ' + (state.turn === 0 ? 'white' : 'brown');
    dom.turnText.textContent = pendingMove ? '落子中…' : myTurn ? '轮到你落子' : (state.solo ? '电脑正在思考…' : '对手正在思考…');
    if (myTurn) {
      dom.hintText.textContent = touchPinned
        ? '再点一下亮着的柱子确认落子 · 点别的柱子可改选'
        : COARSE_POINTER
          ? '点一下柱子选中 · 再点一次确认落子 · 单指旋转 / 双指缩放'
          : '点击一根柱子落子 · 拖动旋转视角 · 滚轮缩放';
    } else {
      dom.hintText.textContent = state.solo
        ? '电脑正在思考… 拖动可自由旋转视角'
        : COARSE_POINTER
          ? '等待对手落子… · 单指拖动可自由旋转视角'
          : '等待对手落子… · 拖动可自由旋转视角';
    }
  } else if (state.status === 'over') {
    dom.hudTurn.classList.remove('my-turn');
    dom.turnDot.className = 'dot ' + (state.winner === 0 ? 'white' : state.winner === 1 ? 'brown' : 'white');
    dom.turnText.textContent =
      state.winner < 0 ? '本局平局' : state.winner === myIndex ? '你赢了 🎉' : (state.solo ? '电脑获胜' : '对手获胜');
    dom.hintText.textContent = '拖动视角欣赏这条获胜连线 · 点击「再来一局」继续';
  }
}

function showToast(msg, kind = 'error', ms = 2800) {
  dom.toast.textContent = msg;
  dom.toast.className = 'toast' + (kind === 'ok' ? ' ok' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.add('hidden'), ms);
}

function showConnLost() {
  setScreen('connlost');
  controls.enabled = false;
  controls.autoRotate = false;
}

function goHome() {
  awaitingRoom = false;
  roundSeq++;
  pendingEndState = null;
  pendingEndSeq = -1;
  scheduledWinKey = '';
  state = null;
  myIndex = -1;
  pendingMove = false;
  cameraTween = null;
  cancelRematchFx();

  clearWinFx();
  clearThreatFx();
  announcedThreats.clear();
  pendingThreatSync = false;
  reconcileBoard(new Array(CELLS).fill(0));
  hideResult();
  setHover(null);
  controls.enabled = true;
  setScreen('home');
  resetCameraToDefault(false);
  controls.autoRotate = true;
  dom.toast.classList.add('hidden');
}

/* ============================================================
   事件绑定 / 启动
   ============================================================ */
function bindUi() {
  const saved = localStorage.getItem('scf-name') || '';
  if (saved) dom.inputName.value = saved;

  // ---- 人机难度滑条（自绘：可丝滑拖动 + 靠近档位磁吸；记住上次选择；默认 3 困难 = 原来的最高强度）----
  const savedLevel = Number(localStorage.getItem('scf-ai-level'));
  aiLevelPref = savedLevel === 1 || savedLevel === 2 || savedLevel === 3 ? savedLevel : 3;

  function setAiLevel(v, save = true) {
    const lv = Math.max(1, Math.min(3, Math.round(Number(v) || 3)));
    aiLevelPref = lv;
    dom.aiLevel.dataset.value = String(lv);
    dom.aiLevel.setAttribute('aria-valuenow', String(lv));
    dom.aiLevel.setAttribute('aria-valuetext', AI_LEVEL_NAMES[lv]);
    dom.aiLevel.style.setProperty('--frac', String((lv - 1) / 2));
    dom.aiLevelName.textContent = AI_LEVEL_NAMES[lv];
    if (save) localStorage.setItem('scf-ai-level', String(lv));
  }
  setAiLevel(aiLevelPref, false);

  // 指针横坐标 → 0..1（滑轨两端各留 12px 给拇指半径）
  const sliderFrac = (clientX) => {
    const r = dom.aiLevel.getBoundingClientRect();
    const usable = Math.max(1, r.width - 24);
    return Math.max(0, Math.min(1, (clientX - r.left - 12) / usable));
  };
  let sliding = false;
  // 拖动中：拇指跟手；拖到离某个档位足够近（±0.24）→ 自动吸过去；名称实时显示最近档位
  const slideTo = (clientX) => {
    const raw = 1 + sliderFrac(clientX) * 2; // 1..3 连续值
    const near = Math.round(raw);
    const frac = Math.abs(raw - near) <= 0.24 ? (near - 1) / 2 : (raw - 1) / 2; // 磁吸
    dom.aiLevel.style.setProperty('--frac', String(frac));
    dom.aiLevel.dataset.value = String(near);
    dom.aiLevel.setAttribute('aria-valuenow', String(near));
    dom.aiLevel.setAttribute('aria-valuetext', AI_LEVEL_NAMES[near]);
    dom.aiLevelName.textContent = AI_LEVEL_NAMES[near];
    return near;
  };
  dom.aiLevel.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    sliding = true;
    dom.aiLevel.classList.add('dragging');
    dom.aiLevel.classList.remove('snapping');
    try { dom.aiLevel.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    slideTo(e.clientX);
    e.preventDefault();
  });
  dom.aiLevel.addEventListener('pointermove', (e) => {
    if (!sliding) return;
    slideTo(e.clientX);
    e.preventDefault();
  });
  const endSlide = (e) => {
    if (!sliding) return;
    sliding = false;
    dom.aiLevel.classList.remove('dragging');
    let lv = Number(dom.aiLevel.dataset.value) || 3;
    if (e.type !== 'pointercancel' && typeof e.clientX === 'number' && e.clientX > 0) lv = slideTo(e.clientX);
    dom.aiLevel.classList.add('snapping');
    setTimeout(() => dom.aiLevel.classList.remove('snapping'), 220);
    setAiLevel(lv); // 松手 → 吸附到最近档位并保存
  };
  dom.aiLevel.addEventListener('pointerup', endSlide);
  dom.aiLevel.addEventListener('pointercancel', endSlide);
  dom.aiLevel.addEventListener('keydown', (e) => {
    let lv = aiLevelPref;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') lv -= 1;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') lv += 1;
    else if (e.key === 'Home') lv = 1;
    else if (e.key === 'End') lv = 3;
    else return;
    e.preventDefault();
    setAiLevel(lv);
  });

  // ---- 三连提示开关（房主开局前决定；人机对战在首页选，双人房可在等待页改）----
  threatHintPref = localStorage.getItem('scf-threat-hint') === '1';
  dom.optThreat.checked = threatHintPref;
  dom.waitThreat.checked = threatHintPref;
  dom.optThreat.addEventListener('change', () => {
    threatHintPref = dom.optThreat.checked;
    dom.waitThreat.checked = threatHintPref;
    localStorage.setItem('scf-threat-hint', threatHintPref ? '1' : '0');
  });
  dom.waitThreat.addEventListener('change', () => {
    threatHintPref = dom.waitThreat.checked;
    dom.optThreat.checked = threatHintPref;
    localStorage.setItem('scf-threat-hint', threatHintPref ? '1' : '0');
    if (wsConnected) wsSend({ type: 'option', key: 'threatHint', value: threatHintPref });
  });

  // ---- 人机对战：谁先手（首页分段按钮；0 我先手 / 1 电脑先手；记住上次选择）----
  soloStarterPref = localStorage.getItem('scf-starter') === '1' ? 1 : 0;
  const syncSoloStarterUi = () => {
    for (const b of dom.soloStarter.querySelectorAll('.seg-btn')) {
      b.setAttribute('aria-pressed', Number(b.dataset.starter) === soloStarterPref ? 'true' : 'false');
    }
  };
  syncSoloStarterUi();
  dom.soloStarter.addEventListener('click', (e) => {
    const b = e.target.closest('.seg-btn');
    if (!b) return;
    soloStarterPref = Number(b.dataset.starter) === 1 ? 1 : 0;
    localStorage.setItem('scf-starter', String(soloStarterPref));
    syncSoloStarterUi();
  });

  // ---- 等待页：房主选谁先手（开局前可改；服务器校验只有房主 + 仅等待阶段）----
  dom.waitStarter.addEventListener('click', (e) => {
    const b = e.target.closest('.seg-btn');
    if (!b || !state || state.status !== 'waiting') return;
    const v = Number(b.dataset.starter) === 1 ? 1 : 0;
    if (v === state.starter) return;
    wsSend({ type: 'option', key: 'starter', value: v });
  });

  dom.inputCode.addEventListener('input', () => {
    dom.inputCode.value = dom.inputCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  });

  dom.inputName.addEventListener('keydown', (e) => { if (e.key === 'Enter') dom.btnCreate.click(); });
  dom.inputCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') dom.btnJoin.click(); });

  dom.btnCreate.addEventListener('click', () => {
    if (!wsConnected) { showToast('正在连接服务器，请稍候…'); return; }
    requestMobileLandscape(false); // 手机：进房就直接横屏全屏（要在用户手势里调用才生效）
    const name = (dom.inputName.value || '').trim() || '玩家';
    localStorage.setItem('scf-name', name);
    myName = name;
    awaitingRoom = true;
    wsSend({ type: 'create', name, threatHint: threatHintPref });
  });

  dom.btnSolo.addEventListener('click', () => {
    if (!wsConnected) { showToast('正在连接服务器，请稍候…'); return; }
    requestMobileLandscape(false);
    const name = (dom.inputName.value || '').trim() || '玩家';
    localStorage.setItem('scf-name', name);
    myName = name;
    awaitingRoom = true;
    wsSend({ type: 'solo', name, difficulty: aiLevelPref, threatHint: threatHintPref, starter: soloStarterPref });
  });

  dom.btnJoin.addEventListener('click', () => {
    if (!wsConnected) { showToast('正在连接服务器，请稍候…'); return; }
    requestMobileLandscape(false); // 手机：进房就直接横屏全屏
    const code = dom.inputCode.value.trim().toUpperCase();
    if (code.length !== 5) { showToast('请输入 5 位房间号'); return; }
    const name = (dom.inputName.value || '').trim() || '玩家';
    localStorage.setItem('scf-name', name);
    myName = name;
    awaitingRoom = true;
    wsSend({ type: 'join', code, name });
  });

  dom.btnCopyCode.addEventListener('click', async () => {
    const code = dom.waitCode.textContent.trim();
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(code);
        showToast('房间号已复制：' + code, 'ok');
        return;
      }
      throw new Error('clipboard unavailable');
    } catch {
      // 通过局域网 http 打开时不是安全上下文，clipboard API 不可用 → 退回到 execCommand
      let ok = false;
      try {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, code.length);
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch { ok = false; }
      if (ok) showToast('房间号已复制：' + code, 'ok');
      else showToast('复制失败，请手动记下房间号：' + code);
    }
  });

  dom.btnCancelWait.addEventListener('click', () => { wsSend({ type: 'leave' }); goHome(); });
  dom.btnResultLeave.addEventListener('click', () => { wsSend({ type: 'leave' }); goHome(); });
  dom.btnResetView.addEventListener('click', () => resetCameraToDefault(true));
  dom.btnLeave.addEventListener('click', () => { wsSend({ type: 'leave' }); goHome(); });

  dom.btnReload.addEventListener('click', () => location.reload());

  dom.btnRematch.addEventListener('click', () => {
    dom.btnRematch.disabled = true;
    dom.btnRematch.textContent = '准备下一局…';
    wsSend({ type: 'rematch' });
  });

  window.addEventListener('resize', onResize);
  // HTTP 轮询模式下页面关闭时尽力通知服务器（不然对手要等 60 秒 GC 才知道我走了）
  window.addEventListener('pagehide', () => {
    if (usingHttp && httpId && navigator.sendBeacon) {
      try {
        navigator.sendBeacon('./api/action', new Blob([JSON.stringify({ id: httpId, type: 'leave' })], { type: 'application/json' }));
      } catch { /* ignore */ }
    }
  });
  // 手机横竖屏：各家浏览器派发的事件不一样 → 都听上，并延时再量几次
  const onOrientation = () => {
    onResize();
    setTimeout(onResize, 120);
    setTimeout(onResize, 350);
    setTimeout(onResize, 800);
  };
  window.addEventListener('orientationchange', onOrientation);
  if (screen.orientation && screen.orientation.addEventListener) {
    screen.orientation.addEventListener('change', onOrientation);
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);

  // 手机端「横屏全屏」按钮：全屏 + 尝试锁定横屏（系统锁了竖屏 / 内置浏览器不让转时用）
  if (COARSE_POINTER && dom.btnLandscape) dom.btnLandscape.classList.remove('hidden');
  dom.btnLandscape.addEventListener('click', () => requestMobileLandscape(true));
}

let landscapeHintShown = false;
let landscapeAttempt = null;   // 最近一次「尝试横屏」的结果（window.__scf.getDebug().rotate）
let landscapeTouchRetry = false; // 进对局后第一次触屏落子时再试一次（用完即止）
const IS_WECHAT = /MicroMessenger/i.test(UA_STR);
const IS_QQ = /QQ\//i.test(UA_STR);
const IS_QUARK = /Quark/i.test(UA_STR);

/** 现在到底是不是横屏。matchMedia 比 innerWidth 可靠（微信里 innerWidth 会滞后；orientation.type 也不可信）。 */
function isLandscapeNow() {
  try { return window.matchMedia('(orientation: landscape)').matches; }
  catch { return window.innerWidth > window.innerHeight; }
}

const ROTATE_TIP_WECHAT = '微信里不能自动横屏：请到微信「我 → 设置 → 通用」开启「横屏模式」再把手机横过来；或点右上角 ··· → 在浏览器中打开';
const ROTATE_TIP_QUARK = '夸克浏览器：请到 设置 里打开「全屏显示」后再点「⇄ 横屏全屏」；也可打开手机「自动旋转」后把手机横过来';
const ROTATE_TIP_OTHER = '这个浏览器不允许自动横屏：请打开手机「自动旋转」后把手机横过来（或用 Chrome 等系统浏览器）';

/**
 * 手机：请求全屏 + 锁定横屏。必须在用户点击手势里调用；不支持的浏览器静默失败。
 *  - 微信 / QQ / UC 等国产内核只认 index.html 里的私有 meta（x5-orientation / screen-orientation），标准 API 常不可用；
 *  - requestFullscreen 的 promise 在微信 XWEB 里有时不兑现 → 同时监听 fullscreenchange 补一次 lock；
 *  - 全屏失败时回落 document.body、再试 webkit / moz 前缀；
 *  - 「到底有没有横过来」用 matchMedia('(orientation: landscape)') 验证 —— 全屏成功不代表横过来了。
 */
async function requestMobileLandscape(feedback = false) {
  if (!IS_MOBILE && !feedback) return false;
  if (isLandscapeNow()) {
    if (feedback) showToast('已经是横屏了', 'ok', 1800);
    return true;
  }
  let so = null;
  try { so = (window.screen && screen.orientation) || null; } catch { /* ignore */ }
  const diag = {
    at: Date.now(),
    feedback,
    fsSupported: false,
    lockSupported: !!(so && typeof so.lock === 'function') || typeof screen.lockOrientation === 'function' || typeof screen.mozLockOrientation === 'function',
    fullscreen: !!(document.fullscreenElement || document.webkitFullscreenElement),
    lockCalls: 0,
    lockErrors: [],
    fsError: '',
    rotated: false,
    ms: 0,
  };
  landscapeAttempt = diag;

  const lockOnce = () => {
    diag.lockCalls++;
    try {
      if (so && typeof so.lock === 'function') {
        const p = so.lock('landscape');
        if (p && typeof p.then === 'function') {
          p.then(() => { diag.lockResolved = true; }, (e) => {
            if (diag.lockErrors.length < 4) diag.lockErrors.push((e && e.name) || 'reject');
          });
        }
        return true;
      }
      if (typeof screen.lockOrientation === 'function') { screen.lockOrientation('landscape'); return true; }
      if (typeof screen.mozLockOrientation === 'function') { screen.mozLockOrientation('landscape'); return true; }
    } catch (e) {
      if (diag.lockErrors.length < 4) diag.lockErrors.push((e && e.name) || 'throw');
    }
    return false;
  };

  // 微信 XWEB：requestFullscreen().then 可能一直不兑现，但 fullscreenchange 事件一定会来 → 收到就补锁一次
  const onFsChange = () => {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      diag.fullscreen = true;
      lockOnce();
    }
  };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  setTimeout(() => {
    document.removeEventListener('fullscreenchange', onFsChange);
    document.removeEventListener('webkitfullscreenchange', onFsChange);
  }, 8000);

  try {
    if (!diag.fullscreen) {
      let p = null;
      for (const el of [document.documentElement, document.body]) {
        if (!el) continue;
        const req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
        if (typeof req !== 'function') continue;
        diag.fsSupported = true;
        try { p = req.call(el); } catch (e) { diag.fsError = (e && e.name) || 'throw'; continue; }
        if (p) break;
      }
      // 有的浏览器要求 fullscreen 还没 resolve 时就调 lock —— 立即锁一次；fullscreen 成功 / 事件来了再锁
      lockOnce();
      if (p && typeof p.then === 'function') {
        p.then(() => { diag.fullscreen = true; lockOnce(); },
          (e) => { if (!diag.fsError) diag.fsError = (e && e.name) || 'reject'; });
      }
    } else {
      lockOnce();
    }
  } catch (e) {
    if (!diag.fsError) diag.fsError = (e && e.name) || 'throw';
  }

  // 最多等 1.2 秒看方向有没有真的变（matchMedia 最可靠）
  const t0 = Date.now();
  while (Date.now() - t0 < 1200 && !isLandscapeNow()) await new Promise((r) => setTimeout(r, 100));
  diag.rotated = isLandscapeNow();
  diag.ms = Date.now() - t0;

  if (feedback) {
    if (diag.rotated) showToast('已横屏全屏 ✓', 'ok', 2000);
    else if (IS_WECHAT) showToast(ROTATE_TIP_WECHAT, 'ok', 5200);
    else if (IS_QUARK) showToast(ROTATE_TIP_QUARK, 'ok', 5200);
    else if (diag.fullscreen) showToast('已全屏，但此浏览器锁不了横屏：请打开手机「自动旋转」后把手机横过来', 'ok', 4200);
    else showToast(ROTATE_TIP_OTHER, 'ok', 4200);
  }
  return diag.rotated;
}

/** 进对局后的第一次触屏落子 = 新的用户手势 → 再试一次自动横屏（只试一次） */
function retryLandscapeOnTouch() {
  if (!IS_MOBILE || landscapeTouchRetry) return;
  if (currentScreen !== 'game' || isLandscapeNow()) return;
  landscapeTouchRetry = true;
  requestMobileLandscape(false);
}

/** 取当前可视视口（部分手机旋转时 innerWidth 更新滞后；visualViewport 更及时） */
function viewportSize() {
  const vv = window.visualViewport;
  const w = Math.round((vv && vv.width) || window.innerWidth || 1);
  const h = Math.round((vv && vv.height) || window.innerHeight || 1);
  return { w: Math.max(1, w), h: Math.max(1, h) };
}

function onResize() {
  const { w, h } = viewportSize();
  lastVW = w;
  lastVH = h;
  camera.aspect = w / h;
  camera.fov = fovForAspect(w / h);
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
}

/** 竖屏手机（宽高比 < 1）用更大的垂直视角，保证棋盘在水平方向也装得下并留边距；桌面保持 45° */
function fovForAspect(aspect) {
  if (aspect >= 1) return 45;
  return Math.min(78, (45 / Math.sqrt(aspect)) * 1.12);
}

/** 相机安全约束：
 *  - 平移目标被限制在棋盘附近（避免把镜头拖到桌子底下）；
 *  - 不再限制最小俯仰角 —— 可以自由地从俯视转到平视。
 *    房间已加大加高，默认视角旋转时镜头始终在室内；
 *    继续往上转/拉远越过天花板时，天花板背面被剔除，会自然变成「剖面房间」。
 *  - maxPolarAngle < 90° 保证镜头不会沉到桌面以下看桌子底。
 */
function applyCameraLimits() {
  const t = controls.target;
  t.x = THREE.MathUtils.clamp(t.x, -4.5, 4.5);
  t.y = THREE.MathUtils.clamp(t.y, 0.4, 4.2);
  t.z = THREE.MathUtils.clamp(t.z, -4.5, 4.5);
  camera.lookAt(t);

  // 动态限制最远距离：镜头水平投影不得超过墙面（留 0.45 余量）。
  // → 镜头永远在房间内：墙不会被隐藏、也不会出现黑角。
  const dx = camera.position.x - t.x;
  const dy = camera.position.y - t.y;
  const dz = camera.position.z - t.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (dist > 1e-4) {
    const horiz = Math.sqrt(dx * dx + dz * dz);
    let maxD = MAX_ZOOM;
    if (horiz > 1e-4) maxD = Math.min(maxD, ((ROOM_HALF - 0.45) * dist) / horiz);
    controls.maxDistance = Math.max(MIN_ZOOM + 0.01, maxD);
  }
}

/** 镜头穿过某面墙时：连墙带装饰一起隐藏，避免看到装饰贴图的背面（剖面房间效果）。
 *  阈值取 +0.35（提前一点隐藏）——拉远时镜头贴近墙面也不会有近平面切出的截面。
 *  天花板保持显示（单面材质：镜头在它下方时可见，升到其上方时自动被背面剔除）。
 */
function updateWallVisibility() {
  for (const w of wallGroups) {
    const side = (camera.position.x - w.group.position.x) * w.nx + (camera.position.z - w.group.position.z) * w.nz;
    w.group.visible = side >= 0.35;
  }
  if (ceilingMesh) ceilingMesh.visible = true; // 天花板保持显示（单面材质，从上方看会自然被剔除）
}

function animate() {
  requestAnimationFrame(animate);
  // 兜底：个别内置浏览器旋转屏幕后不派发 resize → 每帧比一下视口尺寸，变了就重算
  const vpNow = viewportSize();
  if (vpNow.w !== lastVW || vpNow.h !== lastVH) onResize();
  const now = performance.now();
  const dt = Math.min(0.2, clock.getDelta()); // 切后台回来时避免一次跳太远

  updateFalling(dt);

  // 三连提示要等棋子彻底落稳（弹跳结束、falling 清空）才开始闪
  if (pendingThreatSync && falling.length === 0) finishThreatSync();

  // 结算演示：等最后一枚棋子落稳后再开始（发光 + 自动取景）
  if (pendingEndState && pendingEndSeq === roundSeq && falling.length === 0) {
    const st = pendingEndState;
    pendingEndState = null;
    pendingEndSeq = -1;
    if (st.winner >= 0 && st.winLine) presentWin(st);
    else presentDraw();
  }

  updateRematchFx(now); // 再来一局过场：棋子逐层错峰飞上天 → 飞完视角归位

  if (!cameraTween) {
    applyCameraLimits();
    controls.update();
  }
  updateCameraTween(now);
  updateGlow(now);
  updateThreatFx(now);
  updateWallVisibility();

  renderer.render(scene, camera);
}

function boot() {
  // 调试：URL 加 ?nopcss 可关闭 PCSS 软阴影补丁做对比
  if (!URL_QS.has('nopcss')) installSoftShadowChunk();
  initThree();
  buildBoard();
  buildRoom();
  createGhost();
  bindPointer();
  bindUi();
  setScreen('home');
  resetCameraToDefault(false);
  controls.autoRotate = true;
  connect();
  requestAnimationFrame(animate);

  // 预热 WebAudio：获胜提示音 playWinChime 要用 AudioContext —— 第一次创建要 ~9ms，
  // 别等到「弹出你赢了 + 转镜头」那一帧才去建（会掉一帧）。这里趁空闲先建好（suspended，用户手势后自动 resume）。
  setTimeout(() => { try { getAudio(); } catch { /* ignore */ } }, 900);

  // 微信 / QQ 内置浏览器：即便能跑也提示一句（显示异常时可在系统浏览器打开）
  if (IS_WECHAT || IS_QQ) {
    setTimeout(() => {
      if (currentScreen === 'home') {
        showToast('微信 / QQ 里若显示异常或横不了屏：点右上角 ··· → 在浏览器中打开（微信还可在「我 → 设置 → 通用 → 横屏模式」开启）', 'ok', 4500);
      }
    }, 1600);
  }
}

// ---------- 调试 / 自动化测试钩子（只读） ----------
window.__scf = {
  getState: () => state,
  getMyIndex: () => myIndex,
  getScreen: () => currentScreen,
  getCamera: () => ({ pos: camera.position.toArray(), target: controls.target.toArray() }),
  getDefaultCamera: () => ({ pos: DEFAULT_CAM_POS.toArray(), target: DEFAULT_CAM_TARGET.toArray() }),
  getDebug: () => ({
    pendingMove,
    cameraTween: !!cameraTween,
    controlsEnabled: controls.enabled,
    hover: hoverCol ? hoverCol.key : null,
    touchPinned,
    falling: falling.length,
    pieceCount: pieceMeshes.size,
    rematchFx: rematchFx ? {
      code: rematchFx.code,
      ms: Math.round(performance.now() - rematchFx.start),
      pre: Math.round(rematchFx.pre),
      phase: (performance.now() - rematchFx.start < rematchFx.pre) ? 'view' : 'flight',
      total: Math.round(rematchFx.total),
      count: rematchFx.items.length,
      layers: rematchFx.items.map((it) => Math.floor(it.i / (SIZE * SIZE))),
      cells: rematchFx.items.map((it) => [it.i % SIZE, Math.floor(it.i / (SIZE * SIZE)), Math.floor(it.i / SIZE) % SIZE]),
      delays: rematchFx.items.map((it) => Math.round(it.delay)),
      durs: rematchFx.items.map((it) => Math.round(it.dur)),
      rises: rematchFx.items.map((it) => +it.rise.toFixed(1)),
      ys: rematchFx.items.map((it) => +it.mesh.position.y.toFixed(2)),
      opacities: rematchFx.items.map((it) => +it.mesh.material.opacity.toFixed(2)),
    } : null,
    rematchGate: rematchGate,
    rematchDeferred: rematchDeferred ? { moveCount: rematchDeferred.moveCount, turn: rematchDeferred.turn } : null,
    resultLeaving: dom.result.classList.contains('leaving'),
    resultHidden: dom.result.classList.contains('hidden'),
    cameraDist: +camera.position.distanceTo(controls.target).toFixed(2),
    cameraLimits: { minDistance: +controls.minDistance.toFixed(2), maxDistance: +controls.maxDistance.toFixed(2) },
    wallsVisible: wallGroups.map((w) => w.group.visible),
    ceilingVisible: ceilingMesh ? ceilingMesh.visible : null,
    fov: camera.fov,
    aspect: camera.aspect,
    transport: usingHttp ? 'http' : 'ws',
    landscape: isLandscapeNow(),
    wechat: IS_WECHAT,
    quark: IS_QUARK,
    rotate: landscapeAttempt,
    winGlow: winGlow ? {
      winner: winGlow.winner,
      brownWin: winGlow.brownWin,
      glowHex: winGlow.glowHex,
      lineHex: winGlow.line ? winGlow.line.material.color.getHex() : null,
      lineCount: winGlow.lineCount || (winGlow.lines ? winGlow.lines.length : 1),
      lineHexes: (winGlow.lines || []).map((l) => l.material.color.getHex()),
      count: winGlow.meshes.length,
      emissiveHex: winGlow.meshes.map((m) => m.material.emissive.getHex()),
      intensity: winGlow.meshes.map((m) => +m.material.emissiveIntensity.toFixed(3)),
    } : null,
    winPerf,
    winViewInfo,
    aiLevel: state && state.solo ? state.aiLevel : 0,
    threatHint: state ? !!state.threatHint : false,
    threats: state && state.board ? findThreatLines(state.board).map((t) => ({
      player: t.player, key: t.key, empty: t.empty, cells: t.cells,
    })) : [],
    threatPending: pendingThreatSync,
    announcedThreats: Array.from(announcedThreats),
    threatFx: threatFx.map((f) => ({
      key: f.key,
      player: f.player,
      ms: Math.round(performance.now() - f.start),
      markOpacity: +f.markMat.opacity.toFixed(3),
      stoneIntensity: f.stones.length ? +f.stones[0].material.emissiveIntensity.toFixed(3) : 0,
      stoneEmissive: f.stones.length ? f.stones[0].material.emissive.getHex() : 0,
      markEmissive: f.markMat.color.getHex(),
    })),
  }),
  getFalling: () => falling.map((f) => ({
    y: +f.mesh.position.y.toFixed(3),
    restY: f.restY,
    vy: +f.vy.toFixed(3),
    bounced: f.bounced,
  })),
  columnScreenPoint(x, z) {
    const p = new THREE.Vector3(wx(x), 2.2, wz(z)).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((p.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - p.y) / 2) * rect.height,
    };
  },
  /** 某个格子棋心的屏幕坐标（测试多线取景：所有连线棋子都要在画面里） */
  cellScreen(x, y, z) {
    const p = new THREE.Vector3(wx(x), restY(y), wz(z)).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((p.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - p.y) / 2) * rect.height,
    };
  },
  /** 柱顶（柱帽球心）的屏幕坐标 */
  topScreenPoint(x, z) {
    const col = columnByKey.get(x + ',' + z);
    return col ? topScreenPoint(col) : null;
  },
  /** 调试：在屏幕坐标 (x, y) 上拾取，返回命中的柱子 key 或 null */
  pickScreen(x, y, pointerType) {
    const c = pickColumn({ clientX: x, clientY: y, pointerType: pointerType || 'mouse' });
    return c ? c.key : null;
  },
  topVisible(x, z) {
    const col = columnByKey.get(x + ',' + z);
    return col ? isTopVisible(col) : false;
  },
  /** 调试：算某条获胜线的取景（含 36 个候选的评分） */
  debugWinView(line) {
    const v = computeWinView(line);
    return {
      pos: v.pos.toArray().map((n) => +n.toFixed(2)),
      center: v.center.toArray().map((n) => +n.toFixed(2)),
      dist: +v.dist.toFixed(2),
      deg: v.deg,
      elev: v.elev,
      candidates: lastWinViewCandidates,
    };
  },
  /** 找屏幕上一个真正能点中 (x,z) 柱子的点（沿柱身中心线从高到低采样） */
  findColumnPoint(x, z) {
    const rect = renderer.domElement.getBoundingClientRect();
    for (let yy = POLE_HEIGHT - 0.05; yy > 0.5; yy -= 0.2) {
      const v = new THREE.Vector3(wx(x), yy, wz(z)).project(camera);
      const cx = rect.left + ((v.x + 1) / 2) * rect.width;
      const cy = rect.top + ((1 - v.y) / 2) * rect.height;
      const hit = pickColumn({ clientX: cx, clientY: cy });
      if (hit && hit.x === x && hit.z === z) return { x: cx, y: cy };
    }
    return null;
  },
  /** 调试用：把相机放到绕 target 的指定球坐标（az/polar 弧度） */
  debugSetOrbit(az, polar, dist) {
    const sp = new THREE.Spherical(dist, polar, az);
    camera.position.setFromSpherical(sp).add(controls.target);
    camera.lookAt(controls.target);
    controls.update();
    return camera.position.toArray();
  },
  /** 调试/自动化：手动触发一次「全屏 + 锁横屏」尝试（等同点「⇄ 横屏全屏」），返回是否真的横过来了 */
  rotateAttempt(feedback) { return requestMobileLandscape(!!feedback); },
};

try {
  boot();
} catch (err) {
  // 老内核 / 没有 WebGL 的内置浏览器：给出可读提示，而不是黑屏
  console.error(err);
  try {
    const detail =
      String(err && (err.stack || err.message) ? err.stack || err.message : err).split('\n').slice(0, 3).join('\n') +
      '\n（若怀疑是阴影补丁，可在网址后加 ?nopcss 再试）\nUA: ' + navigator.userAgent;
    if (typeof window.__scfShowBootError === 'function') {
      window.__scfShowBootError('页面初始化失败，可能是当前浏览器不支持 WebGL。', detail);
    } else {
      const box = document.createElement('div');
      box.style.cssText =
        'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px;background:#060a14;color:#e8eefc;font:15px/1.7 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center';
      const h = document.createElement('div');
      h.textContent = '页面初始化失败，可能是当前浏览器不支持 WebGL。';
      const p = document.createElement('div');
      p.style.cssText = 'opacity:.7;font-size:13px;max-width:440px;white-space:pre-wrap';
      p.textContent = '请点右上角「···」→「在浏览器中打开」，或换用系统浏览器 / Chrome 访问。\n' + detail;
      box.appendChild(h);
      box.appendChild(p);
      document.body.appendChild(box);
    }
  } catch {}
}
