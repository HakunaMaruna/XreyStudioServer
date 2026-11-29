// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLang } from '../../lib/i18n';
import { APP_VERSION } from '../../lib/version';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, Card, Field, SectionTitle, formatBytes } from '../../components/ui';

type BillingPayment = {
  id: string;
  amount: string;
  currency: string;
  status: string;
  provider: string;
  createdAt: string;
  paidAt: string | null;
  plan: { name: string } | null;
};
type BillingSubscription = {
  id: string;
  state: string;
  amount: string;
  currency: string;
  nextChargeAt: string | null;
  plan: { name: string } | null;
} | null;
type Billing = {
  user: {
    email: string;
    status: string;
    trafficLimit: string | number;
    trafficUsed: string | number;
    deviceLimit: number;
    expiresAt: string | null;
    subscriptionToken: string;
  };
  payments: BillingPayment[];
  subscription: BillingSubscription;
};

const apiBase = process.env.NEXT_PUBLIC_API_URL || '';

function AccountClient() {
  const { t, lang, toggle: toggleLang } = useLang();
  const params = useSearchParams();
  const paymentFlag = params.get('payment');
  const [token, setToken] = useState(params.get('token') || '');
  const [input, setInput] = useState('');
  const [data, setData] = useState<Billing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (value: string) => {
    if (!value) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${apiBase}/api/billing/my?token=${encodeURIComponent(value)}`);
      if (!res.ok) throw new Error(t.accountNoToken);
      setData(await res.json());
    } catch (err: any) {
      setError(err.message || t.accountNoToken);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [t.accountNoToken]);

  useEffect(() => { load(token); }, [token, load]);

  const cancelRenew = async () => {
    setBusy(true);
    try {
      await fetch(`${apiBase}/api/billing/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      await load(token);
    } finally {
      setBusy(false);
    }
  };

  const statusTone = (status: string) => (status === 'active' ? 'success' : status === 'paid' ? 'success' : status === 'pending' ? 'warning' : 'danger');

  if (!data) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4 py-10">
        <div className="flex items-center justify-between">
          <p className="text-lg font-semibold text-fg">{t.accountTitle}</p>
          <button type="button" onClick={toggleLang} className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[11px] font-medium text-muted hover:text-fg">{lang.toUpperCase()}</button>
        </div>
        <Card className="space-y-3">
          <p className="text-xs text-muted">{t.accountNoToken}</p>
          <Field label={t.accountTokenLabel}>
            <input className="field font-mono" value={input} onChange={(e) => setInput(e.target.value)} />
          </Field>
          <Button variant="primary" className="w-full" loading={loading}
            disabled={!input.trim()} onClick={() => setToken(input.trim())}>{t.accountOpen}</Button>
          {error && <Alert>{error}</Alert>}
        </Card>
        <p className="text-center text-[10px] text-subtle">© 2026 XreyStudio · v{APP_VERSION}</p>
      </main>
    );
  }

  const { user, payments, subscription } = data;
  const subUrl = `${apiBase}/sub/${user.subscriptionToken}`;
  const limit = Number(user.trafficLimit || 0);
  const used = Number(user.trafficUsed || 0);

  return (
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-base font-semibold text-fg">{t.accountTitle}</p>
          <p className="text-[11px] text-subtle">{user.email}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={toggleLang} className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[11px] font-medium text-muted hover:text-fg">{lang.toUpperCase()}</button>
          <Badge tone={statusTone(user.status)} dot>{user.status}</Badge>
        </div>
      </div>

      {paymentFlag === 'success' && <Alert tone="success">{t.accountPaymentSuccess}</Alert>}
      {paymentFlag === 'fail' && <Alert>{t.accountPaymentFail}</Alert>}

      <Card className="grid gap-4 p-5 sm:grid-cols-3">
        <div>
          <p className="text-[11px] text-subtle">{t.accountExpires}</p>
          <p className="mt-1 text-sm font-medium text-fg">{user.expiresAt ? new Date(user.expiresAt).toLocaleDateString() : '—'}</p>
        </div>
        <div>
          <p className="text-[11px] text-subtle">{t.accountTraffic}</p>
          <p className="mt-1 text-sm font-medium text-fg tabular-nums">{formatBytes(used)} <span className="text-subtle">/ {limit ? formatBytes(limit) : '∞'}</span></p>
        </div>
        <div>
          <p className="text-[11px] text-subtle">{t.accountDevices}</p>
          <p className="mt-1 text-sm font-medium text-fg tabular-nums">{user.deviceLimit > 0 ? user.deviceLimit : '∞'}</p>
        </div>
      </Card>

      <Card className="space-y-3">
        <SectionTitle title={t.accountSubscriptionLink} />
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 p-2">
          <code className="mono min-w-0 flex-1 truncate text-[11px] text-muted">{subUrl}</code>
          <Button size="sm" icon="copy" onClick={() => navigator.clipboard.writeText(subUrl).catch(() => undefined)}>{t.copy}</Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button icon="zap" onClick={() => { window.location.href = `/pricing?token=${user.subscriptionToken}`; }}>{t.accountRenew}</Button>
        </div>
      </Card>

      {subscription && (
        <Card className="space-y-3">
          <SectionTitle title={t.accountAutoRenew} />
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <span>{t.accountAutoRenew}: <span className="font-medium text-fg">{subscription.state === 'active' ? t.accountAutoRenewOn : subscription.state}</span></span>
            {subscription.nextChargeAt && <span>{t.accountNextCharge}: {new Date(subscription.nextChargeAt).toLocaleDateString()}</span>}
            {subscription.amount && <span className="tabular-nums">{Number(subscription.amount).toFixed(2)} ₽</span>}
          </div>
          <Button variant="danger" icon="power" loading={busy} onClick={cancelRenew}>{t.accountCancelRenew}</Button>
        </Card>
      )}

      <Card>
        <SectionTitle title={t.accountPayments} />
        {payments.length === 0 ? (
          <p className="py-6 text-center text-xs text-subtle">{t.accountNoPayments}</p>
        ) : (
          <div className="space-y-2">
            {payments.map((payment) => (
              <div key={payment.id} className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/50 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-fg">{payment.plan?.name || payment.provider}</p>
                  <p className="text-[10px] text-subtle">{new Date(payment.paidAt || payment.createdAt).toLocaleString()}</p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-fg tabular-nums">{Number(payment.amount).toFixed(2)} {payment.currency}</span>
                  <Badge tone={statusTone(payment.status)} dot>{payment.status}</Badge>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <p className="pb-4 text-center text-[10px] text-subtle">© 2026 XreyStudio · v{APP_VERSION}</p>
    </main>
  );
}

export default function AccountPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center p-6 text-xs text-subtle">…</main>}>
      <AccountClient />
    </Suspense>
  );
}
