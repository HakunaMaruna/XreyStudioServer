// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLang } from '../../../lib/i18n';
import { APP_VERSION } from '../../../lib/version';
import { cloudApi, clearCloudToken, isCloudLoggedIn } from '../../../lib/cloud-api';
import { Icon } from '../../../components/icons';
import { Alert, Badge, Button, Card, Field, SectionTitle } from '../../../components/ui';

type Feature = { feature: string; active: boolean; until: string | null };
type CloudMe = {
  account: { id: string; email: string; name: string | null; status: string; balance: string };
  features: Feature[];
  links: Array<{ id: string; installationId: string; panelUrl: string | null }>;
  payments: Array<{ id: string; amount: string; currency: string; status: string; createdAt: string }>;
  enforce: boolean;
};
type Message = { id: string; authorType: string; body: string; createdAt: string };
type Plan = { id: string; code: string; name: string; price: string; currency: string; durationDays: number; features: string[] | null };

const FEATURE_LABEL: Record<string, { ru: string; en: string }> = {
  BILLING: { ru: 'Биллинг и тарифы', en: 'Billing & plans' },
  DNS: { ru: 'Свой DNS-сервер (PowerDNS)', en: 'Own DNS server (PowerDNS)' },
  DOMAINS: { ru: 'Авто-домены нод', en: 'Node auto-domains' },
  ASSIST: { ru: 'Удалённый помощник', en: 'Remote assistant' },
  CLUSTER: { ru: 'Кластер и HA', en: 'Cluster & HA' },
};

