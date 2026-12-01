#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 HakunaMaruna

# XreyStudioServer — one-command installer with a multilingual terminal menu.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/HakunaMaruna/XreyStudioServer/main/install.sh | bash
#   ./install.sh [--mode all-in-one|panel|node|subscription|control] [--domain example.com] [--lang en|ru] [--yes] [--dry-run]
set -euo pipefail

MODE=""
DOMAIN=""
LANG_CODE=""
YES=0
DRY_RUN=0
SKIP_CHECKS="${SKIP_CHECKS:-0}"
SHOW_PASSWORD=0
XSS_SSH_HARDENING="${XSS_SSH_HARDENING:-1}"
XSS_VERSION="${XSS_VERSION:-v2.62.10}"
XSS_INSTALL_TOKEN="${XSS_INSTALL_TOKEN:-}"
XSS_CONTROL_URL="${XSS_CONTROL_URL:-https://msc.h2onetwork.pro}"
XSS_AUTO_DOMAIN="${XSS_AUTO_DOMAIN:-0}"
XSS_PANEL_ZONE="${XSS_PANEL_ZONE:-panel.h2onetwork.pro}"
AUTO_DOMAIN_PENDING=0
AUTO_DOMAIN_USED=0
# Онбординг ноды по SSH (issue #95): без этих флагов поведение прежнее.
SSH_HOST=""
SSH_USER=""
SSH_PORT="22"
# Запоминаем, задал ли пользователь NODE_ID явно: ниже он получает значение
# по умолчанию, и в SSH-ветку нельзя передавать эту заглушку.
NODE_ID_EXPLICIT="${NODE_ID:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --mode) MODE="${2:-}"; shift 2 ;;
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --lang|--language) LANG_CODE="${2:-}"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --skip-checks) SKIP_CHECKS=1; shift ;;
    --show-password) SHOW_PASSWORD=1; shift ;;
  --version) XSS_VERSION="${2:-}"; shift 2 ;;
  --install-token) XSS_INSTALL_TOKEN="${2:-}"; shift 2 ;;
  --control-url) XSS_CONTROL_URL="${2:-}"; shift 2 ;;
  --auto-domain) XSS_AUTO_DOMAIN=1; shift ;;
  --skip-ssh-hardening) XSS_SSH_HARDENING=0; shift ;;
  --panel-zone) XSS_PANEL_ZONE="${2:-}"; shift 2 ;;
    --ssh-host) [ $# -ge 2 ] || { echo "--ssh-host requires a value" >&2; exit 1; }; SSH_HOST="$2"; shift 2 ;;
    --ssh-user) [ $# -ge 2 ] || { echo "--ssh-user requires a value" >&2; exit 1; }; SSH_USER="$2"; shift 2 ;;
    --ssh-port) [ $# -ge 2 ] || { echo "--ssh-port requires a value" >&2; exit 1; }; SSH_PORT="$2"; shift 2 ;;
    -h|--help)
      cat <<'HELP'
XreyStudioServer installer

Usage:
  ./install.sh [options]

