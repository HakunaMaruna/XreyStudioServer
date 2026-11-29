# Кластер и высокая доступность

Статус: **Этап A реализован** (подготовка кода к N репликам). Этапы B/C — в плане.

Цель: управляющая (master/CONTROL) и tenant-панели не падают под нагрузкой; узкое место
(БД, планировщики, файлы, edge) не должно быть единой точкой отказа.

## 0. Что уже реализовано (Этап A)

- **Роли процесса** `PROCESS_ROLE=all|api|worker` (`common/cluster.service.ts`).
  Планировщики запускаются только не в `api`.
- **Распределённые аренды** `ClusterLockService` на таблице `ClusterLock`
  (compare-and-set по `expiresAt`): периодические задачи и сидеры выполняются **не более
  чем одним** процессом. Без session advisory-lock — Prisma пулит соединения.
- **Все планировщики под арендой**: `reports`, `health-checks`, `telemetry`,
  `cheburcheck`, `billing` (recurring). Сидеры: `geodata`, `user-groups`, bootstrap admin.
- **`panel-settings.json` → БД** (`PanelSettings`), с одноразовым импортом старого файла.
  Настройки видны всем репликам.
- **Батч-ingest трафика**: резолв пользователей одним запросом + `createMany` и групповые
  инкременты в транзакции (было N+1).
- **Overlay** `docker-compose.cluster.yml`: `backend-api` (N реплик) + `backend-worker` (1).
- **E2E** `test/cluster.e2e-pg-spec.ts`: аренда, «ровно один раз», настройки в БД.
- **In-memory состояние → Redis**: `SharedRedisService` (глобальный). Одноразовые nonce
  telegram-login, link-коды облака и anti-replay nonce удалённого помощника хранятся в
  Redis (общий state для всех реплик); без `REDIS_URL` — локальный fallback, одиночная
  установка работает как раньше (`shared-redis.service.spec.ts`).

Этап A завершён.

## 1. Что уже готово к кластеру

Хорошая новость: каркас уже почти stateless.

- **Postgres** — общий источник правды; один сервис в compose.
- **Redis** — уже используется для throttle (`RedisThrottlerStorage`) и deny-list
  access-токенов (`TokenRevocationService`), с деградацией в память.
- **`/api/health/live` и `/api/health/ready`** — готовые пробы для балансировщика.
- **JWT stateless** — сессии не привязаны к инстансу (кроме deny-list, он в Redis).
- **Webhook'и (Stripe/RollyPay)** идемпотентны — безопасны при повторе и на разных репликах.
- **Агенты** опрашиваются backend'ом по HTTP(S) с поддержкой jump-ноды — исходящие
  соединения, исходящий трафик легко балансируется.

## 2. Что мешает масштабированию (найдено в коде)

| # | Проблема | Где | Риск при N репликах |
| --- | --- | --- | --- |
| 1 | **Планировщики на `setInterval` в каждом инстансе** | `reports`, `health-checks`, `telemetry`, `cheburcheck`, `billing.runRecurring` | Задача выполняется N раз: дубли дайджестов, повторные списания, лишние probe |
| 2 | **`onModuleInit` сеет данные** | `geodata`, `user-groups`, `telemetry`, `seed.service` | Гонка при старте: дубли категорий, ошибки unique |
| 3 | **In-memory состояние** | `telegram-login` (nonce/привязки), `cloud.service` (link-коды), `remote-assist` (seen nonces), `agent-client` (ping-ошибки) | Не видно между репликами: nonce «не найден», логин «одноразовый» ломается |
| 4 | **Файловое состояние на локальном томе** | `SETTINGS_FILE`, иконки (`APP_UPLOAD_DIR`), `backups`, `snapshots`, `certs` | Файл, записанный на реплике A, не виден на B |
| 5 | **`prisma db push` при деплое** | debуют-практика в HANDOFF | Одновременный push с нескольких реплик — гонка схемы; в кластере нужен `migrate deploy` один раз |
| 6 | **Ingest трафика — цикл с поштучными запросами** | `traffic.service.report` (`for` + `findFirst`/`update` на запись) | N+1: под нагрузкой коллекторов упирается в БД |
| 7 | **Один Caddy** | `Caddyfile` | Точка отказа edge: упал Caddy — панель недоступна |
| 8 | **Нет пула соединений** | Prisma напрямую к Postgres | Каждая реплика держит свой пул; N реплик × pool → много коннектов |
| 9 | **PowerDNS на SQLite** | `powerdns` в compose | Не реплицируется; DNS — отдельная точка отказа |
| 10 | **Нет разделения ролей** | один процесс `backend` = и API, и планировщик, и воркер | Нельзя масштабировать API, не размножив планировщики |

