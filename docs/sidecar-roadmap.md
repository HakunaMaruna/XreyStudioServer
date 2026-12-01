# План: сайдкар-протоколы в агенте XreyStudioServer

**Дата:** 2026-12-01
**Статус:** черновик, ожидает согласования объёма
**Основание:** исследование Lucx-ui (`/tmp/opencode/luxc-ui`) + текущая архитектура агента

## 0. Цель

Добавить в панель поддержку протоколов, которых сейчас нет (AmneziaWG, NaiveProxy, qWDTT и др.), по модели **сайдкар-бинари, управляемых агентом как дочерние процессы** — так же, как Lucx-ui управляет своими ядрами. Не использовать Docker-сокет и отдельные контейнеры (это небезопасно и не нужно).

## 1. Текущее состояние (что уже работает)

- Агент (`agent/src/index.js`) запускает **Xray** и **sing-box** как дочерние процессы в managed-режиме (`startManagedXray`, `startManagedSingbox`, `reload*Service`, `apply*Config`).
- Панель пушит конфиг через `POST /config`; агент пишет файл, тестирует, перезапускает.
- Поддерживаемые протоколы: Xray (vless/vmess/trojan/ss/dokodemo/...) + sing-box (hysteria2/tuic/anytls/wireguard).
- AmneziaWG удалён полностью (коммит `e8b9e0f`); kernel-режим в Docker не работал.

## 2. Что показало исследование Lucx-ui

- Lucx-ui **не использует Docker-сокет и контейнеры** для протоколов. Он управляет ядрами как **процессами** через `Manager` (`internal/lucx/tunnel/manager.go`): `Instance{Core, Key, Enabled, ConfigText, Args, ExtraFiles, ProbePort, RunUid, RouteThroughXray}` + `Ensure`/`Reconcile`.
- Поддерживает ~30 протоколов: `amneziawg` (kernel + userspace), `naive`, `qwdtt`, `olcrtc`, `mtproto`, `tuic`, `masque`, `awg`, `mieru`, `trusttunnel`, `anytls`, `tproxy`, `cover`, `gateway`, `wgosocks` и др.
- **AmneziaWG**: два режима — `amneziawgkern` (ядро, требует модуль на хосте, IPv4-only) и `amneziawgnet` (встроенный `amneziawg-go` + gVisor, userspace, без модуля). В контейнере возможен только userspace.
- **qWDTT**: отдельный бинарь SpaceNeuroX (WG over VK TURN), CLI-only, state в `ConfigDir`, интеграция с Xray через policy routing (`RouteThroughXray` → TUN `wdtt0`/`wdttraw0` → Xray TUN inbound).
- **NaiveProxy**: Caddy с плагином naive, отдельный процесс с Caddyfile.
- Лицензия Lucx-ui — PolyForm Noncommercial: код копировать нельзя, только принципы (требование пользователя соблюдено).

## 3. Блокеры (проверено на живой ноде)

1. **Нет `NET_ADMIN` и `/dev/net/tun` в контейнере агента** (Privileged=false, CapAdd=[], Devices=[]). TUN-протоколы (qWDTT и др.) требуют `cap_add: [NET_ADMIN]` + `devices: [/dev/net/tun]` в compose.
2. **Бинари** — arch-specific, надо качать/собирать и класть в образ (раздувает образ).
3. **Лицензии** — GPL-2.0 (AmneziaWG), Apache 2.0 (Caddy/Naive), PolyForm (Lucx-ui — только принципы).
4. **Объём** — каждый протокол = бинарь + супервизия + генерация конфига + билдер ссылок + UI + docs.

## 4. План по фазам

### Фаза 1 — Шаблон сайдкара (1–2 дня, маленький безопасный шаг) ✅ ВЫПОЛНЕНО 2026-12-01
- Обобщить в `agent/src/index.js` ... → реализовано как отдельный модуль `agent/src/sidecar.js` (не трогая index.js, чтобы не рисковать).
- Добавлен реестр `SIDECARS = { xray, singbox }` + `sidecarSpec(name)`.
- Хелперы: `stopManaged`, `startManaged`, `reloadManaged`, `configHash`, `runCommand`, `run`.
- Добавлены тесты: `agent/src/sidecar.test.js` — 7 тестов, все проходят (`node --test`).
- Документация: `docs/sidecar-roadmap.md` (этот файл).