Options:
  --mode all-in-one|panel|node|subscription|control  Installation mode
  --domain example.com                        Panel domain
  --lang en|ru                                Installer language
  --yes, -y                                   Skip confirmations
  --dry-run                                   Print actions without executing
  --skip-checks                               Skip the pre-install server checks
  --show-password                             Print the generated admin password
  --version TAG                               Release tag to install (default: v2.62.10)
  --install-token TOKEN                        Master API token for automatic panel domain
  --control-url URL                            Master panel URL (default: https://msc.h2onetwork.pro)
  --auto-domain                                Force automatic panel domain
  --skip-ssh-hardening                         Do not install fail2ban SSH protection
  --panel-zone ZONE                            Panel zone on master (default: panel.h2onetwork.pro)
  --ssh-host HOST                             Node mode: install the agent on a
                                              remote host over SSH
  --ssh-user USER                             SSH user for --ssh-host (default: root)
  --ssh-port PORT                             SSH port for --ssh-host (default: 22)
  -h, --help                                  Show this help

One-line install:
  curl -fsSL https://raw.githubusercontent.com/HakunaMaruna/XreyStudioServer/main/install.sh | bash
HELP
      exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

# ---------- translations ----------
t() {
  local key="$1"
  case "$LANG_CODE" in
    ru)
      case "$key" in
        select_language) printf 'Выберите язык:' ;;
        english) printf 'English' ;;
        russian) printf 'Русский' ;;
        choice) printf 'Выбор [1]: ' ;;
        invalid_choice) printf 'Неверный выбор.' ;;
        select_mode) printf 'Выберите режим установки:' ;;
        all_in_one) printf 'Всё в одном — панель + фронтенд + агент + Caddy (рекомендуется)' ;;
        panel_only) printf 'Только панель — backend + Caddy' ;;
        node_agent) printf 'Агент ноды — подключить этот хост как ноду Xray' ;;
        subscription) printf 'Подписка — публичный фронтенд подписок + Caddy' ;;
        control) printf 'CONTROL — центральная панель + PowerDNS (зона нод)' ;;
        exit) printf 'Выход' ;;
        panel_url_prompt) printf 'URL панели (например https://msc.example.com)' ;;
        domain_prompt) printf 'Домен для панели' ;;
        summary) printf 'Сводка установки' ;;
        mode) printf 'Режим' ;;
        domain) printf 'Домен' ;;
        panel_url) printf 'URL панели' ;;
        node_id) printf 'ID ноды' ;;
        dry_run) printf 'Пробный запуск' ;;
        proceed) printf 'Продолжить установку?' ;;
        cancelled) printf 'Установка отменена.' ;;
        checking) printf 'Проверка зависимостей...' ;;
        git_required) printf 'Требуется git.' ;;
        docker_installing) printf 'Docker не найден — устанавливается...' ;;
        compose_required) printf 'Требуется Docker Compose v2.' ;;
        cloning) printf 'Клонирование репозитория в %s...' ;;
        repo_present) printf 'Репозиторий уже есть' ;;
        generating_env) printf 'Создание .env и секретов...' ;;
        env_present) printf '.env уже существует — секреты сохранены' ;;
        checking_dns) printf 'Проверка DNS...' ;;
        dns_fail) printf '%s' '! %s пока не резолвится — Let’s Encrypt не сработает, пока DNS не настроен' ;;
        dns_ok) printf '%s' '✓ %s резолвится' ;;
        dns_note) printf '%s' 'Нужны записи: %s и *.%s -> IP сервера, открытые порты 80/443' ;;
        domain_choice) printf '%s' 'Домен %s не готов к HTTPS. Что делать?' ;;
        domain_choice_own) printf '1) Оставить свой домен (проверить позже)' ;;
        domain_choice_auto) printf '%s' '2) Получить автоматический домен %s' ;;
        domain_auto_need_token) printf 'Для автоматического домена нужен XSS_INSTALL_TOKEN (--install-token). Создайте API-токен с правом PANEL_DOMAIN в master-панели.' ;;
        domain_auto_ok) printf '%s' '✓ Автоматический домен: %s' ;;
        domain_ports_busy) printf '! Порты 80/443 уже заняты на этом сервере' ;;
        domain_public_ip) printf 'Публичный IP сервера: ' ;;
        dns_wrong_ip) printf '%s' '! %s резолвится в %s, а публичный IP сервера %s' ;;
        domain_auto_pending) printf 'Автоматический домен будет выделен после подтверждения установки.' ;;
        starting) printf 'Запуск сервисов...' ;;
        complete) printf '✓ Установка завершена' ;;
        panel_label) printf 'Панель' ;;
        docs_label) printf 'Документация' ;;
        login_label) printf 'Логин' ;;
        password_label) printf 'Пароль' ;;
        secure_note) printf 'Сохраните эти данные в безопасном месте и смените пароль после первого входа.' ;;
        bye) printf 'До свидания.' ;;
        *) printf '%s' "$key" ;;
      esac
      ;;
    *)
      case "$key" in
        select_language) printf 'Select language:' ;;
        english) printf 'English' ;;
        russian) printf 'Русский' ;;
        choice) printf 'Choice [1]: ' ;;
        invalid_choice) printf 'Invalid choice.' ;;
        select_mode) printf 'Select installation mode:' ;;
        all_in_one) printf 'All-in-one — panel + frontend + agent + Caddy (recommended)' ;;
        panel_only) printf 'Panel only — backend + Caddy' ;;
        node_agent) printf 'Node agent — connect this host as an Xray node' ;;
        subscription) printf 'Subscription — public subscription frontend + Caddy' ;;
        control) printf 'CONTROL — central panel + PowerDNS (node zone)' ;;
        exit) printf 'Exit' ;;
        panel_url_prompt) printf 'Panel URL (e.g. https://msc.example.com)' ;;
        domain_prompt) printf 'Domain for the panel' ;;
        summary) printf 'Installation summary' ;;
        mode) printf 'Mode' ;;
        domain) printf 'Domain' ;;
        panel_url) printf 'Panel URL' ;;
        node_id) printf 'Node ID' ;;
        dry_run) printf 'Dry run' ;;
        proceed) printf 'Proceed with installation?' ;;
        cancelled) printf 'Installation cancelled.' ;;
        checking) printf 'Checking prerequisites...' ;;
        git_required) printf 'git is required.' ;;
        docker_installing) printf 'Docker not found — installing...' ;;
        compose_required) printf 'Docker Compose v2 is required.' ;;
        cloning) printf 'Cloning repository into %s...' ;;
        repo_present) printf 'Repository already present' ;;
        generating_env) printf 'Generating .env and secrets...' ;;
        env_present) printf '.env exists — keeping existing secrets' ;;
        checking_dns) printf 'Checking DNS...' ;;
        dns_fail) printf '%s' '! %s does not resolve yet — Let’s Encrypt will fail until DNS is set' ;;
        dns_ok) printf '%s' '✓ %s resolves' ;;
        dns_note) printf '%s' 'Required: %s and *.%s A/AAAA -> this server, ports 80/443 open' ;;
        domain_choice) printf '%s' 'Domain %s is not ready for HTTPS. What now?' ;;
        domain_choice_own) printf '1) Keep my domain (verify later)' ;;
        domain_choice_auto) printf '%s' '2) Get an automatic domain under %s' ;;
        domain_auto_need_token) printf 'Automatic domain requires XSS_INSTALL_TOKEN (--install-token). Create an API token with PANEL_DOMAIN scope in the master panel.' ;;
        domain_auto_ok) printf '%s' '✓ Automatic domain: %s' ;;
        domain_ports_busy) printf '! Ports 80/443 are already in use on this server' ;;
        domain_public_ip) printf 'Server public IP: ' ;;
        dns_wrong_ip) printf '%s' '! %s resolves to %s, but the server public IP is %s' ;;
        domain_auto_pending) printf 'Automatic domain will be allocated after you confirm the installation.' ;;
        starting) printf 'Starting services...' ;;
        complete) printf '✓ Installation complete' ;;
        panel_label) printf 'Panel' ;;
        docs_label) printf 'Docs' ;;
        login_label) printf 'Login' ;;
        password_label) printf 'Password' ;;
        secure_note) printf 'Store these credentials securely. Change the admin password after first login.' ;;
        bye) printf 'Bye.' ;;
        *) printf '%s' "$key" ;;
      esac
      ;;
  esac
}

# ---------- terminal styling ----------
if [ -t 1 ] && command -v tput >/dev/null 2>&1 && tput colors >/dev/null 2>&1; then
  C_RESET=$(tput sgr0); C_BOLD=$(tput bold); C_DIM=$(tput dim)
  C_BLUE=$(tput setaf 4); C_CYAN=$(tput setaf 6); C_GREEN=$(tput setaf 2)
  C_YELLOW=$(tput setaf 3); C_RED=$(tput setaf 1); C_WHITE=$(tput setaf 7)
