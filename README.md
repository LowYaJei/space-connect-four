# 空间四子棋 · Space Connect Four

一款联机的 3D 四子棋：棋盘是 **4 × 4 根柱子、每柱最多 4 层**；两位玩家分别执 **白色（浅木）** 与 **棕色（深胡桃木）** 的圆润木质球珠棋子（实心圆球，无穿孔；哑光木纹漫反射），轮流落子，棋子受重力下坠。任意一条空间直线上同色四子相连即胜 —— 包含横向、竖向、面对角线和立方体的体对角线，全盘共 **76 条**获胜直线。

对局发生在一间 54×54、层高约 19 的暖光房间里：木地板、圆地毯、书架、挂画、挂钟、窗户与窗帘、盆栽。房间没有吊灯（避免转动视角时挡镜头）—— 柱子与棋子的斜影由一盏**固定在右侧窗户一侧的平行光**投下（从右侧斜上方斜射下来，方向斜穿棋盘；影子方向固定，不会随转动视角而移动）。

> 🌐 **固定公网地址（已部署到腾讯云，24 小时在线）**：<http://81.71.99.214>
> （或 <http://81.71.99.214:8000>）。电脑关机 / 休眠也能玩，不用再找临时隧道地址。
> 腾讯云轻量应用服务器 · Ubuntu 24.04 · 2核2G · Nginx 80→8000 · systemd 自启；详见 [DEPLOY.md](DEPLOY.md)「当前部署」。

![主菜单](docs/screenshots/home.png)

## 玩法

- **棋盘**：16 根柱子（4×4 排列），每根柱子从下往上最多叠 4 枚棋子，共 64 个落点。柱高加高，每颗棋子是饱满的**实心木质圆球**（无穿孔，不会透出中间柱芯）。
- **重力**：棋子只能落在该柱最下面的空位上；落子时棋子从柱顶套入，加速下落，落地会轻轻弹一下。
- **获胜**：横线、竖线、面对角线、体对角线 —— 四子连成一线即胜。
- **落子**：点击柱子（不用选层，重力决定层）。鼠标悬停时会高亮柱子，并在落点显示半透明预览棋子。**手机（触屏）是两段式：先点一下柱子 → 柱子亮起并显示落点预览；再点同一根亮着的柱子 → 确定落子**。点别的柱子可改选，点空白取消。
- **柱子拾取（防选错）**：不再用「半径 0.95、高 7.6 的隐形大圆柱」做热区（低视角时它会盖住后排柱顶 → 永远选到前面一根）。现在先对**真实可见几何体**做 raycast（柱身 r=0.16 / 柱帽 / 柱脚 / 棋子），没打中时再用**柱顶屏幕距离兜底**：鼠标 28px / 触屏 46px，且要求该柱顶从镜头看没被挡住。低视角下点哪根柱顶就选中哪根（`test/picking.test.js`）。
- **手机**：**进对局自动横屏**（`requestMobileLandscape()`，必须在点击手势里调用）：
  ① `index.html` 里放了 X5 / UC 私有 meta（`x5-orientation` / `screen-orientation` / `x5-fullscreen` / `full-screen`）—— 微信 / QQ / 夸克等国产内核只认这些；
  ② 标准路径：`requestFullscreen`（documentElement → body，标准名 + webkit/moz 前缀）→ `screen.orientation.lock('landscape')`；在点击手势里立即锁一次，fullscreen 成功 / `fullscreenchange` 事件到来时再补锁（微信 XWEB 里 promise 有时不兑现）；最多等 1.2s，用 `matchMedia('(orientation: landscape)')` 验证**真的**横过来了才报成功（`innerWidth` / `orientation.type` 在微信里不可靠）；
  ③ 进对局后第一次触屏落子（新的用户手势）会再试一次自动横屏（只试一次）；
  ④ 失败时给出可操作提示：普通浏览器「打开手机自动旋转后横过来 / 点右下角『⇄ 横屏全屏』」；微信里提示「我 → 设置 → 通用 → 开启『横屏模式』再把手机横过来；或点右上角 ··· → 在浏览器中打开」。
  不支持的浏览器（iPhone Safari、部分微信）静默失败不报错。竖屏 / 横屏都会自动适配：竖屏 fov 自动加大（45° → 最多约 78°）让棋盘完整入画；横屏回到 45° 并启用紧凑的主菜单布局。旋转检测做了多重保险：`resize` + `orientationchange` + `screen.orientation.change` + `visualViewport.resize`，并在每帧对比视口尺寸兜底。单指拖动旋转，双指缩放 / 平移。
  **微信里为什么横不了**：安卓微信 App 默认锁竖屏 —— 需要到 微信「我 → 设置 → 通用 → 横屏模式」打开开关；iOS 微信不允许网页旋转，只能点右上角「··· → 在浏览器中打开」。
