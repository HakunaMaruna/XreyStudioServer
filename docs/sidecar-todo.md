# Что осталось сделать позже (отложено)

**Статус:** Фазы 1 + 2 (AmneziaWG userspace) в коде + проверены на тест-ноде; Фаза 3 (NaiveProxy) scaffolding. **НЕ в prod, НЕ в `main`.**
**Ветки:** `feat/amneziawg-userspace-sidecar`, `fix/clear-update-notice` (Фаза 3 + доп). prod восстановлен `e8b9e0f`.
**Контекст:** `docs/sidecar-roadmap.md`, `docs/amneziawg.md`, `docs/naiveproxy` (если есть).

---

## Фаза 2 — AmneziaWG userspace: что осталось на prod
- [ ] **Push** ветку в `main` (сейчас НЕ запушено). 
- [ ] **Пересобрать prod-панель** `xss-backend` + `xss-frontend` + `xss-agent` с моим кодом. 
- [ ] **Пересобрать prod-агенты на ВСЕХ нодах** с `INCLUDE_AMNEZIAWG=1`; `cap_add:[NET_ADMIN]`; `devices:[/dev/net/tun]`; `AMNEZIAWG_MANAGED=true`; бинари `amneziawg-go`+`amneziawg-tools`(`awg`,`amneziawg-quick`)+`bash`+`iproute2`. 
  - **Польша `179.253.179.124`:** SSH root (есть доступ). 
  - **Польша-2 `94.249.180.252`:** **port 22 `Connection refused`** — нужен SSH. 
  - **Франкфурт `2.27.75.218`:** **без SSH** (`ECONNREFUSED`/`Permission denied`), `AGENT_TOKEN` неизвестен. 
  - **Москва-1 `194.226.187.109`:** SSH + тест; my agent image; не prod. 
- [ ] **`amneziawg` inbound через prod-панель (ADMIN)** + `POST /apply`. (Мои backend-изменения no-op пока нет inbound.)
- [ ] **Реальный AmneziaWG-клиент** через **панельный** inbound (не самодостаточный стенд, не прямой `POST /config`). 
- [ ] **`.conf` download кнопка** проверить (backend `GET /api/subscriptions/:token/amneziawg` + кнопка готовы). 
- [ ] **`?`-подсказки** `docs-content` проверить + `docs/amneziawg.md`. 
- [ ] **Лицензия AmneziaWG GPL-2.0** — подтвердить совместимость распространения бинарей. (Lucx-ui код НЕ копировался; PolyForm.)
- [ ] `docs/sidecar-roadmap.md` обновить статус после prod. 
- **НЕ делаем:** docker.sock; kernel-режим AmneziaWG в Docker; копирование Lucx-ui.

## Фаза 3 — NaiveProxy: что осталось (scaffolding готово, НЕ e2e)
- [ ] **`applyNaiveConfig` e2e** внутри agent-контейнера (`POST /config {naive}` → `caddy-naive run -c`, sidecar). 
- [ ] **`caddy-naive` в официальный `agent/Dockerfile`** (`INCLUDE_NAIVE`, `xcaddy --with github.com/caddyserver/forwardproxy`, `CADDY_NAIVE_BIN`). 
- [ ] **TLS:** реальный валидный сертификат + домен; **НЕ** `tls internal` в проде. 
- [ ] **Реальный naive-клиент** через туннель. 
- [ ] **`naive` inbound через prod-панель (ADMIN)** + prod rebuild + prod agent `NAIVE_MANAGED`. 
- [ ] `docs/naiveproxy.md` + `?`. 
- **Лицензии:** Caddy Apache 2.0 + `caddyserver/forwardproxy`; Lucx-ui PolyForm не копировать. 
- **Готово (проверено):** `caddy-naive` v2.11.9 собран; Caddyfile `validate` OK; backend `tsc` + тесты; scaffolding коммит `09b8da9`. **`applyNaiveConfig` добавлен в agent (node --check OK), НЕ e2e.**

## Фаза 4 — TUN-протоколы (qWDTT и др.) — НЕ начато
- [ ] `NET_ADMIN`+`/dev/net/tun` уже в `docker-compose.node.yml`. 
- [ ] **qWDTT** SpaceNeuroX-бинарь + `RouteThroughXray` (policy routing → Xray TUN `wdtt0`/`wdttraw0`). Проверить лицензию SpaceNeuroX + операционная нагрузка (VK-хеши). 
- [ ] Генерация конфига + `qwdtt://`, UI, docs. 
- **Изучено в Lucx-ui:** `internal/lucx/tunnel/qwdtt*.go` (принципы; код не копировать).

## Фаза 5 — Остальные протоколы (по запросу) — НЕ начато
OlcRTC, MTProto, Masque, TrustTunnel, Mieru, OpenFlux, AWG, CsQTT, MasterDNS. По одному, только при реальном спросе.

## Отдельно (не сделано)
- **Франкфурт `singbox=error`.** sing-box не нужен для Xray-only; `xray=running`+`ONLINE`. Точная причина не проверена (no SSH, `AGENT_TOKEN`, `/logs`). 
- prod: `git stash` + мои правки `/home/user1/xss`; `e8b9e0f`. 
- prod `block-ads` + `Блокировать рекламу` + `GeodataCategory category-geoblock-ru` отключены; merged `geosite.dat` только на Польша. 
- `Xray policy handshake 4→60` (мой sandbox main, НЕ prod). 
- Документировать лицензии в `NOTICE`. 
- `?`-подсказки полнота. 
- `applyNaiveConfig` `naiveStatus`. 

## Доступы (НЕ в git; не печатались)
- prod panel `user1@213.171.30.186` + sudo; prod DB. 
- SSH root: **Польша** `179.253.179.124`; **Москва-1** `194.226.187.109`; my `id_ed25519_xss`. 
- **Польша-2 `94.249.180.252` port 22 refused**; **Франкфурт no SSH**; **prod-ADMIN токен** — нужны. 

## НЕ делаем
docker.sock в агенте; kernel-режим AmneziaWG в Docker; копирование кода Lucx-ui (PolyForm); AGPL/GPL копирование; `xray run -test`-небезопасные конфиги. 
