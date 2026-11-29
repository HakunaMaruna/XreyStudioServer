# Тарифы и покупка подписок (проект)

Статус: **предложение, не реализовано**. Документ описывает, как добавить публичную
витрину тарифов, покупку и личный кабинет клиента, опираясь на уже существующий код
панели и на платёжный шлюз **RollyPay** (СБП/карты/крипта, RUB↔USDT).

## 1. Что уже есть в панели

| Компонент | Где | Что умеет |
| --- | --- | --- |
| Тариф | `schema.prisma` → `SubscriptionPlan` | `name`, `price Decimal(10,2)`, `trafficGb`, `durationDays`, `enabled` |
| Платёж | `schema.prisma` → `Payment` | `userId` (обязателен), `planId?`, `amount`, `currency`, `status`, `provider`, `externalId` |
| Управление тарифами | `PaymentsService.plans/createPlan/updatePlan` | только ADMIN, под JWT |
| Оплата | `PaymentsService.create` | создаёт Stripe Checkout, возвращает `checkoutUrl` |
| Активация | `PaymentsService.markPaid` | `status=ACTIVE`, `trafficLimit=trafficGb`, `trafficUsed=0`, `expiresAt=now+durationDays` |
| Вебхук | `POST /payments/webhook` | публичный, проверка `Stripe-Signature` (HMAC), идемпотентно |
| Публичная страница | `/sub/[token]` | брендинг, QR, трафик, срок, приложения, форматы |
| Публичный вход | `/login` | лендинг с фичами, регистрации нет |
| Уведомления | `NotificationsService` | SMTP/Telegram/webhook; на проде SMTP не настроен, Telegram есть |
| Telegram-бот | `TelegramBotService` | `/start` выдаёт login-token (10 мин), `User.telegramId @unique` |
| Режимы | `control`/`tenant`, `Organization` | мультитенантность; `SubscriptionPlan` пока **глобальный** |

### Пробелы

1. Публичной витрины тарифов нет — все `/payments*` под ADMIN.
2. Публичной регистрации/аккаунта покупателя нет.
3. Stripe-checkout создаёт админ; публичного «купить» нет.
4. `Payment.userId` обязателен, а `amount` в `POST /payments` берётся **из тела** — для
   публичного флоу это дыра: цену обязан считать сервер из `plan.price`.
5. Нет продлений, промокодов, выбора валюты, провайдеров кроме Stripe.
6. Расхождение: `SubscriptionPlan.price` — `Decimal` в схеме, но `CreatePlanDto.price` —
   `@IsInt` (рубли без копеек). Для RUB нужно перейти на дробные значения.

## 2. Выбранное направление (по ответам владельца)

- **Витрина:** публичная страница `/pricing` на домене панели, брендинг из
  `SubscriptionPageSettings` (brand/logo/accent), карточки тарифов.
- **Регистрация:** неявная — аккаунт создаётся по email в момент оплаты; доступ к
  подписке — по ссылке `/sub/<token>` (токен уже есть у каждой записи `User`).
- **Кабинет:** отдельный изолированный `/account`.
- **Платёжный провайдер:** **RollyPay** (СБП, карты, крипта), первым; Stripe оставить как есть.

Почему именно так:

- публичные страницы и брендинг в проекте уже есть (`/docs`, `/sub/[token]`,
  `SubscriptionPageSettings`) — витрина переиспользует инфраструктуру, а не плодит её;
- неявная регистрация совместима с текущей моделью (`User.email @unique`,
  `passwordHash` может быть случайным — пароль в панели уже опционален), и не требует
  SMTP, которого на проде нет;
- изолированный `/account` дешевле и безопаснее, чем включать роль USER в 25 админских
  страниц панели;
- RollyPay закрывает российские способы оплаты (СБП/карты) и крипту одним API, что
  критично, если Stripe в регионе недоступен.

## 3. RollyPay: как это работает (по официальной документации)

Базовый URL: `https://rollypay.io`, API: `/api/v1`.

### 3.1 Аутентификация

Заголовки на каждом запросе:

```
X-API-Key: rpk_live_<...>
X-Nonce: <uuid, уникальный на запрос; повтор в течение 10 минут → 401>
```

`signing_secret` кассы используется **только** для проверки подписи вебхуков.

### 3.2 Создание платежа

`POST /api/v1/payments`

```json
{
  "amount": "299.00",
  "payment_currency": "RUB",
  "payment_method": "sbp",
  "order_id": "pay_<payment.id>",
  "description": "Подписка «Стандарт», 30 дней",
  "success_redirect_url": "https://<panel>/account?payment=success",
  "fail_redirect_url": "https://<panel>/account?payment=fail",
  "metadata": { "paymentId": "<payment.id>", "userId": "<user.id>" },
  "test": false
}
```

Ответ: `payment_id`, `order_id`, `status: "created"`, `pay_url`, `expires_at`.
Клиента перенаправляем на `pay_url`.