- **落子音效**：棋子第一次碰到桌面时 `playMarbleBounce()` 播放真实录音 **`public/audio/marble-bounce.mp3`**（用户提供的「弹珠桌面弹跳_嗒嗒嗒片段」，13.5 KB；用 `Audio` 元素，`currentTime=0` 重播）。胜利音仍用 WebAudio 合成（`playWinChime()`）。
- **画质**：统一高画质（dpr ≤ 2、2048 阴影、PCSS）—— 曾尝试给手机 / 安卓微信 QQ 降画质（dpr 1、关阴影、`?lowfx`）但手机观感太差，已全部撤回。`?nopcss` 仍可关 PCSS 做对比。**客户端错误上报**保留：`window.error` / `unhandledrejection` / `webglcontextlost` 会 `POST /api/client-error` → 服务器日志 `[client-error] …`（`GET /api/client-errors` 最近 40 条）；丢上下文时只上报，不再自动刷新 / 降画质。
- **视角**：左键拖动旋转 · 滚轮缩放 · 右键拖动平移 · 右下角「重置视角」。俯仰可以**自由转动**（平视 ↔ 俯视，没有天花板角度限制）；最低只能到水平面（看不到桌子底下）。**缩放最远距离按当前方位角动态限制，保证镜头始终留在房间内**（水平位置不越过墙面，留 0.45 余量）—— 墙不会被隐藏、也不会出现黑角。默认方位下最远约 **29.3**（缩放范围 13.5–29.3；房间横向放大到 54×54 后能退得更远 —— 棋盘大约可以缩到默认的 64%）；把镜头抬高成俯视时可以拉得更远（最多 32）。天花板单面：镜头升到其上方时背面被剔除（俯视能看到房间）。
- **胜利演出**：最后一枚棋子落稳后，4 枚获胜棋子发光并连成线条 —— **白方获胜：暖金色发光 + 金线**（原样）；**棕方获胜：木棕色发光 + 棕金线**（保持棕色闪烁，不再被染成和白色一样的金白）；相机会自动用 1.5 秒缓动飞到最能看清这条线的位置（会在 36 个方向里挑：镜头必须在房间内、不被其它柱子/棋子遮挡、不顺着连线看）；底部弹出结算面板，可点击「再来一局」（先手自动交换）。**手机端**（竖屏 / 横屏矮视口）结算是底部一条约 **53px 高**的紧凑条（小号标题 + 「再来一局 / 离开房间」一行，隐藏 GAME OVER 小标），不再用 167px 的大卡片挡住棋盘终局；桌面端保持原样。
- **联机**：创建房间 → 把 5 位房间号告诉朋友 → 对方「加入房间」后自动开局。白方先手。
- **人机对战**：首页点「🤖 人机对战（挑战电脑）」→ 不用房间号，直接和 AI 下。玩家执白先手，电脑执棕；电脑「思考」**1.45~2.8s** 后才落子（延迟 + α-β 搜索 ≤650ms，总时长约 1.5~3.5s，不会秒下）。「再来一局」交换先手（电脑可能先走）。
  **难度滑条**（在「人机对战」按钮下面）：**自绘滑条，可按住顺滑拖动**（手机触摸 / 鼠标都行）—— 拖到离某个档位足够近（±0.24）时**拇指自动磁吸过去**，松手吸附到最近档位；也支持方向键 / Home / End。记住上次选择；HUD 左上显示「难度 · 简单/普通/困难」。**困难 = 最高档 = 之前那个强度**（α-β 最多 6 层 / 650ms，总走最优）；**普通**（最多 3 层 / 220ms，18% 概率手滑，从次优候选 #2~#5 里挑）；**简单**（最多 2 层 / 110ms，**70%** 概率手滑，从 #2~#9 里挑 —— 明显更容易被打败）。三档都会一步赢就赢；**只要对手有「3 子 + 1 个可落空位」的快赢线（三连提示会亮的局面）→ 不管哪个难度都一定去堵一个空位（多个威胁就随机选一个空位），手滑不适用于该局面**。AI 不是随机乱下（总是从搜索出的候选里选）。**梯度实测**（对手 =「一步贪心」白先，各 100 局，白方胜率）：**简单 81% / 普通 29% / 困难 0%**（调参前 42% / 8% / 0%）→ 简单明显更好打、普通也能五五开、困难依旧难。
- **三连提示**（可选，默认关）：**开局前由房主决定** —— 首页「三连提示」开关（影响「创建房间」与「人机对战」），创建房间后在**等待界面**还能改（只有房主能改；开局后锁定）。开启后：某人「3 子连成一线 + 1 个空位现在就能落（再落 1 子就赢）」时，**等第三颗棋子彻底落稳（弹跳结束）后**，那 3 枚棋子按己方颜色脉冲发光 + 空位处一个半透明光球，一起**闪烁约 2.6 秒**（不画线）。**同一条线（同一组 3 颗棋子）一局只提示一次** —— 对手没堵也不会再提示；被对手在空位挡住则立即停。给双方提示「这里有快赢的线路」。
- **谁先手**：**创建房间后，房主在等待页的「谁先手」里选「房主先手 / 客人先手」**（默认房主先手；只有房主能改，开局后锁定，客人加入时按此先手开落）。**人机对战**在首页「谁先手」选「我先手 / 电脑先手」（默认我先手，记住上次选择）；电脑先手时电脑会先落一子。「再来一局」仍然交换先手。
- **规则说明**：首页那 4 条规则默认收成一句「规则说明」，**点一下才展开**（`<details>`，再点收起）；手机横屏矮视口仍隐藏（省高度）。
- **再来一局过场**（整体 ≈2.3 秒）：点「再来一局」→ 结算框（你赢了 / 你输了）**向下滑出** → **镜头先一路拉到最远、同时转向俯视全景**（边缩边转，640ms，整张棋盘和上空都看得清）→ 到位后旧棋子**从最高层到最低层依次起飞**（层内随机洗牌、每枚错开时间，速度**由慢到快**（ease-in 三次方）、越飞越快并渐隐，飞行段约 1.08 秒）→ 飞完**立刻把视角缓动回初始视角**（600ms）→ 空棋盘开新局。**所有视角转动都慢两倍、且由快变慢（ease-out）**：赢了的结算取景 1500→3000ms、过场拉全景 320→640ms、飞完归位 300→600ms。过场期间不能落子；**过场期间到达的新 state 会先挂起，等棋子飞完 + 镜头归位之后才应用** —— 所以人机对战下一局电脑先手时，电脑会等过场完全结束才落子（不会抢在动画里落）。若中途离开则取消清理。

## 运行

需要 **Node.js 18+**。