else
  C_RESET='\033[0m'; C_BOLD='\033[1m'; C_DIM='\033[2m'
  C_BLUE='\033[34m'; C_CYAN='\033[36m'; C_GREEN='\033[32m'
  C_YELLOW='\033[33m'; C_RED='\033[31m'; C_WHITE='\033[37m'
fi

say() { printf '%b\n' "$*"; }
line() { say "${C_DIM}────────────────────────────────────────────────────────${C_RESET}"; }

banner() {
  clear 2>/dev/null || true
  say ""
  say "${C_BLUE}╔══════════════════════════════════════════════════════════════╗${C_RESET}"
  say "${C_BLUE}║${C_RESET}                                                          ${C_BLUE}║${C_RESET}"
  say "${C_BLUE}║${C_RESET}  ${C_BOLD}${C_CYAN}X R E Y   S T U D I O   S E R V E R${C_RESET}                    ${C_BLUE}║${C_RESET}"
  say "${C_BLUE}║${C_RESET}  ${C_DIM}Self-hosted control panel for Xray-core${C_RESET}              ${C_BLUE}║${C_RESET}"
  say "${C_BLUE}║${C_RESET}                                                          ${C_BLUE}║${C_RESET}"
  say "${C_BLUE}╚══════════════════════════════════════════════════════════════╝${C_RESET}"
  say ""
}

read_language() {
  local choice=""
  if [ -t 0 ]; then IFS= read -r choice || true; fi
  case "${choice:-1}" in
    1) echo "en" ;;
    2) echo "ru" ;;
    *) say "  ${C_RED}$(t invalid_choice)${C_RESET}"; return 1 ;;
  esac
}

read_choice() {
  local choice=""
  if [ -t 0 ]; then IFS= read -r choice || true; fi
  case "${choice:-1}" in
    0) say "$(t bye)"; exit 0 ;;
    1) echo "all-in-one" ;;
    2) echo "panel" ;;
    3) echo "node" ;;
    4) echo "subscription" ;;
    5) echo "control" ;;
    *) say "  ${C_RED}$(t invalid_choice)${C_RESET}"; return 1 ;;
  esac
}

ask() {
  local prompt="$1" default="${2:-}" value=""
  # Prompts go to stderr: ask() is used inside $(...) and stdout must contain only the answer.
  if [ -n "$default" ]; then printf '%b [%s]: ' "$prompt" "$default" >&2; else printf '%b: ' "$prompt" >&2; fi
  if [ -t 0 ]; then IFS= read -r value || true; fi
  printf '%s\n' "${value:-$default}"
}

confirm() {
  [ "$YES" -eq 1 ] && return 0
  local answer
  printf '%b [y/N]: ' "$1" >&2
  if [ -t 0 ]; then IFS= read -r answer || true; fi
  case "$answer" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

run() {
  if [ "$DRY_RUN" -eq 1 ]; then say "  ${C_YELLOW}[dry-run]${C_RESET} $*"; else "$@"; fi
}

run_sh() {
  if [ "$DRY_RUN" -eq 1 ]; then say "  ${C_YELLOW}[dry-run]${C_RESET} sh -c $1"; else sh -c "$1"; fi
}

# Safe .env writer: values are never interpolated into shell source or sed scripts.
set_env() {
  local key="$1" value="$2" escaped
  case "$value" in *$'\n'*|*$'\r'*) echo "Refusing newline in $value" >&2; return 1 ;; esac
  if [ "$DRY_RUN" -eq 1 ]; then
    say "  ${C_YELLOW}[dry-run]${C_RESET} set ${key}"
    return 0
  fi
  escaped="$(printf '%s' "$value" | sed -e 's/[\&|]/\\&/g')"
  if grep -q "^${key}=" .env 2>/dev/null; then
    sed -i "s|^${key}=.*|${key}=${escaped}|" .env
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}

# Агент получает только собственный env-файл: секреты панели (JWT_SECRET,
# POSTGRES_PASSWORD, STRIPE_*, MCP_*) в него не попадают. Список — белый.
AGENT_ENV_KEYS="PANEL_URL AGENT_ALLOWED_IPS AGENT_TOKEN AGENT_SECRET NODE_ID NODE_ADDRESS PORT DECOY_HOST DECOY_PORT DECOY_HTTP_PORT DECOY_TLS_DIR ACME_WEBROOT WIZARD_DECOY_PORT
XRAY_MANAGED XRAY_CONFIG_PATH XRAY_BIN XRAY_SERVICE XRAY_STATS_ENABLED
XRAY_API_HOST XRAY_API_PORT TRAFFIC_REPORT_INTERVAL BACKUP_DIR GEOCHECK_URL
GEOCHECK_INTERVAL SINGBOX_CONFIG_PATH SINGBOX_BIN SINGBOX_SERVICE SINGBOX_MANAGED
AWG_CONFIG_PATH AWG_INTERFACE AWG_MANAGED XRAY_LOG_PATH
SINGBOX_LOG_PATH AGENT_TLS_DIR AGENT_TLS_CERT AGENT_TLS_KEY AGENT_TLS_CA
NODE_DOMAIN_SUFFIX LE_EMAIL ACME_WEBROOT CERTS_DIR"

write_agent_env() {
  local target=".agent.env" key line
  if [ "$DRY_RUN" -eq 1 ]; then
    say "  ${C_YELLOW}[dry-run]${C_RESET} write $target"
    return 0
  fi
  ( umask 077; : > "$target" )
  for key in $AGENT_ENV_KEYS; do
    line="$(grep -m1 "^${key}=" .env 2>/dev/null || true)"
    if [ -n "$line" ]; then printf '%s\n' "$line" >> "$target"; fi
  done
  chmod 600 "$target"
}

# ---------- language selection ----------
if [ -z "$LANG_CODE" ] && [ -t 0 ]; then
  banner
  say "${C_BOLD}$(t select_language)${C_RESET}"
  say ""
  say "  ${C_CYAN}1)${C_RESET} $(t english)"
  say "  ${C_CYAN}2)${C_RESET} $(t russian)"
  say ""
  while ! LANG_CODE="$(read_language)"; do :; done
