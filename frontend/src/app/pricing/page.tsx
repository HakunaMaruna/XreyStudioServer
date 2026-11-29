// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLang } from '../../lib/i18n';
import { APP_VERSION } from '../../lib/version';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, Card, Field, Modal } from '../../components/ui';

type Plan = {
  id: string;
  name: string;
  description: string | null;
  price: string;
  currency: string;
  trafficGb: number;
  durationDays: number;
  deviceLimit: number;
  features: string[];
  highlight: boolean;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || '';

function PricingClient() {
  const { t, lang, toggle: toggleLang } = useLang();
  const params = useSearchParams();
  const token = params.get('token') || '';
  const org = params.get('org') || '';

  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Plan | null>(null);
  const [email, setEmail] = useState('');
  const [mode, setMode] = useState<'oneoff' | 'recurring'>('oneoff');
  const [busy, setBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');

  useEffect(() => {
    const query = new URLSearchParams();
    if (token) query.set('token', token);
    else if (org) query.set('org', org);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    fetch(`${apiBase}/api/public/plans${suffix}`)
      .then((r) => { if (!r.ok) throw new Error('failed'); return r.json(); })
      .then((data) => setPlans(Array.isArray(data) ? data : []))
      .catch(() => setError(t.pricingNoPlans))
      .finally(() => setLoading(false));
  }, [token, org, t.pricingNoPlans]);

  const perks = (plan: Plan) => {
    const list = Array.isArray(plan.features) ? [...plan.features] : [];
    if (plan.trafficGb > 0) list.unshift(`${plan.trafficGb} ${lang === 'ru' ? 'ГБ трафика' : 'GB traffic'}`);
    list.push(`${plan.durationDays} ${lang === 'ru' ? 'дней' : 'days'}`);
    if (plan.deviceLimit > 0) list.push(`${plan.deviceLimit} ${lang === 'ru' ? 'устройств' : 'devices'}`);
    else list.push(lang === 'ru' ? 'Устройства без лимита' : 'Unlimited devices');
    return list;
  };

  const perGb = (plan: Plan) => (plan.trafficGb > 0 ? Number(plan.price) / plan.trafficGb : 0);
  const perDay = (plan: Plan) => (plan.durationDays > 0 ? Number(plan.price) / plan.durationDays : 0);
  const money = (value: number) => `${value.toFixed(2)} ₽`;

  const start = (plan: Plan) => {
    setSelected(plan);
    setMode('oneoff');
    setEmail('');
    setCheckoutError('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setCheckoutError('');
    try {
      const res = await fetch(`${apiBase}/api/billing/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planId: selected.id,
          mode,
          ...(token ? { token } : { email }),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || t.checkoutError);
      if (data.url) window.location.href = data.url;
      else setCheckoutError(t.checkoutError);
    } catch (err: any) {
      setCheckoutError(err.message || t.checkoutError);
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-lg text-white shadow-lg" style={{ background: 'linear-gradient(135deg, var(--brand), var(--brand)bb)' }}>
          <Icon name="zap" size={18} />
        </div>
        <div>
          <p className="text-base font-semibold text-fg">{t.pricingTitle}</p>
          <p className="text-[11px] text-subtle">{t.pricingSubtitle}</p>
        </div>
      </div>
      <button type="button" onClick={toggleLang}
        className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[11px] font-medium text-muted transition hover:text-fg">
        {lang.toUpperCase()}
      </button>
    </div>
  );

  const grid = useMemo(() => (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {plans.map((plan) => (
        <Card key={plan.id} className={`flex flex-col p-5 ${plan.highlight ? 'border-brand/50' : ''}`}>
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-fg">{plan.name}</p>
              {plan.description && <p className="mt-0.5 text-[11px] text-muted">{plan.description}</p>}
            </div>
            {plan.highlight && <Badge tone="brand">{t.pricingPopular}</Badge>}
          </div>
          <p className="text-2xl font-semibold text-fg tabular-nums">{money(Number(plan.price))}</p>
          <p className="mb-3 text-[11px] text-subtle">
            {plan.trafficGb > 0 && `${money(perGb(plan))} ${t.pricingPerGb}`}
            {plan.durationDays > 0 && ` · ${money(perDay(plan))} ${t.pricingPerDay}`}
          </p>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">{t.pricingFeatures}</p>
          <ul className="mb-4 flex-1 space-y-1.5">
            {perks(plan).map((item, index) => (
              <li key={index} className="flex items-start gap-2 text-xs text-muted">
                <Icon name="check" size={14} className="mt-0.5 shrink-0 text-success" /> {item}
              </li>
            ))}
          </ul>
          <Button variant="primary" className="w-full" onClick={() => start(plan)}>{t.pricingBuy}</Button>
        </Card>
      ))}
    </div>
  ), [plans, lang, t]);

  return (
    <main className="relative mx-auto max-w-5xl space-y-6 px-4 py-10 sm:px-6">
      {header}
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Card className="py-16 text-center text-xs text-muted">{t.loading}</Card>
      ) : !plans.length ? (
        <Card className="py-16 text-center text-sm text-subtle">{t.pricingNoPlans}</Card>
      ) : grid}
      <p className="pb-4 text-center text-[10px] text-subtle">© 2026 XreyStudio · v{APP_VERSION}</p>

      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.name || ''}
        subtitle={t.checkoutRecurring} icon={<Icon name="zap" size={16} />}
        footer={
          <>
            <Button onClick={() => setSelected(null)}>{t.cancel}</Button>
            <Button variant="primary" icon="check" form="checkout-form" loading={busy}>
              {mode === 'recurring' ? t.checkoutRecurring : t.checkoutContinue}
            </Button>
          </>
        }>
        <form id="checkout-form" onSubmit={submit} className="space-y-4">
          {checkoutError && <Alert>{checkoutError}</Alert>}
          {selected && (
            <p className="text-sm text-muted">
              {money(Number(selected.price))} · {selected.durationDays} {lang === 'ru' ? 'дн.' : 'd.'}
              {selected.trafficGb > 0 && ` · ${selected.trafficGb} ${lang === 'ru' ? 'ГБ' : 'GB'}`}
            </p>
          )}
          {!token && (
            <Field label={t.checkoutEmail} hint={t.checkoutEmailHint}>
              <input type="email" className="field" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </Field>
          )}
          <div className="space-y-2">
            <label className="flex items-start gap-2 rounded-lg border border-line bg-surface-2/50 p-3 text-xs text-muted">
              <input type="radio" checked={mode === 'oneoff'} onChange={() => setMode('oneoff')} className="mt-0.5" />
              <span><span className="font-medium text-fg">{t.pricingOneTime}</span></span>
            </label>
            <label className="flex items-start gap-2 rounded-lg border border-line bg-surface-2/50 p-3 text-xs text-muted">
              <input type="radio" checked={mode === 'recurring'} onChange={() => setMode('recurring')} className="mt-0.5" />
              <span>
                <span className="font-medium text-fg">{t.pricingAutoRenew}</span>
                <span className="mt-0.5 block">{t.pricingRecurringHint}</span>
              </span>
            </label>
          </div>
        </form>
      </Modal>
    </main>
  );
}

export default function PricingPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center p-6 text-xs text-subtle">…</main>}>
      <PricingClient />
    </Suspense>
  );
}
