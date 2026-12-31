# 部署到公网（固定网址，不再每次换地址）

游戏服务端是一个很轻的 Node 进程（`server.js`：静态文件 + WebSocket + `/api/*` 轮询 + 内存里的房间状态）。

要点：

- 需要 **Node.js 18+**；启动：`node server.js`（`npm start`）
- 监听 `0.0.0.0`，端口取 `process.env.PORT`（默认 **8000**）
- 健康检查：`GET /health` → `{"ok":true,...}`
- **房间状态在内存里**：只能跑 **1 个实例**（不要开多副本/自动扩缩容）；重启后房间会清空
- 不需要数据库；`ws` 是唯一生产依赖（`npm install --omit=dev` 即可；`esbuild` 只在改客户端源码时才用）

---

## 方案 A：Render.com —— 免费、最省事（推荐）

> 得到一个固定 https 地址，比如 `https://space-connect-four.onrender.com`

### 1. 把代码放进 GitHub

仓库只包含这些就够了（`node_modules` 不要传）：

```
server.js  game-logic.js  ai.js  package.json  render.yaml  Dockerfile
public/    （含 bundle.js / vendor / audio / style.css / index.html）
```

做法（任选）：
- GitHub 网页 → New repository（可 Private）→ **uploading an existing file** → 把上面的文件/目录拖进去 → Commit
- 或用 git 命令行 `git init && git add . && git commit && git remote add origin ... && git push`

### 2. Render 上点几下

1. 注册/登录 <https://render.com>（可用 GitHub 账号登录）
2. **New +** → **Web Service** → 连接 GitHub → 选刚才的仓库
3. 配置（如果仓库里有 `render.yaml`，可用 **New + → Blueprint** 自动填入）：
   - **Runtime**：Node
   - **Build Command**：`npm install --omit=dev`
   - **Start Command**：`npm start`
   - **Plan**：Free
   - **Health Check Path**：`/health`
   - 环境变量（可选）：`NODE_VERSION=20`
4. **Create Web Service** → 等 1～2 分钟 → 顶部拿到固定地址（`https://xxx.onrender.com`）

### 3. 注意

- **免费实例 15 分钟没人访问会休眠**：下次有人打开要等 20～50 秒唤醒（页面转圈，等着就行）
- 之后改代码 → push 到 GitHub → Render 自动重新部署
- 只要没人往这个服务打太多请求，免费档够用

---

## 方案 B：自己的云服务器 / VPS（阿里云、腾讯云轻量等）

有公网 IP 的普通 Linux 服务器即可（1 核 1G 都够）。

### 直接跑

```bash
# 1) 上传 space-connect-four/ 目录（不用传 node_modules）
scp -r space-connect-four user@你的服务器IP:/opt/

# 2) 在服务器上
cd /opt/space-connect-four
npm install --omit=dev
PORT=8000 node server.js        # 先试一下
```

长期运行（任选其一）：

```bash
# pm2
npm install -g pm2
pm2 start server.js --name scf
pm2 save && pm2 startup

# 或 systemd（/etc/systemd/system/scf.service）
[Unit]
Description=Space Connect Four
After=network.target
[Service]
WorkingDirectory=/opt/space-connect-four
ExecStart=/usr/bin/node server.js
Environment=PORT=8000
Restart=always
[Install]
WantedBy=multi-user.target
```

然后在云控制台**安全组 / 防火墙放行 8000 端口**，访问 `http://你的服务器IP:8000`。

### 用 Docker（推荐，干净）

```bash
cd space-connect-four
docker build -t space-connect-four .
docker run -d --name scf -p 8000:8000 --restart unless-stopped space-connect-four
# 访问 http://服务器IP:8000
```

（`Dockerfile` 已写好：node:20-alpine、生产依赖、EXPOSE 8000）

### 想要 https + 域名

- 有域名：Nginx 反代 80/443 + 证书（certbot）；`proxy_pass http://127.0.0.1:8000;` 并转发 WebSocket（`Upgrade`/`Connection` 头）
- 没域名：先 `http://IP:8000` 也能玩（浏览器可用；微信/QQ 内置浏览器对 http 更挑剔）

---

## 方案 C：其它支持 Node 的托管平台

思路都一样：**Build `npm install --omit=dev` → Start `npm start` → 设置 PORT**（平台通常自动注入）。

- **Railway**（railway.app）：GitHub 仓库 → Deploy，免费额度
- **Zeabur**（zeabur.com）：国内访问友好些
- **Fly.io**：`fly launch`（自动识别 Dockerfile）→ 固定 `*.fly.dev`
- **腾讯云开发 CloudBase 云托管**：Docker 部署；需要登录腾讯云
- 任何能跑 Node 的平台都可以（本项目没用什么特殊 API，只要给足 1 个常驻进程）

---

## 部署后自检

```bash
curl https://你的地址/health          # → {"ok":true,"rooms":0,"lines":76}
```

浏览器打开地址 → 创建房间 / 人机对战 → 可玩即成功。

如果之后还要继续用临时隧道：本地的 `tunnelmole` 可以停掉了；`README.md` 里说的地址都可以换成你的固定域名。