fi
LANG_CODE="${LANG_CODE:-en}"
case "$LANG_CODE" in en|ru) ;; *) LANG_CODE="en" ;; esac

# ---------- mode selection ----------
if [ -z "$MODE" ] && [ -t 0 ]; then
  banner
  say "${C_BOLD}$(t select_mode)${C_RESET}"
  say ""
  say "  ${C_CYAN}1)${C_RESET} ${C_BOLD}$(t all_in_one)${C_RESET}"
  say "  ${C_CYAN}2)${C_RESET} $(t panel_only)"
  say "  ${C_CYAN}3)${C_RESET} $(t node_agent)"
  say "  ${C_CYAN}4)${C_RESET} $(t subscription)"
  say "  ${C_CYAN}5)${C_RESET} $(t control)"
  say "  ${C_CYAN}0)${C_RESET} $(t exit)"
  say ""
  printf '%b' "$(t choice)" >&2
  while ! MODE="$(read_choice)"; do printf '%b' "$(t choice)" >&2; done
fi
MODE="${MODE:-all-in-one}"
case "$MODE" in
  panel|node|subscription|control|all-in-one) ;;
  *) echo "Invalid --mode: $MODE" >&2; exit 1 ;;
esac

if [ -z "$DOMAIN" ]; then
  if [ "$MODE" = "node" ]; then DOMAIN="$(ask "$(t panel_url_prompt)" "http://localhost")"; else DOMAIN="$(ask "$(t domain_prompt)" "localhost")"; fi
fi

PANEL_URL="${PANEL_URL:-$DOMAIN}"
case "$PANEL_URL" in http://*|https://*) ;; *) PANEL_URL="https://$PANEL_URL" ;; esac
CLEAN_DOMAIN="${DOMAIN#http://}"; CLEAN_DOMAIN="${CLEAN_DOMAIN#https://}"; CLEAN_DOMAIN="${CLEAN_DOMAIN%%/*}"; CLEAN_DOMAIN="${CLEAN_DOMAIN%%:*}"
LE_EMAIL="${LE_EMAIL:-admin@${CLEAN_DOMAIN}}"

PUBLIC_IP="${XSS_PUBLIC_IP:-}"
public_ip() {
  if [ -n "$PUBLIC_IP" ]; then printf '%s' "$PUBLIC_IP"; return 0; fi
  local ip=""
  ip="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
  [ -n "$ip" ] || ip="$(curl -fsS --max-time 5 https://ifconfig.me/ip 2>/dev/null || true)"
  [ -n "$ip" ] || ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  PUBLIC_IP="$ip"
  printf '%s' "$ip"
}

domain_ip() {
  getent ahostsv4 "$1" 2>/dev/null | awk '/STREAM/ {print $1; exit}'
}

ports_free() {
  if command -v ss >/dev/null 2>&1; then
    ! ss -tln 2>/dev/null | grep -Eq ':(80|443)[[:space:]]'
  else
    return 0
  fi
}

# Резолвится ли домен хоть куда-нибудь (getent, с фолбэком на domain_ip).
domain_resolves() {
  [ -n "$(domain_ip "$1")" ]
}

allocate_panel_domain() {
  if [ -z "$XSS_INSTALL_TOKEN" ]; then
    say "  ${C_RED}$(t domain_auto_need_token)${C_RESET}"
    return 1
  fi
  case "$XSS_INSTALL_TOKEN" in
    xss_*[!A-Za-z0-9_-]*|'') say "  ${C_RED}Некорректный XSS_INSTALL_TOKEN.${C_RESET}"; return 1 ;;
  esac
  local ip response fqdn cfg
  ip="$(public_ip)"
  if [ -z "$ip" ]; then ip="$(ask "$(t domain_public_ip)" "")"; fi
  [ -n "$ip" ] || { say "  ${C_RED}Не удалось определить публичный IP. Укажите XSS_PUBLIC_IP.${C_RESET}"; return 1; }
  cfg="$(mktemp)"
  chmod 600 "$cfg"
  printf 'header = "X-API-Token: %s"\n' "$XSS_INSTALL_TOKEN" > "$cfg"
  response="$(curl -fsS --max-time 15 -K "$cfg" -X POST \
    -H 'Content-Type: application/json' \
    -d "{\"ipv4\":\"$ip\"}" \
    "$XSS_CONTROL_URL/api/control/panel-domains" 2>/dev/null)" || { rm -f "$cfg"; return 1; }
  rm -f "$cfg"
  fqdn="$(printf '%s' "$response" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("fqdn",""))' 2>/dev/null || true)"
  case "$fqdn" in
    *[!a-z0-9.-]*|''|*."$XSS_PANEL_ZONE") ;;
    *) say "  ${C_RED}Мастер вернул домен вне зоны $XSS_PANEL_ZONE: $fqdn${C_RESET}"; return 1 ;;
  esac
  [ -n "$fqdn" ] || { say "  ${C_RED}Мастер не вернул корректный домен.${C_RESET}"; return 1; }
  DOMAIN="$fqdn"
  PANEL_URL="https://$fqdn"
  CLEAN_DOMAIN="$fqdn"
  LE_EMAIL="admin@$fqdn"
  AUTO_DOMAIN_USED=1
  say "  ${C_GREEN}$(printf "$(t domain_auto_ok)" "$fqdn")${C_RESET}"
}