```bash
cd space-connect-four
npm install        # 只需 ws 一个依赖（本工作区已经装好了）
node server.js     # 或 npm start
```

打开 <http://localhost:8000>。

> 本工作区的 `node` 没有加入 PATH，如果直接 `node server.js` 提示找不到命令，可以用内置的 Node：
> ```powershell
> & "C:\Users\刘仁平用\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" server.js
> ```
> 服务器现在已在后台运行，直接打开 <http://localhost:8000> 就能玩。

**两个人在同一台电脑上试玩**：开两个浏览器标签页，一个「创建房间」，另一个输入房间号「加入房间」。

**局域网联机**：服务器启动时会打印类似 `http://192.168.1.23:8000` 的地址；同一 Wi-Fi 下的朋友用这个地址打开即可（Windows 首次运行要在防火墙提示里放行 Node）。

**手机怎么玩**：手机连同一个 Wi-Fi → 手机浏览器打开 `http://<电脑的局域网 IP>:8000`（服务器启动时会打印，例如 `http://10.21.210.81:8000`）→ 一位玩家在电脑上「创建房间」，手机输入房间号「加入房间」（反过来也可以）。手机上点柱子是两段式：**先点选（柱子亮起 + 预览棋子）→ 再点同一根确认落子**。

**必须连同一个 Wi-Fi 吗？** 不一定 —— 现在可以给本机 8000 端口套一个 **tunnelmole 临时公网隧道**，手机用流量 / 别的 Wi-Fi 也能打开这个 https 地址（见下）。最省事仍然是同一 Wi-Fi 直接用 `http://10.21.210.81:8000`。

**备用：临时公网地址（tunnelmole 隧道）** —— 现在已有上面的固定云地址，**隧道方案已停用**（保留说明备用）：
```bash
pnpm dlx tunnelmole 8000      # 会输出 https://xxxx.tunnelmole.net，发到微信/QQ 里点开即可
```
（临时隧道：进程结束/本机关机即失效；**重开隧道会换一个新地址**，以终端打印为准。）

tunnelmole 只代理 HTTP、**不支持 WebSocket**。因此客户端加了**自动降级**：WS 连不上（握手失败/5 秒超时）时自动改用 **HTTP 长轮询** —— `POST /api/action` + `GET /api/poll`（长轮询最多挂 20 秒）；服务端把每个 HTTP 客户端包成一个「假 ws」连接对象（`HttpConn`），create / join / move / rematch / leave 的房间逻辑和 WS 完全复用。所以走这种隧道也能正常建房、落子、判胜、离开（`test/http.test.js` 18 项 + `test/tunnel-check.js` 实测）。

⚠️ 这仍是**临时**方案：`node server.js` 和隧道客户端都得一直开着，**电脑关机/休眠/进程退出地址就失效**。它解决的是「不在同一个 Wi-Fi 也能玩 / 微信里点链接能玩」；要真正「电脑关了也能玩」，得把 `server.js` 放到常驻云服务器上。

**手机横过来没反应 / 微信里横不了？** ① 手机开了「竖屏锁定 / 自动旋转关着」→ 打开系统「自动旋转」；② **安卓微信默认锁竖屏**：到 微信「我 → 设置 → 通用 → 横屏模式」打开开关，再把手机横过来；或点右上角「··· → 在浏览器中打开」；③ 夸克等浏览器可能默认关着「全屏显示」（设置里找）或「适应屏幕」→ 打开后再点游戏右下角 **「⇄ 横屏全屏」**；④ 页面是旧缓存 → 刷新。进房时页面会自动尝试全屏 + 锁横屏，失败会 toast 告诉你该怎么做（浏览器不支持时静默，不报错）。

**QQ / 微信里直接点网址能玩吗？** 部分情况可以，但 **微信 / QQ 内置 WebView 的兼容性不可靠**（安卓 X5 内核常缺 WebGL2、甚至 WebGL 被关；也可能是缓存/内核脚本问题）—— 有用户反馈打开是黑屏。已做的处理：① 客户端用 esbuild 打成普通 `<script>` 的 IIFE 包 `public/bundle.js`（**es2015 target**、不依赖 importmap / ES Module），`style.css`、`bundle.js` 都带 `?v=` 版本号破缓存；② 页面内置**启动诊断**（index.html 内联脚本）：脚本报错 / unhandledrejection / 加载 9 秒后仍未启动 / WebGL 初始化失败时，会显示可读的错误 + UA + 「点右上角 ⋯ → 在浏览器中打开」的提示，不再是纯黑屏；③ 进入游戏后如果检测到微信/QQ UA 也会弹一句提示。**若仍黑屏，请把屏幕上显示的错误文字/二维码发我；实在不行就点右上角「···」→「在浏览器中打开」用系统浏览器玩**（不支持 WebGL 的内置浏览器只能这样）。

**电脑关了还能玩吗？** **可以了 ✅** —— 已部署到腾讯云轻量应用服务器，固定地址 **<http://81.71.99.214>**，服务器 24 小时在线（本机的 `node server.js` + tunnelmole 不再是必需）。房间状态在服务器内存里，重启服务/实例后房间会清空（所以只跑单实例）；部署细节见 [DEPLOY.md](DEPLOY.md)「当前部署」。

**想要固定网址（云部署）**：本次走的是 **腾讯云轻量应用服务器**（2核2G / Ubuntu 24.04 / 广州），完整步骤 & 踩坑记录见 **[DEPLOY.md](DEPLOY.md)**（含 Render 要绑卡、Zeabur 停运、ClawCloud 连不上、轻量首单试用已领过 → 最终领到 1 个月免费试用实例的过程）。其它方案：Render.com（要绑卡）、Railway / Fly.io / 腾讯云开发 CloudBase 等。

