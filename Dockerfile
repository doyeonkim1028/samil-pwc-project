# W07 판매장려금 운영 시스템 — 외부 패키지 없이 Node 내장 모듈만 사용
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY data/README.md ./data/README.md
COPY data/source ./data/source
COPY data/derived ./data/derived
RUN mkdir -p /app/data/runtime && chown -R node:node /app/data/runtime
EXPOSE 3000
USER node
CMD ["node", "server.js"]