Замечания:

- `payment_method` — предпочтение, не запрет: форма сама предложит другой способ при отказе.
- `EUR` разрешён только для `intl_card`; иначе — `RUB`.
- `test: true` — прогон на той же кассе без денег (полезно для приёмки интеграции).

### 3.3 Вебхуки (обязательная часть)

RollyPay шлёт `POST` на `callback_url` кассы (задаётся в ЛК или `PUT /api/v1/terminals/{id}`).
Заголовки:

```
X-Signature: <HMAC-SHA256 hex>
X-Timestamp: <unix seconds>
X-Test-Mode: true (для тестовых)
```

Подпись считается от строки `timestamp + "." + body` ключом `signing_secret`.
Проверять обязательно, **по сырому телу** (raw body), до парсинга.

События: `payment.created`, `payment.paid`, `payment.underpaid` (status=`processing`),
`payment.canceled`, `payment.expired`, `payment.chargeback`, `payment.refunded`,
`refund_request.completed`, `payout.completed`.

Требования: ответить `2xx` за 10 сек; при неудаче 8 повторов (30с×2ⁿ). Статус может
меняться позже (поздняя оплата после `expired`, `refunded`/`chargeback` после `paid`) —
обработчик должен брать **последнее** событие по `payment_id` и быть идемпотентным.

### 3.4 Регулярные платежи (автопродление, опционально, позже)

`POST /api/v1/subscriptions` → клиент привязывает счёт в банке → сервер сам вызывает
`POST /api/v1/subscriptions/{id}/debits`. Расписания на стороне RollyPay нет — списания
инициирует наш планировщик. Отмена — `/stop`. Тестового режима у регулярных нет.

Защита клиента: за период можно списать не больше трёх цен, которые он видел при привязке
(месяц за 299 ₽ → максимум 897 ₽ за 30 дней). Заметная смена цены → новая подписка.

## 4. Архитектура решения

### 4.1 Модель данных (миграции с дефолтами, безопасно)

`SubscriptionPlan` дополнить:

| Поле | Тип | Смысл |
| --- | --- | --- |
| `description` | `String?` | подзаголовок карточки |
| `features` | `Json?` | список пунктов (галочки на витрине) |
| `currency` | `String @default("RUB")` | валюта цены |
| `sortOrder` | `Int @default(0)` | порядок на витрине |
| `highlight` | `Boolean @default(false)` | бейдж «Популярный» |
| `deviceLimit` | `Int @default(0)` | лимит устройств в тарифе (0 = безлимит) |
| `organizationId` | `String?` | если тарифы тенант-локальные (см. §6) |

`Payment` дополнить:

| Поле | Тип | Смысл |
| --- | --- | --- |
| `planSnapshot` | `Json?` | зафиксированные условия на момент покупки |
| `paidAt` | `DateTime?` | время фактической оплаты |
| `refundedAt` | `DateTime?` | время возврата |

`price` в схеме уже `Decimal(10,2)`; привести `CreatePlanDto.price`/`UpdatePlanDto.price`
к `@IsNumber({ maxDecimalPlaces: 2 })`.

### 4.2 Backend

Новый модуль `billing` (или расширение `payments`) с интерфейсом провайдера:

```
interface PaymentProvider {
  id: string;                                   // 'rollypay' | 'stripe'
  createCheckout(input: CheckoutInput): Promise<{ url: string; externalId: string }>;
  verifyWebhook(rawBody: Buffer, headers): boolean;
  parseWebhook(rawBody): { event: string; externalId: string; status: string; meta?: any };
}
```

Эндпоинты:

```
GET  /api/public/plans            # без JWT, throttle: список enabled-тарифов для витрины
POST /api/billing/checkout        # без JWT, throttle: { planId, email?, token? } → { url }
POST /api/billing/rollypay/webhook# без JWT: проверка X-Signature/X-Timestamp (raw body)
GET  /api/billing/my              # JWT/USER или по token: свои платежи и статус подписки
POST /api/billing/cancel          # опционально: отмена автопродления
```

Ключевые правила:

- **Цену считать на сервере** из `plan.price` (+ `currency`), `amount` из тела не принимать.
- `order_id` = `Payment.id` (uuid) — уникален и легко мапится обратно.
- По `payment.paid`: найти `Payment` по `externalId`/`order_id` → вызвать существующий
  `PaymentsService.markPaid(id)` → продление/активация уже реализованы.
- Идемпотентность: `Payment.status='paid'` → повторный колбэк ничего не делает.
- `payment.expired`/`canceled` → `Payment.status='failed'` (можно обновлять на поздний `paid`).
- `refunded`/`chargeback` → пометка платежа и, при необходимости, деактивация подписки
  (политику возврата задаёт владелец; по умолчанию — только запись в аудит).
- Rate-limit на `checkout` и на email-регистрацию (`@Throttle`, как на `/auth/login`).
- `success/fail_redirect_url` строить только из `PANEL_URL` (SSRF-safe).