**为什么不做成微信 / 抖音小游戏？** 「平台小游戏」不是把网页改一改就能上：需要 ① 你自己的微信小游戏 / 抖音小游戏开发者账号和 AppID；② 用平台小游戏运行时改造客户端（没有 DOM/BOM，要用平台提供的 canvas/WebGL、触摸、WebSocket 等 API，three.js 需要适配层）；③ 提交审核（微信小游戏还涉及软著等资质）。这些必须在你自己的账号下完成，本地写代码没法替你注册和过审；另外小游戏若要联机对战，同样需要服务器。**折中方案**：把现在的 H5 部署到公网，微信 / 抖音里点链接就能直接玩（体验接近小游戏）；若你之后注册了账号，可以再帮你做小游戏工程适配。

换端口：`PORT=9000 node server.js`（PowerShell: `$env:PORT=9000; node server.js`）。

**改了客户端源码要重新打包**：`node scripts/build-client.js`（或 `npm run build`）→ 重新生成 `public/bundle.js`。`index.html` 实际加载的是 `bundle.js`（`public/game.js` 是源码）。

## 界面截图

| 对局中 | 悬停预览（高亮柱 + 幽灵棋子） |
| --- | --- |
| ![对局](docs/screenshots/board.png) | ![悬停](docs/screenshots/hover-preview.png) |

| 中盘 | 获胜：发光 + 自动取景 |
| --- | --- |
| ![中盘](docs/screenshots/midgame.png) | ![获胜](docs/screenshots/win.png) |

| 双四连：两条线都亮、镜头把 7 枚都收进画面 | |
| --- | --- |
| ![双四连](docs/screenshots/multiwin.png) | |

| 拉远到最大（镜头留在室内） | 俯视（自由俯仰） |
| --- | --- |
| ![全景](docs/screenshots/room-overview.png) | ![俯视](docs/screenshots/top-view.png) |

| 手机主页（390×844） | 手机：点柱子选中（第一次点，还没落子） |
| --- | --- |
| ![手机主页](docs/screenshots/mobile-home.png) | ![手机选中](docs/screenshots/mobile-selected.png) |

| 手机横屏主页（844×390） | 手机横屏对局 |
| --- | --- |
| ![手机横屏主页](docs/screenshots/mobile-home-landscape.png) | ![手机横屏对局](docs/screenshots/mobile-landscape.png) |

| 人机对战（玩家白子已落，电脑已回一手棕子） |
| --- |
| ![人机对战](docs/screenshots/solo-game.png) |

| 三连提示：白方快赢闪烁（3 枚白子 + 空位光球） | 三连提示：棕方快赢闪烁（3 枚棕子保持棕色 + 光球） |
| --- | --- |
| ![三连提示·白](docs/screenshots/threat-white.png) | ![三连提示·棕](docs/screenshots/threat-brown.png) |

| 等待页：房主选「谁先手」 | 规则说明：默认收起，点击展开 |
| --- | --- |
| ![等待页·谁先手](docs/screenshots/starter-wait.png) | ![规则说明](docs/screenshots/starter-rules-open.png) |

| 再来一局：镜头拉到最远俯视全景，棋子开始飞起 | 飞行中：上层先飞、由慢到快、越飞越快渐隐 |
| --- | --- |
| ![过场·全景](docs/screenshots/rematch-overview.png) | ![过场·飞行](docs/screenshots/rematch-flight.png) |

| 过场结束：空棋盘 + 视角回到初始 |
| --- |
| ![过场后](docs/screenshots/rematch-after.png) |

## 目录结构

```
space-connect-four/
├─ server.js              Node 服务器：静态文件 + WebSocket + 房间 / 回合 / 判胜
├─ game-logic.js          规则核心：64 格棋盘、76 条获胜直线、重力最低空位、判胜
├─ ai.js                   人机对战 AI：α-β 迭代加深搜索 + 局面评估 + 走法排序
├─ public/
│  ├─ index.html          页面（主菜单 / 等待 / HUD / 结算 / 提示）
│  ├─ style.css           界面样式
│  ├─ game.js             Three.js 客户端源码：房间布景、棋盘、棋子、重力、发光、运镜、联网
│  ├─ bundle.js           打包产物（game.js + three + OrbitControls → 普通脚本，index.html 加载它）
│  ├─ audio/marble-bounce.mp3  落子「嗒嗒嗒」音效（用户提供录音）
│  └─ vendor/             本地化的 three.js 0.160 与 OrbitControls（不依赖外网 CDN）
├─ scripts/build-client.js  esbuild 打包脚本（node scripts/build-client.js）
├─ test/                  规则测试、联机协议测试、无头 Chrome 端到端测试、手机触屏测试 + 截图
├─ docs/screenshots/      README 用截图
├─ Dockerfile / .dockerignore  容器部署（node:20-alpine）
├─ render.yaml            Render.com Blueprint（免费档）
├─ DEPLOY.md              部署到公网（固定网址）的分步说明
├─ package.json
└─ README.md
```

## 实现要点

