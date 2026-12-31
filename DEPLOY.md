# 部署到公网（固定网址，不再每次换地址）

游戏服务端是一个很轻的 Node 进程（`server.js`：静态文件 + WebSocket + `/api/*` 轮询 + 内存里的房间状态）。

要点：

- 需要 **Node.js 18+**；启动：`node server.js`（`npm start`）
- 监听 `0.0.0.0`，端口取 `process.env.PORT`（默认 **8000**）
- 健康检查：`GET /health` → `{"ok":true,...}`
- **房间状态在内存里**：只能跑 **1 个实例**（不要开多副本/自动扩缩容）；重启后房间会清空
- 不需要数据库；`ws` 是唯一生产依赖（`npm install --omit=dev` 即可；`esbuild` 只在改客户端源码时才用）

---

## ✅ 当前部署（2026-12-31 已上线）

- **固定公网地址**：<http://81.71.99.214>（Nginx 80 → 127.0.0.1:8000）· 直连 <http://81.71.99.214:8000>
- 腾讯云轻量应用服务器（广州六区）· 实例 `lhins-dm7koe4v` / 名称 `Ubuntu-ZcRo`
- 配置：2 核 / 2GB 内存 / 40GB SSD / 3Mbps 带宽 / 200GB 月流量包
- 系统：Ubuntu 24.04.4 LTS；Node v18.19.1 + npm 9.2.0（apt 装）
- 代码：`/home/ubuntu/space-connect-four`（`git clone https://github.com/LowYaJei/space-connect-four.git`），`npm install --omit=dev --registry=https://registry.npmmirror.com`
- 进程：systemd 服务 **`scf.service`**（`/etc/systemd/system/scf.service`，`Restart=always`、`enabled` 开机自启）；监听 `0.0.0.0:8000`
- 反向代理：**Nginx**（`/etc/nginx/sites-available/scf` → 80 反代到 127.0.0.1:8000，转发 WebSocket Upgrade / HTTP 轮询）
- 防火墙：轻量云放行 TCP 22 / 80 / 8000 + ICMP（8000 是本次加的）
- 登录：`ssh ubuntu@81.71.99.214`（ubuntu 用户有 sudo；密码是本次重置的临时强密码，忘了可在腾讯云控制台「重置密码」）
- 免费试用：**2027-01-31 13:06 到期**（到期后需续费 3.5 折或另迁，别忘了）
- 运维小抄：

  ```bash
  sudo systemctl status scf        # 服务状态
  sudo systemctl restart scf       # 重启
  sudo journalctl -u scf -n 50     # 日志
  cd /home/ubuntu/space-connect-four && git pull && sudo systemctl restart scf   # 更新代码
  sudo nginx -t && sudo systemctl reload nginx
  ```

- 注意：房间状态在内存 → 只能单实例；`systemctl restart` / 重启实例会清空正在进行的房间（刷新页面重新开局即可）。

> 本次踩坑记录：Render 要绑信用卡（没卡放弃）；Zeabur 于 2026-12-31 停止运营；ClawCloud Run 连不上（ECONNRESET）；腾讯云「轻量免费试用」提示同实名主体已买过该产品；但下单流程走完后实例其实已经创建（试用 1 个月，0 元）→ 于是用上了。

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
- ⚠️ **Render 注册时可能要求绑定信用卡做身份验证**（页面上叫 Add Card，会做 $1 临时授权、不是扣费）。
  没有信用卡就走下面的 **方案 A2：Zeabur**（官方写明无需绑卡）或 **方案 B2：腾讯云轻量**（微信/支付宝付款）。

---

## 方案 A2：Zeabur —— 无需信用卡（Render 要绑卡时的首选替代）

> Zeabur 的 Free Plan 官方写明「**无需绑定信用卡，注册即可开始部署**」，中文界面、国内访问相对友好。
> 免费服务在一段时间没人访问后会休眠，**下次请求自动唤醒**（冷启动几十秒）。

1. 打开 <https://zeabur.com> → **Sign in with GitHub**（LowYaJei）
2. Dashboard → **Create Project**（名字随意，如 space-connect-four），地区按提示选
3. 项目里 → **Add Service** → **Git** → 授权 GitHub → 选 `LowYaJei/space-connect-four`
4. 部署：仓库里有 `Dockerfile`，Zeabur 会自动用 Docker 构建；也可以选 Node.js 运行时
   - 需要填端口/网络时填 **8000**（`server.js` 读 `process.env.PORT`，默认 8000）