function CloudAccountClient() {
  const { t, lang, toggle: toggleLang } = useLang();
  const router = useRouter();
  const [me, setMe] = useState<CloudMe | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [amount, setAmount] = useState('500');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [account, msgs, planList] = await Promise.all([
        cloudApi.get<CloudMe>('/api/cloud/me'),
        cloudApi.get<Message[]>('/api/cloud/messages'),
        cloudApi.get<Plan[]>('/api/cloud/plans'),
      ]);
      setMe(account);
      setMessages(Array.isArray(msgs) ? msgs : []);
      setPlans(Array.isArray(planList) ? planList : []);
    } catch (e: any) {
      if (e.status === 401) { clearCloudToken(); router.push('/cloud/login'); return; }
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (!isCloudLoggedIn()) { router.push('/cloud/login'); return; }
    load();
  }, [load, router]);

  const topUp = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await cloudApi.post('/api/cloud/checkout', { amount: Number(amount) });
      if (res.url) window.location.href = res.url;
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const buy = async (plan: Plan) => {
    setBusy(true);
    setError('');
    try {
      setMe(await cloudApi.post('/api/cloud/purchase', { planId: plan.id }));
      setNotice(t.saved);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!message.trim()) return;
    setBusy(true);
    try {
      const created = await cloudApi.post('/api/cloud/messages', { body: message });
      setMessages((prev) => [...prev, created]);
      setMessage('');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const logout = () => {
    clearCloudToken();
    router.push('/cloud/login');
  };

  if (loading || !me) {
    return <main className="grid min-h-screen place-items-center p-6 text-xs text-muted">{t.loading}</main>;
  }

  return (
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-base font-semibold text-fg">XreyStudio Cloud</p>
          <p className="text-[11px] text-subtle">{me.account.email}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={toggleLang} className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[11px] font-medium text-muted hover:text-fg">{lang.toUpperCase()}</button>
          <Button size="sm" onClick={logout} icon="logout">{t.logout}</Button>
        </div>
      </div>

      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}

      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] text-subtle">{t.cloudBalance}</p>
            <p className="mt-1 text-2xl font-semibold text-fg tabular-nums">{Number(me.account.balance).toFixed(2)} ₽</p>
          </div>
          <Badge tone={me.account.status === 'ACTIVE' ? 'success' : 'danger'} dot>{me.account.status}</Badge>
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <Field label={t.cloudTopUp}>
            <input type="number" min={1} className="field w-40" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Button variant="primary" icon="plus" loading={busy} onClick={topUp}>{t.cloudTopUp}</Button>
        </div>
      </Card>

      <Card>
        <SectionTitle title={t.cloudFeatures} subtitle={t.cloudFeaturesSubtitle} />
        <div className="space-y-2">
          {me.features.map((feature) => (
            <div key={feature.feature} className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/50 px-3 py-2">
              <div className="flex items-center gap-2">
                <Icon name={feature.active ? 'checkCircle' : 'lock'} size={15} className={feature.active ? 'text-success' : 'text-subtle'} />
                <span className="text-xs text-fg">{FEATURE_LABEL[feature.feature]?.[lang] || feature.feature}</span>
              </div>
              <div className="flex items-center gap-2">
                {feature.until && <span className="text-[10px] text-subtle">{new Date(feature.until).toLocaleDateString()}</span>}
                <Badge tone={feature.active ? 'success' : 'neutral'} dot>{feature.active ? t.cloudActive : t.cloudInactive}</Badge>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <SectionTitle title={t.cloudPlans} subtitle={t.cloudPlansSubtitle} />
        {plans.length === 0 ? (
          <p className="py-6 text-center text-xs text-subtle">{t.pricingNoPlans}</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {plans.map((plan) => (
              <div key={plan.id} className="rounded-lg border border-line bg-surface-2/50 p-3">
                <p className="text-sm font-semibold text-fg">{plan.name}</p>
                <p className="mt-1 text-lg font-semibold text-fg tabular-nums">{Number(plan.price).toFixed(2)} ₽</p>
                <p className="text-[10px] text-subtle">{plan.durationDays} {lang === 'ru' ? 'дн.' : 'd.'}</p>
                <Button size="sm" variant="primary" className="mt-2 w-full" loading={busy} onClick={() => buy(plan)}>{t.cloudBuy}</Button>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <SectionTitle title={t.cloudLinks} />
        {me.links.length === 0 ? (
          <p className="py-4 text-center text-xs text-subtle">{t.cloudNoLinks}</p>
        ) : (
          <div className="space-y-2">
            {me.links.map((link) => (
              <div key={link.id} className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/50 px-3 py-2">
                <code className="mono truncate text-[11px] text-muted">{link.installationId}</code>
                {link.panelUrl && <span className="text-[10px] text-subtle">{link.panelUrl}</span>}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <SectionTitle title={t.cloudMessages} subtitle={t.cloudMessagesSubtitle} />
        <div className="mb-3 max-h-64 space-y-2 overflow-y-auto">
          {messages.length === 0 && <p className="py-4 text-center text-xs text-subtle">{t.cloudNoMessages}</p>}
          {messages.map((msg) => (
            <div key={msg.id} className={`rounded-lg border px-3 py-2 text-xs ${msg.authorType === 'vendor' ? 'border-brand/30 bg-brand/10 text-fg' : 'border-line bg-surface-2/50 text-muted'}`}>
              <p className="mb-0.5 text-[10px] font-medium text-subtle">{msg.authorType === 'vendor' ? t.cloudVendor : t.cloudYou} · {new Date(msg.createdAt).toLocaleString()}</p>
              <p className="whitespace-pre-wrap">{msg.body}</p>
            </div>
          ))}
        </div>
        <form onSubmit={sendMessage} className="flex gap-2">
          <input className="field" placeholder={t.cloudMessagePlaceholder} value={message} onChange={(e) => setMessage(e.target.value)} />
          <Button type="submit" variant="primary" icon="check" disabled={!message.trim()} loading={busy}>{t.cloudSend}</Button>
        </form>
      </Card>

      <p className="pb-4 text-center text-[10px] text-subtle">© 2026 XreyStudio · v{APP_VERSION}</p>
    </main>
  );
}

export default function CloudAccountPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center p-6 text-xs text-subtle">…</main>}>
      <CloudAccountClient />
    </Suspense>
  );
}