check_domain_readiness() {
  local ready=1 resolved_ip public
  case "$CLEAN_DOMAIN" in
    localhost|'') return 0 ;;
  esac
  # В режиме node DOMAIN — это URL master-панели, а не домен этого сервера.
  # Автоматически выделять домен здесь нельзя.
  if [ "$MODE" = "node" ]; then
    if ! domain_resolves "$CLEAN_DOMAIN"; then
      say "  ${C_YELLOW}$(printf "$(t dns_fail)" "$CLEAN_DOMAIN")${C_RESET}"
    fi
    return 0
  fi
  resolved_ip="$(domain_ip "$CLEAN_DOMAIN")"
  if [ -z "$resolved_ip" ]; then
    say "  ${C_YELLOW}$(printf "$(t dns_fail)" "$CLEAN_DOMAIN")${C_RESET}"
    ready=0
  else
    public="$(public_ip)"
    if [ -n "$public" ] && [ "$resolved_ip" != "$public" ]; then
      say "  ${C_YELLOW}$(printf "$(t dns_wrong_ip)" "$CLEAN_DOMAIN" "$resolved_ip" "$public")${C_RESET}"
      ready=0
    else
      say "  ${C_GREEN}$(printf "$(t dns_ok)" "$CLEAN_DOMAIN")${C_RESET}"
    fi
  fi
  if ! ports_free; then
    say "  ${C_YELLOW}$(t domain_ports_busy)${C_RESET}"
    ready=0
  fi
  if [ "$ready" -eq 1 ]; then return 0; fi

  if [ "$DRY_RUN" -eq 1 ]; then
    say "  ${C_YELLOW}[dry-run] $(printf "$(t domain_choice)" "$CLEAN_DOMAIN")${C_RESET}"
    say "  ${C_YELLOW}[dry-run] $(printf "$(t domain_choice_auto)" "$XSS_PANEL_ZONE")${C_RESET}"
    AUTO_DOMAIN_PENDING=1
    return 0
  fi
  if [ "$YES" -eq 1 ] || [ "$XSS_AUTO_DOMAIN" -eq 1 ]; then
    AUTO_DOMAIN_PENDING=1
    say "  ${C_YELLOW}$(t domain_auto_pending)${C_RESET}"
    return 0
  fi
  say "  ${C_YELLOW}$(printf "$(t domain_choice)" "$CLEAN_DOMAIN")${C_RESET}"
  say "  $(printf "$(t domain_choice_own)")"
  say "  $(printf "$(t domain_choice_auto)" "$XSS_PANEL_ZONE")"
  local answer=""
  if [ -t 0 ]; then IFS= read -r answer || true; fi
  case "$answer" in
    2) AUTO_DOMAIN_PENDING=1 ;;
    *) say "  ${C_YELLOW}$(t dns_note) $CLEAN_DOMAIN $CLEAN_DOMAIN${C_RESET}" ;;
  esac
  return 0
}

NODE_ID="${NODE_ID:-node-$(hostname | tr -cd '[:alnum:]' | cut -c1-12)}"
AGENT_TOKEN="${AGENT_TOKEN:-}"

check_domain_readiness || exit 1

line
say "${C_BOLD}${C_CYAN}$(t summary)${C_RESET}"
say "  $(t mode):       ${C_BOLD}$MODE${C_RESET}"
if [ "$AUTO_DOMAIN_PENDING" -eq 1 ]; then
  say "  $(t domain):     ${C_BOLD}*.$XSS_PANEL_ZONE $(t domain_auto_pending)${C_RESET}"
else
  say "  $(t domain):     ${C_BOLD}$DOMAIN${C_RESET}"
fi
say "  $(t panel_url):  ${C_BOLD}$PANEL_URL${C_RESET}"
if [ "$MODE" = "node" ]; then say "  $(t node_id):    ${C_BOLD}$NODE_ID${C_RESET}"; fi
say "  $(t dry_run):    ${C_BOLD}$DRY_RUN${C_RESET}"
line

# ---------- проверка минимальных требований ----------
checkmsg() {
  if [ "${LANG_CODE:-}" = "en" ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi
}

check_requirements() {
  if [ "$SKIP_CHECKS" = "1" ]; then
    say "  ${C_YELLOW}$(checkmsg 'Проверка требований пропущена (--skip-checks).' 'Requirements check skipped (--skip-checks).')${C_RESET}"
    return 0
  fi

  local min_cores=2 min_mem=2048 min_disk=15 rec_mem=4096
  case "$MODE" in
    node|subscription) min_cores=1; min_mem=512; min_disk=5; rec_mem=1024 ;;
  esac

  local cores mem_mb disk_gb
  cores="$(nproc 2>/dev/null || echo 1)"
  mem_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)"
  disk_gb="$(df -PB1 "$PWD" 2>/dev/null | awk 'NR==2 {print int($4/1073741824)}')"
  disk_gb="${disk_gb:-0}"

  say "${C_BLUE}▸ $(checkmsg 'Проверка системных требований' 'Checking system requirements')${C_RESET}"
  say "  CPU: ${cores} $(checkmsg 'ядер' 'cores') (min ${min_cores})"
  say "  RAM: ${mem_mb} MB (min ${min_mem} MB, $(checkmsg 'рекомендуется' 'recommended') ${rec_mem} MB)"
  say "  $(checkmsg 'Свободно на диске' 'Free disk'): ${disk_gb} GB (min ${min_disk} GB)"

  local failed=0
  [ "$cores" -ge "$min_cores" ] || { say "  ${C_RED}$(checkmsg 'Недостаточно CPU.' 'Not enough CPU.') ${C_RESET}"; failed=1; }
  [ "$mem_mb" -ge "$min_mem" ] || { say "  ${C_RED}$(checkmsg 'Недостаточно RAM.' 'Not enough RAM.') ${C_RESET}"; failed=1; }
  [ "$disk_gb" -ge "$min_disk" ] || { say "  ${C_RED}$(checkmsg 'Недостаточно места на диске.' 'Not enough free disk space.') ${C_RESET}"; failed=1; }
  if [ "$mem_mb" -gt 0 ] && [ "$mem_mb" -lt "$rec_mem" ]; then
    say "  ${C_YELLOW}$(checkmsg 'Мало RAM: сборка образов может упасть. Рекомендуется' 'Low RAM: image builds may fail. Recommended') ${rec_mem} MB.${C_RESET}"
  fi

  if [ -r /etc/os-release ]; then
    local os_id os_version
    os_id="$(. /etc/os-release; printf '%s' "$ID")"
    os_version="$(. /etc/os-release; printf '%s' "$VERSION_ID")"
    case "$os_id" in
      ubuntu|debian) say "  OS: ${os_id} ${os_version}" ;;
      *) say "  ${C_YELLOW}$(checkmsg 'Непроверенная ОС' 'Untested OS'): ${os_id} ${os_version}. Ubuntu 22.04/24.04 или Debian 12.${C_RESET}" ;;
    esac
  fi
  case "$(uname -m)" in
    x86_64|aarch64|armv7l) ;;
    *) say "  ${C_YELLOW}$(checkmsg 'Непроверенная архитектура' 'Untested architecture'): $(uname -m)${C_RESET}" ;;
  esac

  if ! command -v docker >/dev/null 2>&1; then
    say "  ${C_YELLOW}$(checkmsg 'Docker не установлен — установщик поставит его.' 'Docker is missing — the installer will install it.')${C_RESET}"
  fi

  if [ "$failed" -eq 1 ] && [ "$DRY_RUN" -ne 1 ]; then
    say "  ${C_RED}$(checkmsg 'Минимальные требования не выполнены. Установка прервана.' 'Minimum requirements not met. Installation aborted.')${C_RESET}"
    say "  ${C_DIM}$(checkmsg 'Повторите с --skip-checks, если вы уверены.' 'Use --skip-checks if you know what you are doing.')${C_RESET}"
    exit 1
  fi
  line
}