5. 部署完成后：服务 → **Networking / 域名** → **Generate Domain** → 得到 `https://xxx.zeabur.app`
6. 验证：打开 `https://<域名>/health` → `{"ok":true,...}`，再打开首页玩

> 免费计划有每月用量/休眠等限制（以 Zeabur 页面为准），个人玩够用。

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

## 方案 B2：腾讯云轻量应用服务器 —— 从申请到上线（保姆级）

> 适合：想自己有一台一直开着的服务器，国内访问也稳。本项目很轻，**最低配就够**。
> 费用：新用户活动机常见「2 核 2G / 3M 带宽」约几十元/年（以购买页为准）。

### ① 注册 + 实名

1. 打开 <https://cloud.tencent.com/> → 注册 / 登录（微信扫码最方便）
2. 按提示做**实名认证**（个人：身份证 + 人脸识别）

### ② 买一台「轻量应用服务器」

1. 进入 <https://buy.cloud.tencent.com/lighthouse>（或控制台搜「轻量应用服务器」）
2. 选：
   - 地域：离你近的（广州 / 上海 / 北京 / 成都）
   - 镜像：**系统镜像 → Ubuntu 22.04 LTS**
   - 套餐：最低配套餐即可（2 核 2G / 3M 或更低配）
   - 时长：1 个月 / 1 年
3. 设置 **root 密码**（记住）
4. 下单 → 等 1–2 分钟 → 实例列表里出现 → 记下 **公网 IP**

### ③ 放行 8000 端口

控制台 → 轻量应用服务器 → 点进实例 → **防火墙** → 添加规则：

- 协议 `TCP` ・ 端口 `8000` ・ 来源 `0.0.0.0/0` ・ 备注 `scf`

### ④ 登录服务器

- 最简单：实例详情页 → **登录**（网页终端）
- 或本机 PowerShell：`ssh root@<公网IP>`，输入 ② 的密码

### ⑤ 部署（复制粘贴）

**方式 A：Docker（推荐，干净）**

```bash
curl -fsSL https://get.docker.com | sh
git clone https://github.com/LowYaJei/space-connect-four.git
cd space-connect-four
docker build -t space-connect-four .
docker run -d --name scf -p 8000:8000 --restart unless-stopped space-connect-four
```

**方式 B：直接用 Node**

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git
git clone https://github.com/LowYaJei/space-connect-four.git
cd space-connect-four
npm install --omit=dev
sudo npm i -g pm2
pm2 start server.js --name scf
pm2 save
pm2 startup          # 按提示复制执行它给的那行命令（开机自启）
```

> 不想用 git：本机 PowerShell 里
> `scp -r "C:\Users\刘仁平用\Documents\deepseek-harness\default-workspace\space-connect-four" root@<公网IP>:/root/`
> （Windows 自带 OpenSSH scp；不要传 node_modules），然后 `cd /root/space-connect-four` 继续 ⑤。

### ⑥ 验证

- 浏览器打开 `http://<公网IP>:8000` → 能创建房间 / 人机对战
- `curl http://<公网IP>:8000/health` → `{"ok":true,"rooms":0,"lines":76}`

### ⑦ 可选：域名 + HTTPS

- **中国大陆地域**绑定域名要 **ICP 备案**（腾讯云备案，通常 1–2 周）→ 不备案就直接用 `http://IP:8000`
- 香港 / 新加坡等境外地域不需要备案
- 有域名后：Nginx 反代到 `127.0.0.1:8000` + certbot 证书（记得转发 WebSocket 的 Upgrade 头）

### 常见问题

- 打不开 → 先看 ③ 防火墙放行没有；`ssh` 上去 `curl 127.0.0.1:8000/health` 看服务在不在；再看 `docker ps` / `pm2 status`
- 服务器重启后 → Docker 的 `--restart unless-stopped`、pm2 的 `pm2 startup` 会自动拉起
- 服务器到期会停 → 记得续费
- 微信/QQ 内置浏览器可能黑屏 → 用系统浏览器打开

**不想自己管服务器？** 可看「腾讯云开发 CloudBase → 云托管」（Docker 托管、自动给 https 域名，按量计费），流程和上面 Docker 那步一样（选 Dockerfile 部署、端口 8000）。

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
