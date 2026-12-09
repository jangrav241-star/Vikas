# syntax=docker/dockerfile:1

FROM node:20-bookworm-slim

WORKDIR /app

# Non-root user (fixed UID for volume/permission predictability)
RUN useradd --uid 10001 --create-home --shell /usr/sbin/nologin appuser

# Install deps first (better layer cache)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && chown -R appuser:appuser /app

COPY --chown=appuser:appuser . .

# Entrypoint must be executable
RUN chmod +x scripts/docker-entrypoint.sh

USER appuser

ENV NODE_ENV=production \
    PORT=3021 \
    SEED_ON_START=true

EXPOSE 3021

# Basic liveness: login page must respond
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3021)+'/auth/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# wait → optional seed → exec node (SIGTERM reaches Node cleanly)
ENTRYPOINT ["scripts/docker-entrypoint.sh"]