check_requirements

if ! confirm "$(t proceed)"; then say "$(t cancelled)"; exit 0; fi

if [ "$AUTO_DOMAIN_PENDING" -eq 1 ] && [ "$DRY_RUN" -ne 1 ]; then
  allocate_panel_domain || exit 1
fi

# ---------- удалённая нода: онбординг по SSH ----------
# Режим node + --ssh-host означает «поставить агент не здесь, а на ноде».
# Вся логика — в scripts/add-node.sh; здесь только передача параметров.
if [ "$MODE" = "node" ] && [ -n "$SSH_HOST" ]; then
  INSTALLER_DIR=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    INSTALLER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  fi
  ADD_NODE="${INSTALLER_DIR:+$INSTALLER_DIR/scripts/add-node.sh}"
  if [ -z "$INSTALLER_DIR" ] || [ ! -f "$ADD_NODE" ]; then
    say "  ${C_RED}scripts/add-node.sh не найден.${C_RESET}"
    say "  ${C_DIM}Запустите установщик из клонированного репозитория:${C_RESET}"
    say "  ${C_DIM}git clone https://github.com/HakunaMaruna/XreyStudioServer.git && cd XreyStudioServer && ./install.sh --mode node --ssh-host $SSH_HOST${C_RESET}"
    exit 1
  fi
  ADD_NODE_ARGS=(--host "$SSH_HOST" --panel-url "$PANEL_URL" --user "${SSH_USER:-root}" --ssh-port "$SSH_PORT")
  [ -n "$NODE_ID_EXPLICIT" ] && ADD_NODE_ARGS+=(--node-id "$NODE_ID_EXPLICIT")
  [ -n "$AGENT_TOKEN" ] && ADD_NODE_ARGS+=(--token "$AGENT_TOKEN")
  [ "$DRY_RUN" -eq 1 ] && ADD_NODE_ARGS+=(--dry-run)
  run bash "$ADD_NODE" "${ADD_NODE_ARGS[@]}"
  exit $?
fi

SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi

# Агент нельзя ставить на тот же сервер, где стоит панель: это ломает изоляцию
# и Port 9090 конфликтует с control-стеком. Для локальной разработки есть
# ALLOW_PANEL_SELF_AGENT=true.
if [ "$MODE" = "node" ] && [ "${ALLOW_PANEL_SELF_AGENT:-}" != "true" ]; then
  PANEL_HOST="$(printf '%s' "$PANEL_URL" | sed -E 's|^https?://||; s|/.*$||; s|:[0-9]+$||')"
  LOCAL_IPS="$(hostname -I 2>/dev/null || true)"
  SELF=0
  case "$PANEL_HOST" in
    localhost|127.*|0.0.0.0|::1) SELF=1 ;;
  esac
  if $SUDO docker compose -f "${PWD}/docker-compose.control.yml" ps --status running --format '{{.Name}}' 2>/dev/null | grep -q '^xss-backend'; then SELF=1; fi
  if [ -n "$PANEL_HOST" ] && printf '%s' "$LOCAL_IPS" | grep -qw -- "$PANEL_HOST"; then SELF=1; fi
  if command -v getent >/dev/null 2>&1 && [ -n "$PANEL_HOST" ]; then
    for ip in $(getent ahostsv4 "$PANEL_HOST" 2>/dev/null | awk '{print $1}' | sort -u); do
      printf '%s' "$LOCAL_IPS" | grep -qw -- "$ip" && SELF=1
    done
  fi
  if [ "$SELF" -eq 1 ]; then
    say "  ${C_RED}Нельзя установить агента на сервер панели. Используйте отдельную ноду.${C_RESET}"
    say "  ${C_DIM}Для локальной разработки: ALLOW_PANEL_SELF_AGENT=true ./install.sh --mode node ...${C_RESET}"
    exit 1
  fi
fi

say "${C_BLUE}▸ $(t checking)${C_RESET}"
if ! command -v git >/dev/null 2>&1; then
  say "  ${C_RED}$(t git_required)${C_RESET}"; [ "$DRY_RUN" -eq 0 ] && exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  say "  ${C_YELLOW}$(t docker_installing)${C_RESET}"
  run_sh "curl -fsSL https://get.docker.com | sh"
fi
if ! $SUDO docker compose version >/dev/null 2>&1; then
  say "  ${C_RED}$(t compose_required)${C_RESET}"; [ "$DRY_RUN" -eq 0 ] && exit 1
fi
if command -v docker >/dev/null 2>&1; then say "  ${C_GREEN}✓ Docker $(docker --version | awk '{print $3}')${C_RESET}"; fi