### 4.3 Frontend

- `frontend/src/app/pricing/page.tsx` — публичная витрина: карточки из `/api/public/plans`,
  метрики «цена за 1 ГБ» и «цена за день», бейдж `highlight`, кнопка «Купить».
  Брендинг — из `SubscriptionPageSettings` (тот же контракт, что на `/sub/[token]`).
- `frontend/src/app/account/page.tsx` — кабинет: статус, трафик, срок, список платежей,
  «Продлить», ссылка `/sub/<token>`. Вход — по токену подписки или по email+magic-link.
- Блок «Продлить / сменить тариф» в `/sub/[token]/page.tsx` → ссылка на
  `/pricing?token=<token>`.
- `frontend/src/middleware.ts` — добавить `/pricing`, `/account` и `/api/public/*`
  в публичный whitelist (рядом с `/docs`), чтобы витрина работала и в decoy-режиме.
- i18n (RU/EN) для всех новых строк; новые поля тарифа — с подсказками `?`
  (`Field label hint`), как в остальных формах.

### 4.4 Переменные окружения

```
ROLLYPAY_API_KEY=rpk_live_...
ROLLYPAY_SIGNING_SECRET=...
ROLLYPAY_TERMINAL_ID=<uuid>
ROLLYPAY_BASE_URL=https://rollypay.io
ROLLYPAY_TEST=false
```

Секреты — через `${VAR:?}` в compose там, где обязательны для включённого провайдера;
провайдер выключен, если ключи пусты (как сейчас ведёт себя Stripe).

## 5. Потоки (как это увидит клиент)

**Новый клиент**

1. Открывает `/pricing`, сравнивает тарифы.
2. «Купить» → вводит email → `POST /api/billing/checkout`.
3. Сервер создаёт `User` (если нет), `Payment(pending, provider='rollypay')` и платёж
   в RollyPay; клиент уходит на `pay_url` (СБП/карта/крипта).
4. После оплаты RollyPay шлёт `payment.paid` → `markPaid` → подписка активна.
5. Клиент попадает на `/account`: видит срок, трафик и ссылку `/sub/<token>`.

**Действующий клиент**

1. На `/sub/<token>` (или `/account`) жмёт «Продлить».
2. `/pricing?token=<token>` → checkout; `User` уже существует.
3. После оплаты срок и трафик продлеваются тем же `markPaid`.

## 6. Решения, которые нужно подтвердить

1. **Глобальные тарифы или тенант-локальные?** Сейчас `SubscriptionPlan` без
   `organizationId`. Если тарифы общие для всех — витрина одна; если у каждого
   tenant-оператора свои — нужен `organizationId` и скоуп витрины (например,
   `/pricing?org=<slug>`).
2. **Валюта.** RollyPay ориентирован на RUB; оставить ли поле `currency`, или зафиксировать RUB?
3. **Рекуррент (автопродление).** В MVP — ручное продление; /дебиты RollyPay подключаем
   отдельным этапом, когда решим, кто планировщик списаний (панель) и как хранить
   `subscription_id`.
4. **Возвраты/чарджбеки.** Нужна ли авто-деактивация подписки при `refunded`/`chargeback`,
   или только запись в аудит и ручное решение.
5. **Email-доступ.** Если решим сделать вход по email, потребуется SMTP (сейчас не
   настроен) либо вход по токену подписки (проще, без почты).

## 7. Этапы внедрения

- **Этап 0.** Миграции полей тарифа/платежа, правки DTO, `price` → дробное. Страницы
  `/plans` и `/payments` — новые поля.
- **Этап 1.** `GET /api/public/plans`, `POST /api/billing/checkout`, провайдер `rollypay`
  (create + webhook), публичный whitelist в middleware, страница `/pricing`.
- **Этап 2.** `/account`, неявная регистрация по email, блок «Продлить» в `/sub/[token]`.
- **Этап 3.** Рекуррент RollyPay, промокоды, письма (при появлении SMTP),
  мульти-валютность, отчёты по выручке.

## 8. Безопасность и эксплуатация (чек-лист)

- Цена — только на сервере; `amount` из тела не принимать.
- Обязательная проверка `X-Signature` (HMAC-SHA256, `timestamp.body`) и окна по
  `X-Timestamp` (как в текущем Stripe-хуке) — до парсинга тела.
- Идемпотентность по `payment_id`/`Payment.id`; повторный `paid` не продлевает дважды.
- Rate-limit на `checkout` и регистрацию.
- `success/fail_redirect_url` — только из `PANEL_URL`, без внешних хостов.
- Аудит значимых операций (`Payment`, смена тарифа) — через существующий `AuditService`.
- Не хранить `signing_secret` в БД/логах; только env, `.env.example` — без значений.
- Учесть decoy-режим: витрина и кабинет доступны как `/docs`.
