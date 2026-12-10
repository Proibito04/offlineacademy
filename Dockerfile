# syntax=docker/dockerfile:1

# Pin the same Bun version as package.json and .bun-version.
ARG BUN_VERSION=1.4.4
FROM oven/bun:${BUN_VERSION}-debian AS base
WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

# Prisma needs OpenSSL available during generate.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# -----------------------------
# Dependencies
# -----------------------------
FROM base AS deps
# postinstall generates the Prisma client, so the schema must be present.
COPY package.json bun.lock ./
COPY prisma ./prisma
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# Workers and schema initialization need Prisma, but no build tools.
FROM base AS production-deps
COPY package.json bun.lock ./
COPY prisma ./prisma
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production

# -----------------------------
# Build
# -----------------------------
FROM deps AS builder
COPY . .

RUN bun run build

# -----------------------------
# Runtime
# -----------------------------
FROM base AS runner
ARG LOCAL_UID=1000
ARG LOCAL_GID=1000
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=6767
ENV HOSTNAME=0.0.0.0

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg poppler-utils \
  && rm -rf /var/lib/apt/lists/*

# Copy the standalone server and build, then install its production dependencies
# once below. Copying standalone/node_modules as well would duplicate those files
# in separate image layers.
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/.next/standalone/server.js ./server.js
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/.next/standalone/.next ./.next
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/.next/static ./.next/static
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/public ./public
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/prisma ./prisma

# Keep Prisma CLI available at runtime so fresh bind-mounted SQLite databases
# can be initialized automatically before the server starts.
COPY --from=production-deps --chown=${LOCAL_UID}:${LOCAL_GID} /app/node_modules ./node_modules
COPY --from=production-deps --chown=${LOCAL_UID}:${LOCAL_GID} /app/package.json ./package.json
COPY --from=production-deps --chown=${LOCAL_UID}:${LOCAL_GID} /app/bun.lock ./bun.lock

# Worker and portable batch commands run outside Next.js standalone tracing.
# Include their TypeScript sources and path aliases explicitly.
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/scripts ./scripts
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/lib ./lib
COPY --from=builder --chown=${LOCAL_UID}:${LOCAL_GID} /app/tsconfig.json ./tsconfig.json

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
  && mkdir -p /app/My_Courses /app/prisma \
  && chown -R ${LOCAL_UID}:${LOCAL_GID} /app/My_Courses /app/prisma /home/bun

ENV HOME=/home/bun
USER ${LOCAL_UID}:${LOCAL_GID}

EXPOSE 6767

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["bun", "server.js"]