- **服务器权威**：房间、回合、落子合法性、判胜全部由服务器计算；每一步通过 WebSocket 把完整状态广播给两位玩家，客户端不能作弊。
- **重力**：每根柱子按 `y = 0..3` 找最下面一个空位 `lowestEmpty`。
- **判胜**：程序枚举 4×4×4 中所有长度为 4 的直线（方向向量 13 个，共 76 条：48 条轴向 + 24 条面对角线 + 4 条体对角线），每次落子后扫描是否被同一方占满。
- **棋子**：实心 `SphereGeometry` 球珠（半径 0.62，**无穿孔**）—— 柱子从球体内部穿过，从外面看不到孔和柱芯，不会产生"透明"的错觉。表面是程序化木纹 CanvasTexture（白方浅木 / 棕方深胡桃木），`MeshStandardMaterial` 哑光漫反射（roughness 0.82–0.85、metalness 0、没有 clearcoat），白方更白、棕方更棕。层距 1.23（略小于球直径 1.24 → 上下棋子贴合无缝）；柱高 5.0（满柱时只露出柱顶的小圆帽）。
- **棋子同步**：客户端对比服务器棋盘 diff，新出现的格子在柱顶生成棋子，用重力加速度（g=26，子步积分）自由落体到该层的静止高度，再小反弹一次。
- **房间布景**：全部在客户端用 Three.js 几何体 + CanvasTexture 程序化搭建（38×38×18.8，木地板 / 地毯 / 墙纸 / 护墙板 / 书架与书 / 挂画照片墙 / 挂钟 / 窗户与窗帘 / 盆栽），无外部贴图资源（房间没有门）。桌面是棕色木纹 + clearcoat 的桌子，有桌腿和围裙。四面墙上都挂有画。**地板木纹贴图放大**：平铺 5×5 → 3×3（木板更宽、更舒展）；**地板平面扩到 114×114（房间的 3 倍）**，贴图平铺同步 9×9 保持木板大小 —— 宽屏 / 拉远视角时屏幕下角不再露出地板边界的黑色背景。**房间横向放大（ROOM_HALF 19→27）**：墙面布景（挂画/书架/窗/挂钟）的位置与尺寸、盆栽、地毯、墙纸 repeat 都乘 ROOM_SCALE=27/19≈1.42 等比放大（高度/天花板不变）→ 布景比例和观感保持；获胜取景的候选活动范围另冻结为 WINVIEW_BOUND=18.1（= 旧房间 19−0.9），所以获胜取景 / 双四连取景的结果完全不受影响。
- **镜头留室内的动态最远距离**：`applyCameraLimits()` 每帧按当前方位角计算 `controls.maxDistance = min(MAX_ZOOM, (ROOM_HALF-0.45) * dist / horiz)` —— 镜头水平投影不超过墙面，因此墙永远不需要隐藏，也不会露出黑角（拉远时镜头会自动停在墙内）。`updateWallVisibility()` 作为保险仍然保留：真越过某面墙（阈值 0.35）时隐藏该墙组。天花板是单面材质，镜头升到其上方时自动被背面剔除。
- **灯光**：主光是一盏**固定方向**的 `DirectionalLight`（平行光，强度 2.5，2048 阴影贴图，正交阴影相机 ±12），光源固定在 `(18, 24, -12)` —— 右侧 +X 墙窗户一侧的上方（仰角约 46°），方向斜穿棋盘（带明显 z 分量，不与任何一排四柱组成的面平行）；方向固定，不随视角变化。`HemisphereLight(1.25)` + `AmbientLight(0.24)` + 窗外天光（DirectionalLight 1.0）+ 两盏高处暖色补光提亮，曝光 1.18。原天花板吊灯模型与 SpotLight 已删除（会挡转动视角）。
- **PCSS 软阴影**：运行时替换 `THREE.ShaderChunk.shadowmap_pars_fragment` 里的 `getShadow()` —— 先 16 点搜索遮挡物平均深度，再按「接收点到遮挡物的距离」把模糊半径从 1.5 放大到 12 texel（24 点 PCF），并用 `mix(shadow, 1.0, clamp(receiverDist*4.0, 0, 0.3))` 让越远的影子越淡：贴着柱根的影子较实，往外、越远越柔越浅。URL 加 `?nopcss` 可关闭该补丁做对比。
- **胜利运镜**：围绕获胜线中心评估候选机位 = 36 个方位角 × 3 档仰角（0.22 / 0.38 / 0.62）：
  ① **如果 4 颗棋都在某个外表面上（x=0/3 或 z=0/3；角落竖线算两个面）→ 只从该外表面的外侧正面看**（以前 36 个方位同分、靠浮点误差随机选，会跑到背面被别的柱子挡住）；
  ② 4 颗棋心的视线不能被别的棋子 / 柱子挡住；③ 视线尽量垂直于连线（`align` 小 → 不透视缩短；体对角线时就等于**正对它所在的对角面**）；④ 距离按视野算并受房间边界约束；⑤ 仰角轻微偏好 0.38；
  ⑥ **穿透层数 `depth`**：线在中间层（z=1/2 或 x=1/2）时，从较近的一侧看（只穿 1 层柱子，而不是 2 层）—— `depth = |hx|·(hx>0 ? 3−cx : cx) + |hz|·(hz>0 ? 3−cz : cz)`（cx/cz 是连线中心的格坐标）。
  评分：`blocked*100 + 外表面偏差*70 + depth*25 + align*55 + 距离差*3 + 仰角偏差*25`。视线中心略下移留出结算面板空间，缓动用 easeInOutCubic。
- **发光**：获胜的 4 枚棋子按获胜方配色设置 emissive 并按正弦脉冲闪烁（同时轻微缩放），另加一条穿过 4 个圆心的连线。**白方**：emissive `0xffc247` 暖金、强度 0.75~2.25（原样），连线 `0xffd470`；**棕方**：emissive `0x8a4b22`（与棋子木色同棕）、强度 0.2~1.0（峰值只到白方的约 1/2，保持棕色、不会亮成金白），连线 `0xd98a3a` 棕金。`window.__scf.getDebug().winGlow` 可看当前发光配色 / 强度。

  **一手连成多条四连时**（最后一子同时成 2 / 3 条线）：**所有成线的棋子都亮**（并集去重：双四连共享 1 子 → 7 枚都发光）、**每条线各画一条发光连线**（`startGlow(lines, winner)`；`winGlow.lineCount / lineHexes / lines`）—— 单线时与原效果完全一致。取景改走 `computeWinViewMulti(lines)`：在 36 方位 × 6 仰角（多线时含更高俯角 0.9/1.2/1.6）里选「所有棋子不被挡、都在视场里、不顺着任一条线看、且各条线在屏幕上的投影夹角尽量大（不叠在一起）」的机位；`getDebug().winViewInfo = {lineCount, blocked, outOfFrame, dist, deg, elev, pos, target}`。
