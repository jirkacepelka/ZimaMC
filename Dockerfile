# ---- build ----
# Runs natively on the build machine for every target platform: the app and its
# runtime dependencies are plain JavaScript, so only the final stage is per-arch.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev \
 # Optional native add-ons (SSH for remote Docker hosts, unused) would be built
 # for the wrong CPU; without them the libraries fall back to JavaScript.
 && rm -rf node_modules/ssh2/lib/protocol/crypto/build node_modules/cpu-features/build

# ---- run ----
FROM node:22-alpine
WORKDIR /app
# ZIMAMC_IN_CONTAINER: only folders mounted into this container are real disks (see storage.ts).
ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=96" \
    PORT=8765 \
    DATA_DIR=/DATA/AppData/zimamc \
    STATIC_DIR=/app/frontend/dist \
    ZIMAMC_IN_CONTAINER=1
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/package.json ./backend/
COPY --from=build /app/frontend/dist ./frontend/dist
COPY package.json ./
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT}/api/status || exit 1
CMD ["node", "backend/dist/index.js"]
