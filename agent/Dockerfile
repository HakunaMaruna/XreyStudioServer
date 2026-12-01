FROM node:20-alpine

# Xray сам запускается внутри контейнера агента (managed-режим), поэтому
# бинарник нужен прямо в образе. TARGETARCH задаётся BuildKit автоматически.
ARG TARGETARCH
RUN apk add --no-cache curl unzip ca-certificates certbot \
 && case "${TARGETARCH:-amd64}" in \
      amd64) XARCH=64 ;; \
      arm64) XARCH=arm64-v8a ;; \
      armv7*) XARCH=arm32-v7a ;; \
      *) XARCH=64 ;; \
    esac \
 && curl -fsSL "https://github.com/XTLS/Xray-core/releases/latest/download/Xray-linux-${XARCH}.zip" -o /tmp/xray.zip \
 && unzip -o /tmp/xray.zip -d /usr/local/bin xray geoip.dat geosite.dat \
 && chmod 0755 /usr/local/bin/xray \
 && rm -f /tmp/xray.zip \
 && xray version | head -1 \
 && case "${TARGETARCH:-amd64}" in       amd64) SARCH=amd64 ;;       arm64) SARCH=arm64 ;;       armv7*) SARCH=armv7 ;;       *) SARCH=amd64 ;;     esac \
 && SBVER=$(curl -fsSL -L https://api.github.com/repos/SagerNet/sing-box/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -1) \
 && curl -fsSL -L "https://github.com/SagerNet/sing-box/releases/download/v${SBVER}/sing-box-${SBVER}-linux-${SARCH}-musl.tar.gz" -o /tmp/singbox.tar.gz \
 && tar -xzf /tmp/singbox.tar.gz -C /usr/local/bin --strip-components=1 sing-box-${SBVER}-linux-${SARCH}-musl/sing-box \
 && chmod 0755 /usr/local/bin/sing-box \
 && rm -f /tmp/singbox.tar.gz \
 && sing-box version | head -1

ENV XRAY_BIN=/usr/local/bin/xray \
    SINGBOX_BIN=/usr/local/bin/sing-box \
    XRAY_LOCATION_ASSET=/usr/local/bin/ \
    XRAY_MANAGED=true \
    XRAY_STATS_ENABLED=true

ARG AGENT_VERSION=
ENV AGENT_VERSION=${AGENT_VERSION}

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
COPY assets ./assets
EXPOSE 9090 80
CMD ["node", "src/index.js"]