- **三连提示（可选）**：`findThreatLines(board)` 扫 76 条线 → 找「3 个同色子 + 1 个空位，且空位就是该柱最下面的空位（现在就能落）」的线（`threatHint` 开且 `status==='playing'` 才生效）。**落稳后才闪**：`syncThreatHints(st)` 在 state 到达时只做「已消失的线立即停闪 + 标记 `pendingThreatSync`」；`animate` 里等 `falling.length === 0`（第三颗棋子弹跳结束）才 `finishThreatSync()` → `spawnThreatFlash()` = 3 枚棋子 emissive（白 `0xffc247` / 棕 `0x8a4b22`）+ 空位半透明光球（`pieceGeo`，白 `0xffc96a` / 棕 `0xffa14a`），**不画线**。`updateThreatFx(now)` 每帧 2.2Hz 正弦闪烁（`stoneIntensity` 0.12~0.92、`markOpacity` 0.08~0.42）+ 结尾 0.35s 淡出，**2.6s** 自动消失。`announcedThreats`（Set，key = 玩家 + 4 格索引）保证**同一组 3 颗棋子一局只提示一次**（新开一局清空）；被挡住 → 立即 dispose。选项来自房间：`create/solo` 消息带 `threatHint`，等待阶段房主可发 `option` 改，开局后锁定。`__scf.getDebug()` 里 `threatHint / threats / threatFx / threatPending / announcedThreats` 可查。
- **相机安全**：`maxPolarAngle < 90°` 保证镜头不低于目标（不会看到桌面下）；不限制最小俯仰角（自由转动）；平移目标被 clamp 在棋盘附近；缩放距离限制在 13.5–32（默认方位下实际最远 29.3，再远会被墙面动态限制挡住）。房间放大后（ROOM_HALF=27）默认视角的旋转半径（约 16.9）小于半边长 27；拉到最远 29.3 时水平距目标 26.55 = 27−0.45（刚好贴住留边），绕四个方位都在墙内、四面墙 + 天花板全可见。
- **视角**：OrbitControls（带阻尼）支持旋转 / 缩放 / 平移 / 重置。首页待机时缓慢自动旋转。
- **房间**：5 位房间号（去掉易混淆的 I/O/0/1）。2 人满员即开局，`turn = starter` —— 房主可在等待页选「房主先手 / 客人先手」（`option key:'starter'`，默认房主）；人机对战在首页选「我先手 / 电脑先手」（`solo` 带 `starter`，`starter=1` 时 `handleSolo` 立刻 `scheduleAiMove()` 让电脑先落）；「再来一局」交换先手；一方离开/断线会通知另一方并自动回首页。
- **再来一局过场**：`onState` 识别「同房间 · 上一局 `status==='over'` 且 `moveCount>0` → 新局 `moveCount===0 && status==='playing'`」= `isRematch` → `startRematchTransition()`：① 结算框加 `.leaving`（CSS `resultDrop` 320ms 下滑淡出后才 `hidden`）；② `pieceMeshes` 按层 `Math.floor(i/16)`（y）分组，从 y=3→0 逐层 Fisher–Yates 洗牌后串成序列，第 k 枚 `delay = k/(n-1)·(1080−700)` ms、`dur = 520~700ms`（起飞时刻全不同、层内随机、上层先下层后，`REMATCH_FLIGHT_TOTAL=1080`）；③ **先动镜头**：`tweenCamera(rematchOverviewView(), 640ms)` —— 俯角 42°、方位同初始机位、距离 `min(MAX_ZOOM, (ROOM_HALF−0.45)/horiz) = 32`（MAX_ZOOM 封顶；水平 23.8 < 26.55 仍在墙内，`REMATCH_CAM_IN_MS=640`）；`updateRematchFx` 在 `now−start < pre` 时直接 return（棋子先不动）；④ 之后每帧 `ft = now−start−pre`：`y = fromY + p³·(15~21)`（**ease-in 三次方：由慢到快**）+ 轻微漂移/自转，`p>0.72` 后淡出；⑤ 飞完 → `finishRematchFx()` 清旧棋子 → `reconcileBoard` → `resetCameraToDefault(true, REMATCH_BACK_MS=600)` → `refreshHud()`。**过场挂起门**：`rematchGate=true` 从开始持续到镜头归位完成；期间 `onState()` 不处理任何新 state，只记到 `rematchDeferred`（`rematchGate` 由 `updateCameraTween` 在归位 tween 结束时 → `finishRematchGate()` 清除，再 `onState(rematchDeferred)` 应用）；过场中 `canPlayNow()` 因 `rematchFx`/`cameraTween` 为假、`controls.enabled=false`；回首页 `cancelRematchFx()`（清 gate/deferred）。`getDebug()` 有 `rematchFx.phase ('view'|'flight') / pre / total / ms / layers / delays / durs / rises / ys`、`rematchGate`、`rematchDeferred`、`cameraDist`。 视角缓动：`updateCameraTween` 改为 **ease-out**（`e = 1 − (1−t)³`，由快变慢）；赢的取景 `tweenCamera(view.pos, view.center, 3000)`。
- **结算那一下不卡（掉帧修复）**：实测「弹出你赢了」那一帧曾掉一帧（33ms = JS 23.7ms + 渲染）—— 主要是 `computeWinView`（36 方位×3 仰角的遮挡射线检测，~13ms）和第一次 `new AudioContext()`（~9ms）在那一帧同步跑。修复：① 收到 `over` state 后（最后一枚棋子还要下落 ~0.7s）用 `requestIdleCallback` 把 `computeWinView` 拆成小段**提前预计算**（`prepareWinView` → `winViewPrep`；`computeWinView` 重构为 `makeWinViewCtx` / `scoreWinViewAzimuth` / `finishWinViewCtx`，打分与原逻辑逐字一致，`debugWinView` 不变），`presentWin` 直接取用；② `boot()` 后空闲时先 `getAudio()` 预热 AudioContext。`getDebug().winPerf` = `{ glow, view, tween, chime, dom, rest, total }`（修复后 view≈0、chime≈2.6ms、total≈3ms；录 rAF 全程无 >22ms 的帧）。
- **人机 AI（`ai.js`）**：α-β 迭代加深搜索 + 走法排序（一步能赢最前 → 按走后局面评估）；叶节点评估 = 76 条获胜线中「只属于自己」的潜在价值（3 子 60 / 2 子 8 / 1 子 1）+ 硬规则：一步能赢就赢、满盘判和。**强制堵三连**：搜索之前先看对手有没有「一步赢」的落点（`orderedMoves(b, opp).filter(m => m.win)`）—— 有就在这些空位里随机选一个堵上（多个威胁随机选一个空位），**不受 `blunder` 影响**（所以低难度在三连局面也不会放水；自己一步能赢时仍然先赢）。**难度三档**（`LEVELS`）：**困难**（level 3，默认）= 最多 6 ply / 650ms、`blunder=0` 总是走最优（= 之前的强度）；**普通**（2）= 3 ply / 220ms、18% 概率「手滑」从次优候选里随机挑；**简单**（1）= 2 ply / 110ms、**70%** 概率手滑（候选池放大到 #2~#9）→ 明显更弱。手滑只从**搜索出的候选**（去掉最优后的前 blunderTop 个）里随机选，不是随机乱下。`chooseAiMove(board, {level, player, rng, timeBudget, maxDepth})` 支持传 `player`（白/棕，自对弈测试用）。服务端 `handleSolo()` 建房 = 玩家（index 0 白）+ 假 ws 的电脑（index 1 棕），`scheduleAiMove()` 延迟 **1.45~2.8s** 后按 `room.aiLevel` 调 `chooseAiMove()`。实测（`test/ai.test.js`）：困难对随机 12/12、对「一步贪心」6/6；种子化自对弈：困难 6:0 普通、普通 9:1 简单、困难 6:0 简单；100 局抽样对「一步贪心」（白先）白方胜率：简单 81% / 普通 29% / 困难 0%（调参前 42% / 8% / 0%）；三档对随机都是 10/10。

