# AfterMath — production image (Railway, or any Docker host).
# Needs a long-lived Node server: SQLite (node:sqlite) on a persistent volume and background AI jobs.
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:26-bookworm-slim
# fonts for server-side image rendering (resvg) — DejaVu includes the ₹ sign
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core fontconfig ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    AFTERMATH_DB_PATH=/data/aftermath.db \
    AFTERMATH_FONT="DejaVu Sans"
COPY --from=build /app ./
RUN mkdir -p /data
EXPOSE 3000
CMD ["sh", "-c", "exec node_modules/.bin/next start -H 0.0.0.0 -p ${PORT:-3000}"]
