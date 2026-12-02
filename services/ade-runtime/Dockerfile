FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    ca-certificates \
    curl \
    python3 \
    make \
    g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY services/ade-runtime/package.json ./
COPY services/ade-runtime/packages ./packages
COPY services/ade-runtime/scripts ./scripts
COPY services/ade-runtime/runtime/vendor ./runtime/vendor

RUN npm install --omit=dev

COPY services/ade-runtime/runtime ./runtime

ENV NODE_ENV=production
ENV ADE_RUNTIME_HOST=0.0.0.0
ENV ADE_RUNTIME_PORT=4319
ENV ADE_TRUST_PROXY=true
ENV ADE_STATE_DIR=/data/ade-state

RUN mkdir -p /data/ade-state /data/workspaces

EXPOSE 4319

CMD ["node", "runtime/server.ts"]
