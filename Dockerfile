# W02 전속계약 운영 시스템 — 외부 패키지 없이 Node 내장 모듈만 사용
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY data ./data
EXPOSE 3000
USER node
CMD ["node", "server.js"]
