# AmneziaWG (userspace sidecar)

**Статус:** восстановление Phase 2 плана `docs/sidecar-roadmap.md`. Панельная часть и агент-сайдкар реализованы; **бинарь `amneziawg-go` не входит в образ и не верифицирован в этой среде** — его нужно поставить/предоставить отдельно.

## Что реализовано

- Протокол `amneziawg` в whitelist `SUPPORTED_INBOUND_PROTOCOLS`.
- `DAEMON_PROTOCOLS = ['amneziawg']` в `config-generator.service.ts`: inbound **не** попадает в Xray/sing-box, отдельно формируется `dualConfig.amneziawg`.
- `buildAmnezia` генерирует server-side `.conf` (wg-quick формат) с AmneziaWG-параметрами `Jc, Jmin, Jmax, S1, S2, H1–H4`, `PrivateKey`, `ListenPort`, `Address`, `[Peer]`-секции из активных пользователей. Ключи пиров — детерминистичные `wgKeyPair(inbound.id, user.id, user.email)`.
- Билдер ссылки подписки `amnezia-wg://host:port?privatekey=…&peerkey=…&presharedkey=…&Jc=…#tag`.
- Рецепт `amneziawg` в `inbound-recipes.service.ts` (transport `udp`, port `51820`, генерация server-ключей, дефолтные AmneziaWG-параметры).
- Фронтенд: `amneziawg` в списке протоколов inbound-формы.
- Агент: `applyAmneziawgConfig` — пишет `.conf`, при `AMNEZIAWG_MANAGED=true` запускает `amneziawg-go` как дочерний процесс через шаблон `agent/src/sidecar.js`. Не ломает остальные движки.
- `agent/Dockerfile`: `ARG INCLUDE_AMNEZIAWG`, `AMNEZIAWG_BIN`, `AMNEZIAWG_CONFIG_PATH`, `AMNEZIAWG_SERVICE`, `AMNEZIAWG_IFACE`, `AMNEZIAWG_TOOLS_BIN`. Установка бинаря — best-effort, не валит сборку.
- Агент вызывает `amneziawg-quick up <conf>` (который сам стартует `amneziawg-go`, делает `awg setconf`, ставит IP, MTU 1420, link up); отключение — `amneziawg-quick down <conf>`. Ручной запуск `amneziawg-go` + `awg setconf` не используется.

## Верификация на тестовой ноде (2026-12-01, host 194.226.187.109)
- `amneziawg-go` собран из `github.com/amnezia-vpn/amneziawg-go/v3 v3.1.20261116` (Go 1.25, `golang:1.25-alpine`, `go install ...@v3.1.20261116`) → `amneziawg-go`.
- CLI: `amneziawg-go [-f/--foreground] INTERFACE-NAME`.
- `/dev/net/tun` на хосте есть (`crw-rw-rw- 1 root root 10,200`). Модуль ядра `amneziawg` **не** найден (`modprobe amneziawg` не найден); только `wireguard.ko`. Несмотря на сообщение бинаря про «kernel first class support», в контейнере без NET_ADMIN интерфейс не создать.
- `awg`/`amneziawg-quick` в PATH нет → нужен `amneziawg-tools`.

**Механика ПРОВЕРЕНА на тестовой ноде Москва-1 (194.226.187.109):**
- host: `amneziawg-quick up` поднимает `awg0`, `awg setconf`, IP 10.7.0.1/24, MTU 1420, `awg show` (jc=4/jmin=50/jmax=1000, port 51820).
- **ВНУТРИ контейнера моего агента** (`node:20-alpine`, `--cap-add=NET_ADMIN --device=/dev/net/tun`, бинари `amneziawg-go`+`awg`+`amneziawg-quick`+`iproute2`+`bash` внутри): `POST /config {amneziawg:{content}}` → `{"applied":true,"reloaded":true,"error":null}`; `awg show awg0` внутри контейнера → public key, port 51820, `jc=4/jmin=50/jmax=1000`; `ip addr show awg0` → 10.7.0.1/24; `.conf` записан в `/etc/amneziawg/awg0.conf`. (Проверено на минимальном тестовом образе моего агента, не на финальном `agent/Dockerfile`.)
- `amneziawg-go` — статический (Go); `amneziawg-tools` собирается под **musl/alpine** для alpine-агента.

**Осталось для production-ноды:** (1) добавить бинари `amneziawg-go` + `amneziawg-tools` + `bash` + `iproute2` в **официальный `agent/Dockerfile`** (`INCLUDE_AMNEZIAWG`, сейчас skeleton); (2) `cap_add:[NET_ADMIN]` + `devices:[/dev/net/tun]` на реальной `xrey-agent` (добавлено в `docker-compose.node.yml`, но не применено к prod); (3) `AMNEZIAWG_MANAGED=true`; (4) `amneziawg` inbound через панель. Своя формулировка «предлагаю» сейчас подтверждена, но production-образ на Москва-1 не пересобран.

## Чего НЕТ (нужно сделать отдельно / верифицировать)

- **Бинари `amneziawg-go` + `amneziawg-tools`.** `amneziawg-go` собирается из Go (проверено); `amneziawg-tools` собирается (`awg`, `amneziawg-quick`, проверено на host). В образе агента их нет; источник/сборка **внутри контейнера не верифицированы** end-to-end. Лицензия AmneziaWG — **GPL-2.0** (проверьте совместимость).
- **TUN-интерфейс.** userspace amneziawg-go требует `/dev/net/tun` и `cap_add: [NET_ADMIN]` в `docker-compose.node.yml`. Сейчас контейнер `Privileged=false, CapAdd=[], Devices=[]`. Без этого бинарь не поднимет интерфейс. Менять compose — осознанно (расширяет права ноды).
- **Клиентская `.conf` скачивание.** Ссылка `amnezia-wg://` добавлена; кнопка «скачать .conf» и полная клиентская конфигурация — отдельный шаг.
- **`?`-подсказки.** Требование пользователя: ручные поля должны иметь `?`. Для AmneziaWG-полей (`privateKey`, `presharedKey`, `Jc`, `Jmin`, `Jmax`, `S1`, `S2`, `H1–H4`, `listenAddr`, `subHost`, `vkHashes`…) добавить `HelpTip` и записи в `frontend/src/lib/docs-content.ts`. Этот шаг не сделан.
- **Полный тест end-to-end.** Не верифицировано на живой ноде (нет `amneziawg-go` + NET_ADMIN/TUN здесь).

## Параметры AmneziaWG

- `privateKey` — server X25519 (base64), генерируется рецептом.
- `presharedKey` — опциональный PSK.
- `amnezia.{Jc,Jmin,Jmax,S1,S2,H1,H2,H3,H4}` — обфускация, дефолты `Jc=4, Jmin=50, Jmax=1000, S1=0, S2=0, H1=1, H2=2, H3=3, H4=4`. Должны совпадать у сервера и клиентов.
- `listenPort` — UDP-порт, дефолт `51820`.
- `address` — `10.7.0.1/24` (сервер), пиры `10.7.0.x`.

## Связь с шаблоном сайдкара

Использует `agent/src/sidecar.js` (`startManaged`, `stopManaged`, `configHash`, …). См. `docs/sidecar-roadmap.md`.
