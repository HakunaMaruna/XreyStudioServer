# Тарифы, оплата и личный кабинет

Продажа подписок через публичную витрину и платёжный шлюз **RollyPay** (СБП, карты,
крипта; выручка конвертируется в USDT). Тарифы **привязаны к организации**: каждый
тенант настраивает и продаёт свои.

## Что умеет

- Публичная витрина тарифов `/pricing` с ценой, ценой за ГБ и за день, списком пунктов
  и бейджем «Популярный».
- Разовая оплата и **автопродление** (привязка счёта клиента в банке, дебеты по расписанию
  панели).
- Автоматическая активация подписки по колбэку `payment.paid`.
- Личный кабинет `/account` по токену подписки: статус, срок, трафик, устройства,
  ссылка подписки, история платежей, состояние автопродления, отключение.
- Неявная регистрация: аккаунт создаётся по email в момент оплаты, пароль не нужен.

## Модель данных

- `SubscriptionPlan`: `name`, `description`, `price Decimal(12,2)`, `currency` (RUB),
  `trafficGb`, `durationDays`, `deviceLimit` (0 = безлимит), `features Json`,
  `highlight`, `sortOrder`, `enabled`, `organizationId`.
- `Payment`: `planId`, `planSnapshot Json`, `paidAt`, `refundedAt`, `externalId @unique`.
- `BillingSubscription`: привязка счёта клиента — `userId`, `planId`, `externalId`
  (id подписки RollyPay), `state`, `amount`, `periodDays`, `nextChargeAt`, `lastPaymentId`.

Миграции применяются `prisma db push` при деплое. Откат: `prisma/billing-down.sql`.

## API

```text
GET    /api/public/plans                 # витрина организации (org=<slug> или token=<токен>)
POST   /api/billing/checkout             # создать платёж/привязку; цену считает сервер
GET    /api/billing/my?token=            # данные кабинета по токену подписки
POST   /api/billing/cancel               # отключить автопродление
POST   /api/billing/rollypay/webhook     # колбэк RollyPay (X-Signature / X-Timestamp)
GET    /api/billing/subscriptions        # панель: автопродления клиентов (ADMIN/OPERATOR)
POST   /api/billing/recurring/run        # панель: запустить списания вручную (ADMIN)
GET    /api/billing/settings             # панель: ключи RollyPay (ADMIN, секреты write-only)
PATCH  /api/billing/settings             # панель: сохранить ключи RollyPay (ADMIN)
```

Публичные маршруты (`/api/public/plans`, `/api/billing/*`) не требуют JWT и защищены
throttle. Колбэк дополнительно проверяет подпись.

## Безопасность

- **Цену всегда считает сервер** из `plan.price`; из тела запроса сумма не принимается.
- Колбэк проверяет `X-Signature` (HMAC-SHA256 от `timestamp.body`, ключ —
  `ROLLYPAY_SIGNING_SECRET`) и окно `X-Timestamp` (±5 минут) до парсинга тела.
- Идемпотентность по `payment_id`/`Payment.id`: повторный `paid` не продлевает дважды.
- `success/fail_redirect_url` строятся только из `PANEL_URL`.
- Тарифы тенант-локальные: оператор видит только планы своей организации.
- `refunded`/`chargeback` фиксируются в аудите и **не отзывают** доступ автоматически.

## Переменные окружения

```
ROLLYPAY_API_KEY=rpk_live_...
ROLLYPAY_SIGNING_SECRET=...
ROLLYPAY_TERMINAL_ID=<uuid>
ROLLYPAY_BASE_URL=https://rollypay.io
ROLLYPAY_TEST=false
```

Ключи можно задать в `.env` **или** в панели: **Подписки → Настройки RollyPay**
(`GET/PATCH /api/billing/settings`, только ADMIN). Значения из панели хранятся
зашифрованными (`PANEL_MASTER_KEY`) и имеют приоритет над `.env`. Секреты
(`ROLLYPAY_API_KEY`, `ROLLYPAY_SIGNING_SECRET`) — write-only: панель показывает только
признак «настроено».

Провайдер выключен, пока `ROLLYPAY_API_KEY` пуст. Для проверки без денег —
`ROLLYPAY_TEST=true` (платежи создаются с `test: true`, тестовые колбэки принимаются).
В кассе RollyPay укажите `callback_url`:
`https://<домен>/api/billing/rollypay/webhook`.

## Автопродление (RollyPay recurring)

1. `POST /api/billing/checkout` с `mode: "recurring"` создаёт подписку RollyPay и
   возвращает `pay_url` для привязки счёта.
2. Клиент подтверждает привязку в банке; панель опрашивает статус (`/api/v1/subscriptions/{id}`).
3. Планировщик панели раз в 15 минут запускает `runRecurring()`: для каждой готовой
   подписки (`state: active`, `billing_status: enabled`) вызывает дебет (`Idempotency-Key`
   — из id подписки и даты).
4. Успешный дебет создаёт платёж RollyPay; колбэк `payment.paid` (без локального
   `order_id`) разрешается в подписку через `GET /api/v1/payments/{payment_id}`,
   затем подписка продлевается.

Расписания на стороне RollyPay нет — списания инициирует панель. Защита клиента RollyPay:
за период можно списать не больше трёх показанных цен; заметная смена цены требует
новой привязки.

## Ограничения

- Валюта фиксирована RUB.
- Возвраты/чарджбеки не гасят подписку автоматически.
- Вход в кабинет — только по токену подписки (без SMTP и magic-link).
