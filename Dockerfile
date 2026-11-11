# Hosted web deployment (Antideploy): one Next.js server for the public website and the restaurant app, on PostgreSQL.
# The desktop app does not use this file. The upload is built by deploy/antideploy/build-upload.mjs (README there).
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Electron is a devDependency for the desktop build only; skip its binary download.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    PRISMA_CLIENT=postgresql

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# NEXT_PUBLIC_* values are compiled into the build (canonical links, sitemap, robots, Open Graph, same-origin checks).
# The platform sets the app's own address; this default keeps them right if it is not passed to the image build.
ARG NEXT_PUBLIC_SITE_URL=https://restora-download.antideploy.app
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}

COPY . .
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000

# Apply the committed PostgreSQL migrations (migrate deploy on the direct endpoint, never db push), then serve on $PORT
# on all interfaces. scripts/hosted-migrate.mjs explains the direct endpoint; the app itself keeps the pooled DATABASE_URL.
CMD ["sh", "-c", "node scripts/hosted-migrate.mjs && exec node_modules/.bin/next start -H 0.0.0.0 -p ${PORT:-3000}"]