## 3. Целевая архитектура (роли)

```
                    ┌───────────── edge (2+ узла) ─────────────┐
   Клиенты ───────► │  Caddy/LB + keepalived VIP (floating IP)  │
                    │  TLS, HTTP/3, health-checks на /ready     │
                    └───────────────┬──────────────────────────┘
                                    │
        ┌───────────────────────────┼───────────────────────────┐
        ▼                           ▼                           ▼
  api (N реплик)            worker (1, leader)           realtime (N)
  backend: HTTP только      backend: планировщики        WS/SSE, опрос агентов
  stateless, /ready         под advisory-lock             (при появлении)
        │                           │                            │
        └──────────────┬────────────┴────────────┬───────────────┘
                       ▼                         ▼
               Postgres (primary)          Redis (HA: sentinel/managed)
               + read replica               throttle, deny-list, locks, pub/sub
                       │
                       ▼
               Хранилище файлов: S3/совместимое (uploads, backups, snapshots)
```

### 3.1 Разделение ролей процесса

Один и тот же образ `backend`, но разные режимы через переменную `PROCESS_ROLE`:

- `PROCESS_ROLE=api` — только HTTP-контроллеры; планировщики выключены.
- `PROCESS_ROLE=worker` — планировщики под **advisory-lock**; HTTP можно выключить (кроме `/health`).
- `PROCESS_ROLE=all` — текущее поведение (default; self-hosted одиночная установка).

Это минимальная правка: планировщики уже изолированы в сервисах — достаточно гейта
`if (role !== 'api')` + лидер-лок.

### 3.2 Лидер-выборы и «ровно один раз»

- **Postgres advisory lock** (`pg_try_advisory_lock`) на каждый периодический job. Взявший
  лок — лидер; остальные пропускают тик. Это даёт «exactly one» без внешних зависимостей.
- Альтернатива/дополнение — Redis `SET key NX PX ttl` (lease) для задач, где Postgres-лок
  неудобен.
- `onModuleInit`-сидеры обернуть в тот же advisory-lock и `upsert` вместо `create`.

### 3.3 Общее состояние — в Redis

Перенести in-memory карты в Redis (с TTL):
- `telegram-login`: `usedNonces`, `pendingLogins`, `bindings`;
- `cloud.service`: `linkCodes` (одноразовые коды привязки);
- `remote-assist`: `seenNonces` (защита от повтора);
- `agent-client`: `lastPingError` — необязательно, но уберёт «мигание» логов между репликами.

Формат: `xss:tg:nonce:<n>`, `xss:cloud:link:<code>` и т.д. Redis уже есть.

### 3.4 Файлы → объектное хранилище

- Иконки приложений (`APP_UPLOAD_DIR`), `backups`, `snapshots` — в S3/R2 (у проекта уже
  есть `@aws-sdk/client-s3` и шифрованные бэкапы).
- `SETTINGS_FILE` (panel-settings.json) — **перенести в БД** (есть готовый паттерн
  `BillingSetting`/`DnsSetting` — key-value с шифрованием). Это уберёт последний важный
  локальный файл.
- Сертификаты (`letsencrypt`, `node_certs`) — оставить на выделенном worker-узле либо
  в S3 с монтированием, т.к. их читает только процесс, применяющий конфиги.

### 3.5 Данные

- **Postgres**: managed с репликацией или primary + hot standby (Patroni/ручной failover).
- **PgBouncer** перед Postgres (transaction pooling) + `connection_limit` в Prisma —
  иначе N реплик исчерпают коннекты.
- **Read replica** для тяжёлых чтений: отчёты, графики трафика, экспорт CSV.
- **Redis**: Sentinel (3 узла) или managed; при недоступности — деградация в память
  (уже реализована, но в кластере это означает потерю throttle/deny-list — допустимо кратко).

### 3.6 Edge

- ≥2 узла Caddy за общим VIP (keepalived) или облачный LB.
- `reverse_proxy` на **список** `api`-реплик с health-check по `/api/health/ready`.
- Caddy уже терминирует TLS; для REALITY-нод edge не меняется (там Xray).