### Фаза 2 — AmneziaWG userspace (1–2 недели) ✅ ПРОВЕРЕНО END-TO-END (2026-12-01, тест-нода Москва-1)
**Сделано и проверено:**
- `amneziawg` в `SUPPORTED_INBOUND_PROTOCOLS`.
- `DAEMON_PROTOCOLS=['amneziawg']`, `buildAmnezia` (.conf wg-quick + Jc/Jmin/Jmax/S1/S2/H1–H4, `wgKeyPair`, `[Peer]`), `dualConfig.amneziawg`.
- Рецепт `amneziawg`, `amnezia-wg://` link, `amneziawg` во frontend PROTOCOLS. backend `tsc` + тесты зелёные.
- Агент `applyAmneziawgConfig` → `amneziawg-quick down` + `up`, `WG_QUICK_USERSPACE_IMPLEMENTATION`, не ломает остальные движки. `node --check` + `sidecar` тесты зелёные.
- `agent/Dockerfile` `ARG INCLUDE_AMNEZIAWG=1` собирает `amneziawg-go@v3.1.20261116` + `amneziawg-tools` (musl) + bash + iproute2. **`docker build` с `INCLUDE_AMNEZIAWG=1` прошёл на Москва-1.**
- `docker-compose.node.yml` `cap_add:[NET_ADMIN]`, `devices:[/dev/net/tun]`, `AMNEZIAWG_MANAGED`, `AMNEZIAWG_*`. **Применено на Москва-1.**
- **e2e внутри моего agent-контейнера:** `POST /config {amneziawg}` → `applied=true reloaded=true`; `awg show awg0` (jc=4/jmin=50/jmax=1000, port 51820); `awg0` 10.7.0.1/24. **Реальный клиент-контейнер:** `ping 10.7.0.1` 3/3, handshake, transfer. `docs/amneziawg.md`.
- Коммит `feat/amneziawg-userspace-sidecar` `4091cbb`.
**Осталось (не помечено как «на prod»):**
- **`amneziawg` inbound через панель** (нет prod-ADMIN; prod-панель не пересобрана с моим кодом; не пушнуто в main).
- `.conf` download кнопка + `?`-подсказки + `docs-content.ts`.
- Реальный пользовательский клиент через **панельный** inbound (я тестировал самодостаточный стенд + прямой POST /config).
- Лицензия **GPL-2.0** AmneziaWG.

### Фаза 3 — NaiveProxy (1 неделя)
- Caddy + naive-plugin как сайдкар + Caddyfile, генерируемый бэкендом.
- Билдер ссылок, UI, docs.

### Фаза 4 — TUN-протоколы (qWDTT и др.) (2–3 недели + compose)
- Изменение `docker-compose.node.yml`: `cap_add: [NET_ADMIN]`, `devices: [/dev/net/tun]`.
- SpaceNeuroX-бинарь + policy routing в Xray (`RouteThroughXray`).
- Генерация конфига, билдер ссылок, UI.
- Документация операционной нагрузки (VK-хеши и т.д.).

### Фаза 5 — Остальные протоколы (по запросу)
- OlcRTC, MTProto, Masque, TrustTunnel, Mieru, OpenFlux, AWG, CsQTT, MasterDNS — по одному, только при реальном спросе.

## 5. Приоритеты и риски

- **Приоритет:** шаблон (фаза 1) → AmneziaWG userspace (фаза 2) → Naive (фаза 3) → остальное по запросу.
- **Риски:** раздувание образа, GPL-совместимость, операционная нагрузка (VK-хеши), TUN-права.
- **Не делаем:** docker.sock в агенте, kernel-режим AmneziaWG в Docker, копирование кода Lucx-ui.

## 6. Что я делаю сейчас

Начинаю с **фазы 1** (шаблон сайдкара) — маленький безопасный шаг, не ломающий текущее поведение. Дам знать о результатах. Если хотите изменить приоритеты/объём — скажите до начала реализации.

## 7. Открытые вопросы

1. Нужен ли AmneziaWG в первую очередь, или сначала шаблон?
2. Готовы ли вы к изменению compose (cap_add NET_ADMIN) ради TUN-протоколов?
3. Какие протоколы реально нужны вашим пользователям (опрос/статистика)?
4. Лицензионные ограничения: GPL-2.0 AmneziaWG совместим с вашей моделью распространения?
 saved by agent on 2026-12-01
