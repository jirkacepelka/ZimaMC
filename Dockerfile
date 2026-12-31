# ---- Stage 1: Build React frontend ----
FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/
COPY backend/package.json backend/
RUN npm ci
COPY frontend ./frontend
RUN npm run build -w frontend

# ---- Stage 2: Build ultra-lightweight Rust backend ----
FROM rust:1-alpine AS backend
RUN apk add --no-cache musl-dev
WORKDIR /app/backend-rs
COPY backend-rs/Cargo.toml backend-rs/Cargo.lock* ./
COPY backend-rs/src ./src
RUN cargo build --release

# ---- Stage 3: Minimal Alpine runtime (~15 MB image, ~10 MB RAM) ----
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app
ENV PORT=8765 \
    HOST=0.0.0.0 \
    DATA_DIR=/DATA/AppData/zimamc \
    STATIC_DIR=/app/frontend/dist \
    ZIMAMC_IN_CONTAINER=1
COPY --from=backend /app/backend-rs/target/release/zimamc-backend /app/zimamc-backend
COPY --from=frontend /app/frontend/dist /app/frontend/dist
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT}/api/status || exit 1
CMD ["/app/zimamc-backend"]