DIR="${INSTALL_DIR:-$PWD}"
if [ ! -f "$DIR/docker-compose.yml" ]; then
  say "${C_BLUE}▸ $(printf "$(t cloning)" "$DIR")${C_RESET}"
  if ! run git clone --branch "$XSS_VERSION" --depth 1 https://github.com/HakunaMaruna/XreyStudioServer.git "$DIR"; then
    rm -rf "$DIR"
    say "  ${C_YELLOW}Релиз $XSS_VERSION не найден, пробуем main.${C_RESET}"
    run git clone --depth 1 https://github.com/HakunaMaruna/XreyStudioServer.git "$DIR"
  fi
else
  say "  ${C_GREEN}✓ $(t repo_present)${C_RESET}"
fi
cd "$DIR"
DIR="$(pwd)"

# SSH brute-force protection is installed by default on every role (panel,
# control, node, subscription). Opt out with --skip-ssh-hardening.
if [ "$XSS_SSH_HARDENING" -eq 1 ] && [ -f "$DIR/scripts/harden-ssh.sh" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    DRY_RUN=1 bash "$DIR/scripts/harden-ssh.sh" || true
  else
    say "${C_BLUE}▸ $(checkmsg 'Защита SSH от перебора' 'Hardening SSH')${C_RESET}"
    run $SUDO bash "$DIR/scripts/harden-ssh.sh" || say "  ${C_YELLOW}! $(checkmsg 'fail2ban не установлен — установите вручную' 'fail2ban was not installed — install it manually')${C_RESET}"
  fi
fi

if [ "$DRY_RUN" -eq 1 ]; then say "  ${C_YELLOW}[dry-run]${C_RESET} write .xss-mode"; else printf '%s\n' "$MODE" > .xss-mode; fi
if [ ! -f .env ]; then
  say "${C_BLUE}▸ $(t generating_env)${C_RESET}"
  run cp .env.example .env
  run chmod 600 .env
  JWT="$(openssl rand -hex 32)"; REFRESH="$(openssl rand -hex 32)"; ADMIN="$(openssl rand -hex 24)"
  AGENT="${AGENT_TOKEN:-$(openssl rand -hex 32)}"; ALERT="$(openssl rand -hex 24)"; POSTGRES="$(openssl rand -hex 16)"
  UPDATER="$(openssl rand -hex 24)"
  GRAFANA="$(openssl rand -hex 16)"
  if [ "$MODE" = "control" ]; then
    PDNS_KEY="$(openssl rand -hex 24)"; MASTER_KEY="$(openssl rand 32 | base64 -w0)"; STORE_TOKEN="$(openssl rand -hex 24)"
    set_env PANEL_MODE "control"
    say "  ${C_DIM}PDNS_API_KEY, PANEL_MASTER_KEY, STORE_ADMIN_TOKEN -> .env${C_RESET}"
    set_env STORE_ADMIN_TOKEN "$STORE_TOKEN"
  fi
  set_env JWT_SECRET "$JWT"
  set_env JWT_REFRESH_SECRET "$REFRESH"
  set_env ADMIN_PASSWORD "$ADMIN"
  set_env AGENT_SECRET "$AGENT"
  set_env AGENT_TOKEN "$AGENT"
  set_env ALERT_WEBHOOK_TOKEN "$ALERT"
  set_env UPDATER_TOKEN "$UPDATER"
  set_env POSTGRES_PASSWORD "$POSTGRES"
  set_env GRAFANA_PASSWORD "$GRAFANA"
  set_env DOMAIN "$DOMAIN"
  set_env PANEL_URL "$PANEL_URL"
  set_env CORS_ORIGIN "$PANEL_URL"
  set_env NODE_DOMAIN_SUFFIX "$DOMAIN"
  set_env LE_EMAIL "$LE_EMAIL"
  set_env NODE_ID "$NODE_ID"
  if [ "$MODE" = "control" ]; then
    set_env PDNS_API_KEY "$PDNS_KEY"
    set_env PANEL_MASTER_KEY "$MASTER_KEY"
    set_env NODE_DNS_ZONE "node.h2onetwork.pro"
    set_env PANEL_DNS_ZONE "panel.h2onetwork.pro"
    set_env NODE_DNS_TTL "60"
  fi
  ADMIN_PASSWORD="$ADMIN"; ADMIN_EMAIL="admin@${CLEAN_DOMAIN}"
  set_env ADMIN_EMAIL "$ADMIN_EMAIL"
else
  say "  ${C_YELLOW}! $(t env_present)${C_RESET}"
  ADMIN_PASSWORD="$(grep '^ADMIN_PASSWORD=' .env | cut -d= -f2 || true)"
  ADMIN_EMAIL="$(grep '^ADMIN_EMAIL=' .env | cut -d= -f2 || true)"
fi

# Existing installations upgraded in place must also get an updater token.
# Runs after .env generation: earlier it created a bare .env and skipped secret generation.
if ! grep -q '^UPDATER_TOKEN=' .env 2>/dev/null; then
  UPDATER="$(openssl rand -hex 24)"
  set_env UPDATER_TOKEN "$UPDATER"
fi
if [ "$MODE" != "node" ] && { ! grep -Eq '^GRAFANA_PASSWORD=.+' .env 2>/dev/null || grep -q '^GRAFANA_PASSWORD=change-me-grafana$' .env; }; then
  set_env GRAFANA_PASSWORD "$(openssl rand -hex 16)"
fi
[ "$DRY_RUN" -eq 1 ] || chmod 600 .env 2>/dev/null || true

# AmneziaWG kernel datapath is host-level; agent only writes persistent host config.
set_env AWG_MANAGED "false"
set_env AWG_CONFIG_PATH "/etc/amnezia/amneziawg/awg0.conf"
set_env AWG_INTERFACE "awg0"

# docker-compose.yml монтирует агенту только .agent.env, а не весь .env.
write_agent_env

# Optional host-level AmneziaWG watcher. Kernel module/tools are separate host packages;
# do not install manual tools only inside the agent container.
setup_amneziawg_host() {
  if [ "$MODE" != "node" ]; then return 0; fi
  if [ "$DRY_RUN" -eq 1 ]; then
    say "  ${C_YELLOW}[dry-run]${C_RESET} setup host AmneziaWG watcher"
    return 0
  fi
  $SUDO mkdir -p /etc/amnezia/amneziawg
  if command -v modprobe >/dev/null 2>&1; then
    if ! $SUDO modprobe amneziawg >/dev/null 2>&1; then
      say "  ${C_YELLOW}!${C_RESET} amneziawg kernel module not available; install amneziawg-linux-kernel-module for $(uname -r) on host"
    fi
  else
    say "  ${C_YELLOW}!${C_RESET} modprobe not found; load amneziawg on host manually"
  fi
  if ! command -v awg >/dev/null 2>&1 || ! command -v awg-quick >/dev/null 2>&1; then
    say "  ${C_YELLOW}!${C_RESET} awg/awg-quick not found on host; install amneziawg-tools on host, then systemctl restart awg0-watch.service"
    return 0
  fi
  if ! command -v ip >/dev/null 2>&1; then say "  ${C_YELLOW}!${C_RESET} ip not found; install iproute2 on host"; fi
  if ! command -v nft >/dev/null 2>&1; then say "  ${C_YELLOW}!${C_RESET} nft not found; install nftables on host"; fi
  if command -v sysctl >/dev/null 2>&1; then $SUDO sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true; fi
  if ! command -v systemctl >/dev/null 2>&1; then return 0; fi
  $SUDO install -m 0644 deploy/amneziawg/awg0.service /etc/systemd/system/awg0.service
  $SUDO install -m 0644 deploy/amneziawg/awg0-watch.service /etc/systemd/system/awg0-watch.service
  $SUDO install -m 0755 deploy/amneziawg/awg0-watch.sh /usr/local/bin/awg0-watch.sh
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable awg0.service >/dev/null 2>&1 || true
  $SUDO systemctl enable --now awg0-watch.service >/dev/null 2>&1 || say "  ${C_YELLOW}!${C_RESET} could not enable awg0-watch.service; check systemctl status awg0-watch.service"
}
setup_amneziawg_host

case "$DOMAIN" in
  localhost|http://localhost|https://localhost) SKIP_DNS=1 ;;
  *) SKIP_DNS=0 ;;
