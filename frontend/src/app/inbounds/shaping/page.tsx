// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useLang } from '../../../lib/i18n';
import { Badge, Card, PageHeader } from '../../../components/ui';

export default function ShapingPage() {
  const { lang } = useLang();
  const ru = lang === 'ru';

  return (
    <>
      <PageHeader
        eyebrow={ru ? 'Подключения' : 'Connections'}
        title={ru ? 'Шейпинг' : 'Shaping'}
        subtitle={ru ? 'Ручное и автоматическое управление скоростью интернет' : 'Manual and automatic internet speed management'}
        icon="gauge"
      />

      <div className="space-y-4">
        <Card className="p-4 sm:p-5">
          <div className="mb-3 flex items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">{ru ? 'Цель' : 'Goal'}</h2>
            <Badge tone="warning">{ru ? 'План' : 'Plan'}</Badge>
          </div>
          <p className="text-xs text-muted leading-relaxed">
            {ru
              ? 'Шейпинг позволяет ограничивать или динамически распределять скорость по пользователям, подключениям или нодам. Важно: Xray не имеет встроенного честного per-user bandwidth cap, поэтому реальная реализация должна опираться на агент/ОС или на прокси-слой, который умеет лимитировать трафик.'
              : 'Shaping limits or dynamically allocates speed per user, inbound, or node. Important: Xray has no built-in true per-user bandwidth cap, so a real implementation must rely on the agent/OS or a proxy layer that can rate-limit traffic.'}
          </p>
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-4 sm:p-5">
            <h3 className="mb-3 text-sm font-semibold text-fg">{ru ? 'Ручной шейпинг' : 'Manual shaping'}</h3>
            <ul className="space-y-2 text-xs text-muted">
              <li><span className="font-medium text-fg">1. {ru ? 'Лимиты в БД' : 'Limits in DB'}:</span> {ru ? 'поля `speedUpMbps/speedDownMbps` на User, Inbound или InboundClient (приоритет: client > user > inbound > node default).' : 'Add `speedUpMbps/speedDownMbps` to User, Inbound, or InboundClient (priority: client > user > inbound > node default).'}</li>
              <li><span className="font-medium text-fg">2. {ru ? 'Применение на ноде' : 'Apply on node'}:</span> {ru ? 'через агент: `tc`/HTB/FQ_CODEL для per-IP/per-port, или nftables `limit rate` для простых кейсов. Для реальности per-user в одном inbound сложнее — нужен учёт по IP/conntrack или лимит на уровне прокси.' : 'Via agent: `tc`/HTB/FQ_CODEL per IP/port, or nftables `limit rate` for simple cases. True per-user shaping inside one inbound is harder — needs IP/conntrack accounting or proxy-level limits.'}</li>
              <li><span className="font-medium text-fg">3. {ru ? 'UI' : 'UI'}:</span> {ru ? 'поля скорости в карточке пользователя/подключения, пресеты (1/5/10/50/100 Mbps, Unlimited), отображение текущего лимита в таблице.' : 'Speed fields in user/inbound cards, presets (1/5/10/50/100 Mbps, Unlimited), show current limit in table.'}</li>
              <li><span className="font-medium text-fg">4. {ru ? 'API' : 'API'}:</span> {ru ? '`PATCH /api/users/:id` и/или `/api/inbounds/:id` с валидацией, затем `applyConfig`/agent command на затронутые ноды.' : '`PATCH /api/users/:id` and/or `/api/inbounds/:id` with validation, then `applyConfig`/agent command to affected nodes.'}</li>
            </ul>
          </Card>

          <Card className="p-4 sm:p-5">
            <h3 className="mb-3 text-sm font-semibold text-fg">{ru ? 'Автоматический шейпинг' : 'Automatic shaping'}</h3>
            <ul className="space-y-2 text-xs text-muted">
              <li><span className="font-medium text-fg">1. {ru ? 'Метрики' : 'Metrics'}:</span> {ru ? 'использовать уже собираемые node metrics (CPU/RAM/net/conn) + traffic per user/inbound. Добавить пороги перегруза ноды.' : 'Use existing node metrics (CPU/RAM/net/conn) + traffic per user/inbound. Add node overload thresholds.'}</li>
              <li><span className="font-medium text-fg">2. {ru ? 'Политика' : 'Policy'}:</span> {ru ? 'режимы: `Fair` (делить поровну при перегрузе), `Priority` (тариф/группа), `Adaptive` (снижать тяжёлым пользователям при высокой загрузке ноды).' : 'Modes: `Fair` (split evenly on overload), `Priority` (plan/group), `Adaptive` (throttle heavy users when node load is high).'}</li>
              <li><span className="font-medium text-fg">3. {ru ? 'Исполнитель' : 'Executor'}:</span> {ru ? 'фоновый воркер раз в N секунд считает лимиты и отправляет агенту batch-команду. Нужен debounce, чтобы не применять конфиг слишком часто.' : 'Background worker every N seconds computes limits and sends batch command to agent. Needs debounce to avoid too frequent config applies.'}</li>
              <li><span className="font-medium text-fg">4. {ru ? 'Безопасность' : 'Safety'}:</span> {ru ? 'минимальный гарантированный лимит, потолок, dry-run режим, лог изменений, быстрый откат на `Unlimited`.' : 'Minimum guaranteed limit, ceiling, dry-run mode, change log, quick rollback to `Unlimited`.'}</li>
            </ul>
          </Card>
        </div>

        <Card className="p-4 sm:p-5">
          <h3 className="mb-3 text-sm font-semibold text-fg">{ru ? 'Реалистичный план внедрения' : 'Realistic implementation plan'}</h3>
          <div className="space-y-3 text-xs text-muted">
            <div className="rounded-lg border border-line bg-surface-2 p-3">
              <p className="font-medium text-fg mb-1">{ru ? 'Фаза 1 — MVP (ручной, на уровне ноды/подключения)' : 'Phase 1 — MVP (manual, node/inbound level)'}</p>
              <p>{ru ? 'Самый простой и надёжный старт: лимит скорости на весь inbound/порт на ноде через `tc` (HTB). Агент получает команду `set-shaping`. Это не per-user, но даёт быстрый практический контроль.' : 'Simplest reliable start: speed limit for an entire inbound/port on node via `tc` (HTB). Agent receives `set-shaping` command. Not per-user, but gives quick practical control.'}</p>
            </div>
            <div className="rounded-lg border border-line bg-surface-2 p-3">
              <p className="font-medium text-fg mb-1">{ru ? 'Фаза 2 — Per-user (по IP/device/conntrack)' : 'Phase 2 — Per-user (by IP/device/conntrack)'}</p>
              <p>{ru ? 'Агент сопоставляет IP/connmark пользователя с лимитом. Работает лучше, когда у пользователя стабильный IP/device mapping. Нужна аккуратная интеграция с Xray stats/conntrack, иначе будут ложные лимиты.' : 'Agent maps user IP/connmark to limit. Works better with stable IP/device mapping. Needs careful integration with Xray stats/conntrack, otherwise false limits.'}</p>
            </div>
            <div className="rounded-lg border border-line bg-surface-2 p-3">
              <p className="font-medium text-fg mb-1">{ru ? 'Фаза 3 — Автоматический' : 'Phase 3 — Automatic'}</p>
              <p>{ru ? 'Воркер оценивает загрузку ноды и top-пользователей по трафику. При перегрузе включает Fair/Adaptive политику, при нормализации снимает ограничения. Все изменения аудируются.' : 'Worker evaluates node load and top users by traffic. On overload enables Fair/Adaptive policy, on normal load removes limits. All changes audited.'}</p>
            </div>
          </div>
        </Card>

        <Card className="p-4 sm:p-5">
          <h3 className="mb-3 text-sm font-semibold text-fg">{ru ? 'Что нужно учесть' : 'Considerations'}</h3>
          <ul className="space-y-1.5 text-xs text-muted">
            <li>• {ru ? 'Xray `policy.levels.downlinkOnly/uplinkOnly` — это буферы, не лимит скорости.' : 'Xray `policy.levels.downlinkOnly/uplinkOnly` are buffers, not speed limits.'}</li>
            <li>• {ru ? 'Для цепочек шейпинг лучше применять на entry/exit осознанно, иначе можно задушить relay.' : 'For chains, apply shaping on entry/exit deliberately, otherwise relay can be throttled accidentally.'}</li>
            <li>• {ru ? 'Нужен fallback: если агент не применил tc-правило, не считать лимит активным.' : 'Need fallback: if agent failed to apply tc rule, do not treat limit as active.'}</li>
            <li>• {ru ? 'IPv6, несколько IP на устройство, NAT/CGNAT усложняют per-user shaping.' : 'IPv6, multiple IPs per device, NAT/CGNAT complicate per-user shaping.'}</li>
          </ul>
        </Card>
      </div>
    </>
  );
}
