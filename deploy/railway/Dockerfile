# Hosted RESTORA on Railway (staging): one Next.js server for the public website and the restaurant app, on PostgreSQL.
# Selected by railway.json (build.dockerfilePath); the build context is the repository root. The desktop app does not
# use this file. Runbook: docs/deployment/RESTORA_RAILWAY_DEPLOYMENT_RUNBOOK.md.
#
# Same image as the root Dockerfile (Antideploy), with one difference: Railway builds from the repository, which holds
# the real Coders' Cafe files, so the first stage stages a clean copy (deploy/railway/stage-source.mjs: allow-list,
# synthetic stand-ins, café-data and secret scan) and only that copy reaches the stages that are built and shipped.

FROM node:22-bookworm-slim AS source
WORKDIR /context
COPY . .
RUN node deploy/railway/stage-source.mjs /context /staged

FROM node:22-bookworm-slim AS app
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Non-root (Phase 2 WS-A1), as in the root Dockerfile: install, build, migrate-on-start and the server run as the
# image's unprivileged `node` user (uid 1000), which owns /app. Railway's $PORT is above 1024.
RUN chown node:node /app
USER node

# Electron is a devDependency for the desktop build only; skip its binary download.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    PRISMA_CLIENT=postgresql

COPY --from=source --chown=node:node /staged/package.json /staged/package-lock.json ./
RUN npm ci --no-audit --no-fund

# NEXT_PUBLIC_* values are compiled into the build (canonical links, sitemap, Open Graph, same-origin checks).
# Railway passes service variables to declared build arguments: set NEXT_PUBLIC_SITE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
# on the service. There is no default: a staging build must never claim another deployment's address.
ARG NEXT_PUBLIC_SITE_URL
RUN case "$NEXT_PUBLIC_SITE_URL" in https://?*) ;; *) echo "NEXT_PUBLIC_SITE_URL must be set to the service's https address (https://\${{RAILWAY_PUBLIC_DOMAIN}})" >&2; exit 1;; esac
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}

COPY --from=source --chown=node:node /staged/ ./
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000

# Apply the committed PostgreSQL migrations (prisma migrate deploy --schema prisma/postgres/schema.prisma, history
# prisma/postgres/migrations; never db push, reset or seed), then serve on Railway's $PORT on all interfaces. A failed
# migration stops the start, so Railway's health check fails and the previous deployment keeps serving.
CMD ["sh", "-c", "node scripts/hosted-migrate.mjs && exec node_modules/.bin/next start -H 0.0.0.0 -p ${PORT:-3000}"]
