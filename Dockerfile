# ─────────────────────────────────────────────────────────────
# Stage 1: Frontend build
# ─────────────────────────────────────────────────────────────
FROM node:22-slim AS frontend

WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npx vite build

# ─────────────────────────────────────────────────────────────
# Stage 2: Backend build
# ─────────────────────────────────────────────────────────────
FROM rust:1-bookworm AS backend
ENV CARGO_BUILD_JOBS=2

WORKDIR /app
ARG NASFILES_BUILD_COMMIT=""
ARG NASFILES_BUILD_DATE=""

# Copy manifests first for better layer caching
COPY Cargo.toml Cargo.lock ./
COPY build-info.env build-info.env
COPY crates/nasfiles-core/Cargo.toml crates/nasfiles-core/Cargo.toml
COPY crates/nasfiles-server/Cargo.toml crates/nasfiles-server/Cargo.toml
COPY crates/nasfiles-server/build.rs crates/nasfiles-server/build.rs

# Pre-build registry dependencies with stubs, then clear the workspace
# packages and their Cargo fingerprints before copying in the real source.
RUN mkdir -p crates/nasfiles-core/src crates/nasfiles-server/src && \
    echo 'fn main() {}' > crates/nasfiles-server/src/main.rs && \
    echo '' > crates/nasfiles-core/src/lib.rs && \
    cargo build --locked --release && \
    cargo clean --release -p nasfiles-core -p nasfiles-server && \
    rm -rf crates/

# Copy real source code + migrations + frontend assets
COPY crates/ crates/
COPY migrations/ migrations/
COPY --from=frontend /app/web/dist web/dist

# Only this pathless helper may take a lease on a different UID's open file.
RUN cc -O2 -Wall -Werror crates/nasfiles-server/src/api/photos/inbox/read-lease.c -o /tmp/nasdrive-read-lease

# Build the real binary
RUN NASFILES_BUILD_COMMIT="$NASFILES_BUILD_COMMIT" \
    NASFILES_BUILD_DATE="$NASFILES_BUILD_DATE" \
    cargo build --locked --release --bin nasfiles

# ─────────────────────────────────────────────────────────────
# Stage 3: Runtime
# ─────────────────────────────────────────────────────────────
FROM python:3.11-slim-bookworm AS vision
RUN apt-get update && apt-get install -y --no-install-recommends curl
COPY scripts/picture-models.sh /tmp/
RUN sh /tmp/picture-models.sh /opt/nasdrive/models && \
    pip install --no-cache-dir --target=/opt/nasdrive/python pillow==13.0.0 pillow-heif==1.9.0 numpy==2.2.6 opencv-python-headless==4.12.0.88

FROM debian:bookworm-slim

# Refresh installed base packages when CI supplies a new build date.
ARG NASFILES_BUILD_DATE=""
RUN export DEBIAN_FRONTEND=noninteractive && \
    apt-get update && \
    apt-get upgrade -y --no-install-recommends && \
    apt-get install -y --no-install-recommends \
        libcap2-bin ca-certificates \
        ffmpeg \
        poppler-utils \
        python3 libimage-exiftool-perl libglib2.0-0 \
        libheif-examples \
        libraw-bin \
        fonts-dejavu-core \
        p7zip-full \
        unar \
        bzip2 \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user
RUN groupadd -r nasfiles && useradd -r -g nasfiles -s /sbin/nologin nasfiles

COPY --from=vision /opt/nasdrive /opt/nasdrive
ENV NASDRIVE_FACE_MODELS=/opt/nasdrive/models

COPY --from=backend /app/target/release/nasfiles /usr/local/bin/nasfiles
COPY --from=backend /tmp/nasdrive-read-lease /usr/local/libexec/nasdrive-read-lease
RUN setcap cap_lease=ep /usr/local/libexec/nasdrive-read-lease

# Default data directory
RUN mkdir -p /data && chown nasfiles:nasfiles /data

USER nasfiles
WORKDIR /data

ENV BIND_ADDR=0.0.0.0:8080 \
    DATA_DIR=/data \
    DB_URL=sqlite:///data/nasfiles.db?mode=rwc

EXPOSE 8080

ENTRYPOINT ["nasfiles"]