## WebSocket 协议（`/ws`）

| 方向 | 消息 |
| --- | --- |
| 客户端 → 服务器 | `{type:'create', name, threatHint?, starter?}` · `{type:'join', code, name}` · `{type:'solo', name, difficulty?, threatHint?, starter?}`（人机对战；`difficulty` 1 简单 / 2 普通 / 3 困难，缺省 3） · `{type:'option', key:'threatHint'|'starter', value}`（房主在等待阶段改选项） · `{type:'move', x, z}` · `{type:'rematch'}` · `{type:'leave'}` |
| 服务器 → 客户端 | `{type:'assigned', code, playerIndex, name}` · `{type:'state', code, solo, aiLevel, threatHint, status, players, board, turn, starter, winner, winLine, winLines, moveCount, lastMove}` · `{type:'error', message}` · `{type:'opponentLeft'}` |

`aiLevel` = 人机对战难度（1/2/3；非 solo 为 0）；`threatHint` = 三连提示开关（只有 `status==='waiting'` 时房主可发 `option` 修改，开局后锁定）。

`starter` = 先手（0 = 房主 / 玩家，1 = 客人 / 电脑；缺省 0）；`create` / `solo` 可带，等待阶段房主可发 `option {key:'starter'}` 改，客人加入时 `turn = starter`；`solo` 的 `starter=1` 时电脑先落子；`rematch` 仍 `starter = 1 - starter`。

`board` 是长度 64 的数组，索引 `x + 4*z + 16*y`；0 空、1 白、2 棕。

`winLines` = 全部获胜线（`[line, ...]`，一手同时连成多条时有多条；`winLine` 仍保留 = 第一条，兼容旧逻辑）；`findWinLines(board)` 返回所有成线、`findWinLine` 仍返回第一条。

### HTTP 长轮询传输（`/api/action` + `/api/poll`，WS 不可用时自动降级）

有些隧道（tunnelmole 等）只代理 HTTP、不支持 WebSocket。客户端 `connect()` 握手失败（或 5 秒超时）后调用 `tryHttpFallback()`：

- `POST /api/action`：body `{id, type, ...}`（消息体与 WS 相同，多一个客户端随机 id），返回 `{messages:[...]}`；
- `GET /api/poll?id=...`：长轮询，最多挂 20 秒，有新消息立即返回同一格式；
- 服务端 `HttpConn`（`readyState = 1` + `send()` 入队）伪装成 ws 对象，复用 `dispatch()` 里同一套 create / join / move / rematch / leave 逻辑；60 秒没轮询的 HTTP 连接按掉线清理；页面关闭时 `sendBeacon` 发 `leave`。
- URL 加 `?http` 可强制 HTTP 传输（调试/测试用）；`window.__scf.getDebug().transport` 会显示 `'ws'` 或 `'http'`。

## 测试

