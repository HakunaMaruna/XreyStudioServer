#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 HakunaMaruna
#
# Минимальная защита SSH от перебора паролей. Ставится установщиком панели и
# мастером установки нод. Не меняет способ аутентификации — только banning.
set -euo pipefail

DRY_RUN="${DRY_RUN:-0}"
JAIL_FILE="/etc/fail2ban/jail.d/xss-hardening.local"
IGNOREIP="${XSS_FAIL2BAN_IGNOREIP:-}"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] install fail2ban and write $JAIL_FILE (sshd: 3 failures/hour -> 24h ban, recidive: 7d)"
  exit 0
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "! apt-get not found: skip fail2ban installation (unsupported OS)" >&2
  exit 0
fi

if ! command -v fail2ban-client >/dev/null 2>&1; then
  echo "-> Installing fail2ban..."
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fail2ban
fi

mkdir -p /etc/fail2ban/jail.d

ignore_line=""
if [ -n "$IGNOREIP" ]; then
  ignore_line="ignoreip = $IGNOREIP"
fi

cat > "$JAIL_FILE" <<EOF
# Managed by XreyStudioServer. Local changes may be overwritten on update.
[sshd]
enabled  = true
bantime  = 24h
findtime = 1h
maxretry = 3
$ignore_line

[recidive]
enabled  = true
logpath  = /var/log/fail2ban.log
bantime  = 7d
findtime = 1d
maxretry = 3
backend  = polling
EOF
chmod 644 "$JAIL_FILE"

if command -v systemctl >/dev/null 2>&1; then
  systemctl enable fail2ban >/dev/null 2>&1 || true
  if systemctl is-active --quiet fail2ban; then
    fail2ban-client reload >/dev/null 2>&1 || systemctl restart fail2ban
  else
    systemctl start fail2ban
  fi
else
  service fail2ban restart >/dev/null 2>&1 || true
fi

echo "✓ SSH hardening: fail2ban active (sshd 24h/3 attempts, recidive 7d)"
