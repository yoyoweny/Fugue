FROM node:22-alpine AS builder

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/tsconfig.json ./packages/protocol/
COPY packages/protocol/src ./packages/protocol/src
COPY services/cloud/package.json services/cloud/tsconfig.json ./services/cloud/
COPY services/cloud/src ./services/cloud/src

RUN pnpm install --frozen-lockfile --filter @fugue/protocol --filter @fugue/cloud \
  && pnpm --filter @fugue/protocol build \
  && pnpm --filter @fugue/cloud build \
  && mkdir -p /app/services/cloud/node_modules

FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV CLOUD_HOST=0.0.0.0
ENV CLOUD_PORT=8787
ENV CLOUD_DB_PATH=/data/fugue-cloud.sqlite

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/protocol/package.json ./packages/protocol/
COPY --from=builder /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=builder /app/services/cloud/package.json ./services/cloud/
COPY --from=builder /app/services/cloud/dist ./services/cloud/dist
COPY --from=builder /app/services/cloud/node_modules ./services/cloud/node_modules

RUN mkdir -p /data && chown -R node:node /data /app
USER node

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.CLOUD_PORT || 8787) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "services/cloud/dist/server-main.js"]
