// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useLang } from '../lib/i18n';
import { PRO_FEATURE_LABEL, type CloudFeature, usePro } from '../lib/use-pro';
import { Icon } from './icons';
import { Badge, Button, Card } from './ui';

/**
 * Full-section PRO gate. Renders a polished "PRO" screen when the feature is
 * not active; otherwise renders the children (the real page).
 *
 * `title`/`subtitle` describe the locked section so the screen reads naturally
 * in the context of the page it replaces.
 */
export function ProGate({
  feature,
  title,
  subtitle,
  children,
}: {
  feature: CloudFeature;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const { t, lang } = useLang();
  const pro = usePro();

  if (pro.loading) {
    return <Card className="py-16 text-center text-xs text-muted">{t.loading}</Card>;
  }
  if (pro.has(feature)) return <>{children}</>;

  const label = PRO_FEATURE_LABEL[feature][lang];
  const perks: Record<CloudFeature, { ru: string[]; en: string[] }> = {
    BILLING: {
      ru: ['Витрина и тарифы для клиентов', 'Оплата через RollyPay', 'Автопродление и отчёты'],
      en: ['Storefront and client plans', 'Payments via RollyPay', 'Auto-renewal and reports'],
    },
    DNS: {
      ru: ['Свой PowerDNS: зоны и записи', 'DNSSEC и метрики', 'TTL и NS-настройки'],
      en: ['Own PowerDNS: zones and records', 'DNSSEC and metrics', 'TTL and NS settings'],
    },
    DOMAINS: {
      ru: ['Авто-выдача доменов нодам', 'Сертификаты Let’s Encrypt', 'Привязка к нодам'],
      en: ['Automatic node domains', 'Let’s Encrypt certificates', 'Bind to nodes'],
    },
    ASSIST: {
      ru: ['Сессии с одобрением владельца', 'Чат поддержки', 'Безопасный доступ'],
      en: ['Owner-approved sessions', 'Support chat', 'Safe access'],
    },
    CLUSTER: {
      ru: ['Несколько реплик API', 'Выделенный worker и аренды задач', 'Отказоустойчивый edge'],
      en: ['Multiple API replicas', 'Dedicated worker and job leases', 'Fault-tolerant edge'],
    },
  };

  return (
    <div className="grid gap-5">
      <Card className="relative overflow-hidden p-0">
        <div
          className="pointer-events-none absolute inset-0 opacity-40"
          style={{ background: 'radial-gradient(circle at 20% 10%, var(--brand), transparent 55%), radial-gradient(circle at 90% 90%, #22d3ee, transparent 45%)' }}
        />
        <div className="relative flex flex-col items-center gap-4 px-6 py-12 text-center">
          <div className="grid h-14 w-14 place-items-center rounded-2xl border border-brand/40 bg-brand/15 text-brand shadow-lg">
            <Icon name="lock" size={26} />
          </div>
          <Badge tone="brand">{lang === 'ru' ? 'PRO' : 'PRO'}</Badge>
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-fg">{label}</h2>
            <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-muted">
              {lang === 'ru'
                ? `Раздел «${title}» входит в редакцию PRO. Активируйте его из облачного кабинета, чтобы продолжить.`
                : `“${title}” is part of the PRO edition. Activate it from your cloud account to continue.`}
            </p>
            {subtitle && <p className="mx-auto mt-1 max-w-md text-[11px] text-subtle">{subtitle}</p>}
          </div>
          <ul className="mt-1 grid gap-2 text-left sm:grid-cols-3">
            {perks[feature][lang].map((perk) => (
              <li key={perk} className="flex items-start gap-2 rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-xs text-muted">
                <Icon name="check" size={14} className="mt-0.5 shrink-0 text-success" /> {perk}
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <a href="/cloud/account"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-brand/40 bg-brand-soft px-4 py-2 text-xs font-medium text-brand transition hover:brightness-110">
              <Icon name="sparkles" size={14} /> {t.cloudActivatePro}
            </a>
            <a href="/cloud/account"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-line bg-surface-2 px-4 py-2 text-xs font-medium text-fg transition hover:border-brand/40">
              <Icon name="plus" size={14} /> {t.cloudTopUp}
            </a>
          </div>
          <p className="mt-1 text-[10px] text-subtle">
            {lang === 'ru'
              ? 'Функция останется недоступной до окончания срока; активируйте или продлите в кабинете.'
              : 'The feature stays locked until the end of the term; activate or extend it in your account.'}
          </p>
        </div>
      </Card>
    </div>
  );
}