esac
if [ "$SKIP_DNS" -eq 0 ]; then
  say "${C_BLUE}▸ $(t checking_dns)${C_RESET}"
  if command -v getent >/dev/null 2>&1 && ! getent hosts "$DOMAIN" >/dev/null 2>&1; then
    say "  ${C_YELLOW}$(printf "$(t dns_fail)" "$DOMAIN")${C_RESET}"
  else
    say "  ${C_GREEN}$(printf "$(t dns_ok)" "$DOMAIN")${C_RESET}"
  fi
  say "  ${C_DIM}$(printf "$(t dns_note)" "$DOMAIN" "$DOMAIN")${C_RESET}"
fi

# A fresh Compose install has an empty database. SeedService queries the User table
# on bootstrap, so the schema must exist before the API starts.
init_schema() {
  if [ "$MODE" = "node" ] || [ "$MODE" = "subscription" ]; then return 0; fi
  local -a compose=(docker compose)
  if [ "$MODE" = "control" ]; then compose+=(-f docker-compose.control.yml); fi
  say "${C_BLUE}▸ $(checkmsg 'Инициализация схемы БД' 'Initializing database schema')${C_RESET}"
  run $SUDO "${compose[@]}" build backend
  run $SUDO "${compose[@]}" up -d postgres redis
  run $SUDO "${compose[@]}" run --rm backend npx prisma db push --skip-generate
}

init_schema

say "${C_BLUE}▸ $(t starting)${C_RESET}"
case "$MODE" in
  panel) run $SUDO docker compose up -d postgres redis backend caddy ;;
  # Only the agent: the default compose file has agent -> backend dependency,
  # which would build the whole panel on every node and can hang for minutes.
  node) run $SUDO docker compose -f docker-compose.node.yml up -d --build agent ;;
  subscription) run $SUDO docker compose up -d frontend caddy ;;
  all-in-one) run $SUDO docker compose up -d ;;
  control) run $SUDO docker compose -f docker-compose.control.yml up -d ;;
  *) say "Unknown mode: $MODE" >&2; exit 1 ;;
esac

# Терминальное меню доступно на хостах с панелью. На ноде и subscription
# backend/postgres нет, поэтому команда xss там не нужна.
if [ "$MODE" != "node" ] && [ "$MODE" != "subscription" ] && [ -f "$DIR/scripts/xss" ]; then
  XSS_BIN="${XSS_BIN:-/usr/local/bin/xss}"
  if [ -d "$(dirname "$XSS_BIN")" ]; then
    if run $SUDO ln -sfn "$DIR/scripts/xss" "$XSS_BIN"; then
      say "  ${C_GREEN}✓${C_RESET} CLI: ${C_BOLD}xss start${C_RESET}"
    else
      say "  ${C_YELLOW}!${C_RESET} не удалось создать $XSS_BIN; запустите: sudo ln -sfn $DIR/scripts/xss $XSS_BIN"
    fi
  fi
fi

line
say "${C_GREEN}${C_BOLD}$(t complete)${C_RESET}"
say ""
say "  ${C_BOLD}$(t panel_label):${C_RESET}    $PANEL_URL/login"
say "  ${C_BOLD}$(t docs_label):${C_RESET}     $PANEL_URL/docs"
say "  ${C_BOLD}$(t login_label):${C_RESET}    ${ADMIN_EMAIL:-admin@example.com}"
if [ "$DRY_RUN" -eq 0 ]; then
  printf '%s\n' "$ADMIN_PASSWORD" > install-credentials.txt
  chmod 600 install-credentials.txt
fi
if [ "$SHOW_PASSWORD" -eq 1 ]; then
  say "  ${C_BOLD}$(t password_label):${C_RESET} $ADMIN_PASSWORD"
else
  say "  ${C_BOLD}$(t password_label):${C_RESET} $(pwd)/install-credentials.txt (0600)"
fi
say ""
say "${C_DIM}$(t secure_note)${C_RESET}"
