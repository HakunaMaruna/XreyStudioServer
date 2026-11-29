# Cloud-аккаунты и редакция PRO (проект)

Статус: **в реализации (MVP)**. Облачный слой живёт на **master/control-панели**;
tenant-панель привязывается к нему и получает подписанный entitlement с офлайн-grace.

## Зачем

- **Free**: обычная self-hosted панель (ноды, подключения, пользователи, подписки,
  устройства, шаблоны, уведомления, плагины).
- **PRO** (по облачной подписке): раздел Биллинга, свой PowerDNS, авто-домены нод
  (выдача доменов и сертификатов), удалённый помощник.
- **Публикация плагинов** в каталог — бесплатно, но **требует облачного аккаунта**.

Два биллинга не смешиваются:

| Биллинг | Кто платит | Где | Модель |
| --- | --- | --- | --- |
| **tenant-billing** | клиент VPN платит владельцу панели | в tenant-панели | существующий `billing` (RollyPay) |
| **cloud-billing** | владелец панели платит нам за PRO | на master | новый `cloud` (RollyPay) |

## Модель данных (master)

```
CloudAccount      id, email, passwordHash, name, status, balance Decimal, createdAt, updatedAt
CloudLedger       id, accountId, delta Decimal, currency, reason, refId, balanceAfter, createdAt
CloudPayment      id, accountId, planId?, amount Decimal, currency, provider, status, externalId?, paidAt?, createdAt
CloudPlan         id, code, name, price Decimal, currency, durationDays, features Json, enabled, sortOrder
CloudEntitlement  id, accountId, feature, planId?, expiresAt, createdAt
CloudLink         id, accountId, installationId, panelUrl, label?, lastSeenAt, createdAt
CloudMessage      id, accountId, authorType(user|vendor), body, readAt?, createdAt
```

`CloudFeature`: `BILLING` | `DNS` | `DOMAINS` | `ASSIST`.

- Баланс-леджер: пополнения (`CloudPayment` paid) зачисляют на `balance`; покупка PRO
  списывает с баланса и создаёт/продлевает `CloudEntitlement`.
- `CloudLink` связывает аккаунт с конкретной установкой панели
  (`installationId` = telemetry installId или сгенерированный uuid).

## Аутентификация облака

- Отдельный JWT: issuer `xreystudio`, audience `xrey-cloud`, секрет
  `CLOUD_JWT_SECRET` (fallback на `JWT_SECRET`). Пароли — тем же `PasswordService`.
- Публичные маршруты `POST /api/cloud/auth/register`, `POST /api/cloud/auth/login`.
- Кабинет под `CloudAuthGuard` (`GET /api/cloud/me`, `/api/cloud/account` и т.д.).

## Привязка tenant → master (linking)

1. Пользователь на tenant жмёт «Вход/Регистрация» → открывается страница облака на
   master (`CLOUD_URL`) с параметром `link=<installationId>`.
2. После входа/регистрации master создаёт одноразовый `link code` (TTL 10 мин).
3. Tenant вызывает master `POST /api/cloud/link/claim` с кодом и своим `installationId`,
   получает **подписанный entitlement-токен** (фичи + срок, подпись HMAC секретом
   `CLOUD_JWT_SECRET`).
4. Tenant хранит токен локально и проверяет подпись; при недоступности master работает
   офлайн до `graceUntil` (по умолчанию 7 дней).

Пароль облака **никогда** не проходит через tenant.

## Гейтинг PRO на tenant

- `EntitlementService` (tenant): читает локальный entitlement; если облако не настроено
  (`CLOUD_URL` пуст) — **все фичи включены** (обратная совместимость с текущими
  self-hosted установками).
- Гейтятся: `BillingService` (раздел Биллинга), `DnsAdminService`/`ControlService`
  (DNS/домены), `RemoteAssistService` (уже есть `remoteAssistPlanRequired`).
- При отсутствии фичи API отвечает `402 Payment Required` с подсказкой включить PRO.

## API (master)

```text
POST   /api/cloud/auth/register            # email, password → токены
POST   /api/cloud/auth/login
GET    /api/cloud/me                        # профиль, баланс, entitlement'ы
GET    /api/cloud/account                   # баланс, леджер, привязки, PRO
GET    /api/cloud/plans                      # PRO-тарифы
POST   /api/cloud/checkout                   # пополнение баланса через RollyPay
POST   /api/cloud/purchase                   # купить PRO с баланса { feature | planId }
POST   /api/cloud/rollypay/webhook           # зачисление пополнений
GET    /api/cloud/messages                    # переписка с вендором
POST   /api/cloud/messages
POST   /api/cloud/link/claim                 # обмен link-кода на entitlement (API-token)
GET    /api/cloud/link/entitlement/:install   # выдать подписанный entitlement по привязке

# Master-панель (JWT ADMIN):
GET    /api/cloud/admin/accounts
POST   /api/cloud/admin/accounts/:id/grant     # выдать PRO { feature, days }
POST   /api/cloud/admin/accounts/:id/credit    # начислить баланс { amount }
POST   /api/cloud/admin/accounts/:id/status    # блокировка
```

## Frontend

- Публичные: `/cloud/login`, `/cloud/register`, `/cloud/account` (кабинет: баланс,
  операции, PRO, привязки, сообщения).
- Кнопка **«Вход/Регистрация»** на главной/логине tenant → `/cloud/login?link=…`.
- Master-панель: раздел **«Облачные пользователи»** (список, баланс, PRO, привязки,
  выдать/начислить/заблокировать).
- Гейтинг: разделы Биллинг/DNS/домены/помощник показывают «PRO» оверлей, если фича
  не активна.

## Безопасность

- Облачные пароли не идут через tenant; привязка по одноразовому коду.
- Вебхук RollyPay проверяет `X-Signature` (как в tenant-billing).
- Подписи entitlement — HMAC-SHA256, срок + grace.
- `CLOUD_ENFORCE=false` (по умолчанию) — гейтинг выключен, чтобы обновление не
  ломало существующие установки; включается на master отдельно.

## Этапы

1. **MVP (этот документ)**: модели, облачная аутентификация, баланс-леджер, PRO,
   привязка, master-вкладка «Облачные пользователи», кабинет с пополнением/покупкой,
   сообщения, гейтинг Billing/DNS/домены/помощник.
2. RollyPay для облачных пополнений (тот же клиент, отдельный webhook).
3. Плагины: публикация только при наличии облачного аккаунта.