```bash
node test/logic.test.js     # 规则：76 条线、四连判胜、重力
node test/ws.test.js        # 联机协议端到端（自启临时端口服务器，两位模拟玩家）
node test/browser.test.js   # 无头 Chrome + CDP 双标签页完整对局（28 项断言，带截图）
node test/mobile.test.js    # 手机触屏测试：竖屏 390×844 → 横屏 844×390，触屏两段式落子 + 横竖屏适配（23 项）
node test/rotate.test.js    # 手机端进房自动横屏：私有 meta、fullscreen+lock、matchMedia 验证、失败提示、触屏重试、微信 / 夸克 UA（35 项）
node test/http.test.js      # HTTP 轮询传输协议 + WS 失败自动降级（18 项）
node test/picking.test.js   # 低视角柱子拾取精准度：点柱顶必须命中该柱（17 项）
node test/winview.test.js   # 获胜取景：外表面线从外侧看 / 中间层从少穿一层的一侧看 / 体对角线正对对角面（73 项）
node test/multiwin.test.js   # 多线四连（双四连）：所有成线都亮 + 多条线取景把 7 枚都收进画面（26 项）
node test/zoom.test.js       # 视角缩放：房间横向放大后最远 20.4→29.3（棋盘 ×0.64），最远/四方位仍在墙内、四面墙+天花板全可见（15 项）
node test/result-mobile.test.js # 手机端结算面板：竖屏 167→53px、横屏 53px，棋盘终局可见 + 再来一局（15 项）
node test/glow.test.js      # 获胜发光颜色：棕方保持棕色发光（0x8a4b22，非金色）闪烁 + 白方仍金色（24 项）
node test/options.test.js   # 开局选项：自绘滑条拖动+磁吸（鼠标/触摸）/ threatHint 开关 / 房主等待页切换 / 开局后锁定（42 项）
node test/starter.test.js   # 先手选择（等待页房主 / 首页人机 / 电脑先手自动落子）/ 规则折叠 / 按钮文案（42 项）
node test/rematch.test.js   # 再来一局过场（整体 ≈2.3s）：结算框下滑、镜头边缩边转到最远全景、棋子由慢到快分层飞、视角归位、过场中 state 挂起、winPerf 取景预计算（64 项）
node test/solo-rematch.test.js # 人机「再来一局 · 电脑先手」：过场中电脑那一步不提前落，飞完+镜头归位后才落（13 项）
node test/threat.test.js    # 三连提示：开关关不闪；落稳后才闪、同组 3 子只提示一次、不画线、被挡即停（33 项）
node test/ai.test.js        # 人机 AI：一步赢/必挡/强制堵三连（单/双威胁随机）/ 三档难度（默认困难、手滑、梯度自对弈：困难6:0普通、普通9:1简单、困难6:0简单）（32 项）
node test/solo.test.js      # 人机对战：solo 建房 → 玩家落子 → 电脑应手（WS 12 项 + 浏览器 6 项 = 18 项）
node test/shot.js           # 视觉检查：自动对弈到获胜 + 缩放/低角度截图（test/shots-visual/）
node test/tunnel-check.js <公网地址>  # 用无头 Chrome 走公网隧道跑一遍（需先起隧道）
```

- `browser.test.js` 需要本机安装 Chrome（或 Edge），使用临时端口 8124 / 9334，截图写到 `test/shots/`。
  在受限沙箱中可能无法启动 Chrome（Mojo 命名管道被拒），需要在正常权限下运行。
  无头 Chrome 会冻结后台标签页的 rAF：测试里用 `Page.bringToFront` 让被操作的页面成为前台。
- `ws.test.js` 使用临时端口 8123；`logic.test.js` 不开端口。
- `shot.js` 使用临时端口 8129 / 9337。
- `mobile.test.js` 使用临时端口 8131 / 9339，截图写到 `test/shots-mobile/`。
- `rotate.test.js` 使用临时端口 8147 / 9352（无头手机模拟；stub fullscreen/lock 模拟成功，不依赖真机）。
- `result-mobile.test.js` 使用临时端口 8143 / 9350（截图 `test/shots-mobile/08-result-portrait.png`、`09-result-landscape.png`）。
- `glow.test.js` 使用临时端口 8149 / 9353（截图 `test/shots-visual/glow-brown.png`、`glow-white.png`）。
- `options.test.js` 使用临时端口 8151 / 9354；`threat.test.js` 使用 8153 / 9355（截图 `test/shots-visual/threat-white.png`、`threat-brown.png`）。
- `starter.test.js` 使用临时端口 8155 / 9356（截图 `test/shots-visual/starter-wait.png`、`starter-rules-open.png`）。
- `rematch.test.js` 使用临时端口 8159 / 9358；`solo-rematch.test.js` 使用 8161 / 9360（截图 `test/shots-visual/rematch-overview.png`、`rematch-flight.png`、`rematch-after.png`）。
- `http.test.js` 使用临时端口 8133 / 9340；`tunnel-check.js` 使用本机 8000 服务器 + 9341。
- `picking.test.js` 使用临时端口 8135 / 9342；`winview.test.js` 使用 8139 / 9346（截图 `test/shots-visual/winview-z0.png`）。
- `multiwin.test.js` 使用临时端口 8165 / 9368（截图 `test/shots-visual/multiwin.png`）。
- `zoom.test.js` 使用临时端口 8173 / 9374（截图 `test/shots-visual/zoom-max-game.png`）。
- `ai.test.js` 不开端口；`solo.test.js` 使用临时端口 8141 / 9349（截图 `test/shots-visual/solo-game.png`）。

## 调试钩子

`window.__scf` 提供只读的调试/自动测试接口（`getState()`、`getMyIndex()`、`getCamera()`、`findColumnPoint(x,z)` 等），不影响正常游玩。