### 3.7 DNS (PRO)

- PowerDNS на SQLite не годится для кластера. Варианты:
  - **PowerDNS с backend Postgres** (gsqlpgsql) + реплика;
  - либо managed DNS.
- Зона нод делится/берётся из общей БД.

### 3.8 Ingest трафика (устранение N+1)

- Батч-запись: собрать записи и писать `createMany`/`updateMany` группами, а не поштучно.
- Дедуп/буфер — Redis Stream или таблица-очередь; worker разгребает пачками.
- Тяжёлые агрегаты — на read replica.

## 4. Что вынести на отдельные серверы (ответ на вопрос)

| Компонент | Отдельный сервер? | Почему |
| --- | --- | --- |
| Postgres | **Да** (или managed) | Stateful, требует диска/бэкапов/реплик; не место рядом с API |
| Redis | **Да** (или managed, Sentinel) | Общий state для N реплик |
| API-реплики | **Да, 2+** | Горизонт. масштаб; за LB |
| Worker (планировщики) | **Да, 1** (active/passive) | «Ровно один раз», без дублей |
| Caddy/edge | **Да, 2** | Точка отказа; VIP/LB |
| PowerDNS | **Да** (PRO) | Отдельный сетевой сервис, порт 53 |
| Объектное хранилище | **Да** (S3/R2) | Общие файлы вместо локальных томов |
| Агенты | **Нет** (на нодах) | Уже так |
| Frontend | Да, N | Статика/SSR, stateless |

Минимум для отказоустойчивости без простоя: **2 edge + 2 api + 1 worker + managed PG + Redis**.

## 5. Поэтапный план

**Этап A — «безопасно к N репликам» (правки в коде, без смены инфраструктуры):**
1. `PROCESS_ROLE` (api/worker/all) + гейт планировщиков.
2. Advisory-lock на каждый периодический job и на сидеры.
3. In-memory карты → Redis.
4. `SETTINGS_FILE` → БД.
5. Батч-ingest трафика.
6. `prisma migrate deploy` (одноразовый job) вместо `db push` в рантайме.

**Этап B — инфраструктура:**
7. PgBouncer + read replica; Redis Sentinel.
8. 2 узла Caddy + VIP; health-checks на `/ready`.
9. S3 для uploads/backups/snapshots.
10. Разделение compose: `api`, `worker`, `edge`, `data`.

**Этап C — PRO-фичи кластера:**
11. UI управления кластером: список узлов, роли, статусы, лидер,健康, rebalance.
12. PowerDNS на Postgres (PRO DNS в кластере).
13. Автоматика: drain узла, rolling restart, проверка кворума.

### Реализовано из Этапа C

- **Страница `/cluster`** (PRO): роль процесса, инстанс, `Postgres`/`Redis`, таблица
  распределённых аренд (задача, владелец, занято/свободно, истекает). Backend
  `GET /api/cluster/status` (ADMIN, `modules/cluster`).

## 6. Кластер как PRO

- **Free**: одиночная установка (`PROCESS_ROLE=all`), локальный том, один Caddy.
- **PRO**: включаются роли `api`/`worker`, несколько edge, managed data, UI кластера.
- Гейтинг — через уже существующий `EntitlementService` (фича `CLUSTER`).

## 7. Риски и честные ограничения

- **Exactly-once** в распределённой системе строго не гарантируется; advisory-lock даёт
  «не более одного активного лидера», но при сетевом разделении возможен краткий двойной
  запуск. Для денежных задач (billing recurring) нужна идемпотентность по `Idempotency-Key`
  (уже есть в RollyPay) + проверка, что дебет ещё не создан.
- **Сессии в памяти** (если появятся) придётся вынести в Redis; сейчас JWT stateless — плюс.
- **Файлы** — самый частый источник «кластер сломался»; вынос в S3 обязателен до масштаба.
- **PowerDNS на SQLite** придётся мигрировать на Postgres для HA.
- Миграция БД в кластере — только `migrate deploy`, не `db push` (иначе гонка схемы).

## 8. Минимальный безопасный первый шаг

Сделать **Этап A** целиком — он не требует новых серверов и делает код корректным при
нескольких репликах. Затем поднять 2 api + 1 worker + PgBouncer на текущем сервере и
проверить, что планировщики не дублируются. Только после этого выносить данные на
отдельные серверы.
