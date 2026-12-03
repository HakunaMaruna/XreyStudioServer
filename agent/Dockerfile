FROM node:20-alpine

# Xray сам запускается внутри контейнера агента (managed-режим), поэтому
# бинарник нужен прямо в образе. TARGETARCH задаётся BuildKit автоматически.
ARG TARGETARCH
RUN apk add --no-cache curl unzip ca-certificates certbot iproute2 iptables \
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
 && SBVER=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/SagerNet/sing-box/releases/latest | sed -n 's#.*/tag/v##p' | tr -d '\r\n') \
 && [ -n "$SBVER" ] || SBVER="1.13.5" \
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


# AmneziaWG userspace sidecar (Phase 2, optional). Build with
#   docker compose build agent --build-arg INCLUDE_AMNEZIAWG=1
# Builds amneziawg-go (GPL-2.0) + amneziawg-tools (awg + amneziawg-quick) for
# alpine/musl from upstream sources, adds bash + iproute2. Non-amneziawg
# builds are unaffected. NOTE: this block is not exercised end-to-end in the
# sandbox; mechanics verified separately on a test node (see docs/amneziawg.md).
ARG INCLUDE_AMNEZIAWG=false
RUN if [ "${INCLUDE_AMNEZIAWG}" = "1" ] || [ "${INCLUDE_AMNEZIAWG}" = "true" ]; then \
      apk add --no-cache go git make gcc musl-dev linux-headers bash iproute2 && \
      GOBIN=/usr/local/bin GOTOOLCHAIN=local go install github.com/amnezia-vpn/amneziawg-go/v3@v3.1.20261116 && \
      git clone --depth 1 https://github.com/amnezia-vpn/amneziawg-tools /tmp/amneziawg-tools && \
      make -C /tmp/amneziawg-tools/src && \
      cp /tmp/amneziawg-tools/src/wg /usr/local/bin/awg && \
      cp /tmp/amneziawg-tools/src/wg-quick/linux.bash /usr/local/bin/amneziawg-quick && \
      chmod +x /usr/local/bin/awg /usr/local/bin/amneziawg-quick /usr/local/bin/amneziawg-go && \
      rm -rf /tmp/amneziawg-tools; \
    fi
ENV AMNEZIAWG_BIN=/usr/local/bin/amneziawg-go \
    AMNEZIAWG_QUICK_BIN=amneziawg-quick \
    AMNEZIAWG_TOOLS_BIN=awg \
    AMNEZIAWG_CONFIG_PATH=/etc/amneziawg/awg0.conf \
    AMNEZIAWG_SERVICE=amneziawg \
    AMNEZIAWG_IFACE=awg0

ARG AGENT_VERSION=
ENV AGENT_VERSION=${AGENT_VERSION}

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
COPY assets ./assets
EXPOSE 9090 80
CMD ["node", "src/index.js"]
