# 空间四子棋 —— 云服务器 / 容器一键部署
#   docker build -t space-connect-four .
#   docker run -d --name scf -p 8000:8000 --restart unless-stopped space-connect-four
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8000

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY server.js game-logic.js ai.js ./
COPY public ./public

EXPOSE 8000
CMD ["node", "server.js"]
