// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import DataTable from '../../components/data-table';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, Card, Field, PageHeader, SectionTitle } from '../../components/ui';
import { ProGate } from '../../components/pro-gate';

type SubscriptionRow = {
  id: string;
  state: string;
  amount: string;
  currency: string;
  nextChargeAt: string | null;
  createdAt: string;
  user: { email: string } | null;
  plan: { name: string } | null;
};

function SubscriptionsPageInner() {
  const { t } = useLang();
  const [rows, setRows] = useState<SubscriptionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [configured, setConfigured] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ ROLLYPAY_API_KEY: '', ROLLYPAY_SIGNING_SECRET: '', ROLLYPAY_TERMINAL_ID: '', ROLLYPAY_BASE_URL: '', ROLLYPAY_TEST: '' });
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get('/api/billing/subscriptions');
      setRows(Array.isArray(data) ? data : data.data || []);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const data = await api.get('/api/billing/settings');
      setConfigured(data.configured || {});
      setValues(data.values || {});
      setForm((prev) => ({ ...prev, ...(data.values || {}) }));
    } catch (e: any) {
      setSettingsError(e.message);
    }
  }, []);

  useEffect(() => {
    if (!isLoggedIn()) { window.location.href = '/login'; return; }
    load();
    loadSettings();
  }, [load, loadSettings]);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsError('');
    try {
      const payload: Record<string, string> = {
        ROLLYPAY_TERMINAL_ID: form.ROLLYPAY_TERMINAL_ID,
        ROLLYPAY_BASE_URL: form.ROLLYPAY_BASE_URL,
        ROLLYPAY_TEST: form.ROLLYPAY_TEST ? 'true' : '',
      };
      // Secret fields are write-only: only send them when the admin typed a value.
      if (form.ROLLYPAY_API_KEY) payload.ROLLYPAY_API_KEY = form.ROLLYPAY_API_KEY;
      if (form.ROLLYPAY_SIGNING_SECRET) payload.ROLLYPAY_SIGNING_SECRET = form.ROLLYPAY_SIGNING_SECRET;
      const data = await api.patch('/api/billing/settings', payload);
      setConfigured(data.configured || {});
      setValues(data.values || {});
      setForm((prev) => ({ ...prev, ROLLYPAY_API_KEY: '', ROLLYPAY_SIGNING_SECRET: '' }));
      setNotice(t.saved);
      setTimeout(() => setNotice(''), 3000);
    } catch (e: any) {
      setSettingsError(e.message);
    } finally {
      setSavingSettings(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setNotice('');
    try {
      const result = await api.post('/api/billing/recurring/run', {});
      setNotice(`${t.runRecurring}: ${result?.charged ?? 0}`);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const stateTone = (state: string) => (state === 'active' ? 'success' : state === 'error' ? 'danger' : state === 'stop' ? 'neutral' : 'warning');

  const columns = useMemo<ColumnDef<SubscriptionRow>[]>(
    () => [
      {
        accessorKey: 'user',
        header: t.user,
        cell: ({ row }) => <span className="text-xs text-fg">{row.original.user?.email || '—'}</span>,
      },
      {
        accessorKey: 'plan',
        header: t.plan,
        cell: ({ row }) => <span className="text-xs text-muted">{row.original.plan?.name || '—'}</span>,
      },
      {
        accessorKey: 'amount',
        header: t.amount,
        cell: ({ row }) => <span className="font-medium text-fg tabular-nums">{Number(row.original.amount).toFixed(2)} {row.original.currency}</span>,
      },
      {
        accessorKey: 'state',
        header: t.subscriptionState,
        cell: ({ row }) => <Badge tone={stateTone(row.original.state)} dot>{row.original.state}</Badge>,
      },
      {
        accessorKey: 'nextChargeAt',
        header: t.nextCharge,
        cell: ({ row }) => <span className="text-xs text-muted">{row.original.nextChargeAt ? new Date(row.original.nextChargeAt).toLocaleDateString() : '—'}</span>,
      },
    ],
    [t],
  );

  return (
    <>
      <PageHeader
        eyebrow={t.billing}
        title={t.subscriptions}
        subtitle={t.subscriptionsSubtitle}
        icon="refresh"
        actions={<Button icon="play" variant="primary" loading={busy} onClick={run}>{t.runRecurring}</Button>}
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {notice && <Alert tone="success" className="mb-4">{notice}</Alert>}

      <Card className="mb-5">
        <SectionTitle title={t.rollypaySettings} subtitle={t.rollypaySettingsSubtitle} />
        <form onSubmit={saveSettings} className="space-y-4">
          {settingsError && <Alert>{settingsError}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="API Key" hint={configured.ROLLYPAY_API_KEY ? t.rollypayConfigured : t.rollypayNotConfigured}>
              <input type="password" className="field font-mono" placeholder={configured.ROLLYPAY_API_KEY ? '••••••••' : 'rpk_live_…'}
                value={form.ROLLYPAY_API_KEY} onChange={(e) => setForm({ ...form, ROLLYPAY_API_KEY: e.target.value })} />
            </Field>
            <Field label="Signing Secret" hint={configured.ROLLYPAY_SIGNING_SECRET ? t.rollypayConfigured : t.rollypayNotConfigured}>
              <input type="password" className="field font-mono" placeholder={configured.ROLLYPAY_SIGNING_SECRET ? '••••••••' : 'rsk_…'}
                value={form.ROLLYPAY_SIGNING_SECRET} onChange={(e) => setForm({ ...form, ROLLYPAY_SIGNING_SECRET: e.target.value })} />
            </Field>
            <Field label="Terminal ID" hint={t.rollypayTerminalHint}>
              <input className="field font-mono" value={form.ROLLYPAY_TERMINAL_ID} onChange={(e) => setForm({ ...form, ROLLYPAY_TERMINAL_ID: e.target.value })} />
            </Field>
            <Field label="Base URL">
              <input className="field font-mono" placeholder="https://rollypay.io" value={form.ROLLYPAY_BASE_URL} onChange={(e) => setForm({ ...form, ROLLYPAY_BASE_URL: e.target.value })} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={form.ROLLYPAY_TEST === 'true'} onChange={(e) => setForm({ ...form, ROLLYPAY_TEST: e.target.checked ? 'true' : '' })} />
            {t.rollypayTestMode}
          </label>
          <Button type="submit" variant="primary" icon="check" loading={savingSettings}>{t.save}</Button>
        </form>
      </Card>
      {loading ? (
        <Card className="py-16 text-center text-xs text-muted">{t.loading}</Card>
      ) : rows.length === 0 ? (
        <Card className="py-16 text-center text-sm text-subtle">{t.noData}</Card>
      ) : (
        <DataTable data={rows} columns={columns} loading={loading} getRowId={(row) => row.id} />
      )}
    </>
  );
}

export default function SubscriptionsPage() {
  const { t } = useLang();
  return (
    <ProGate feature="BILLING" title={t.subscriptions}>
      <SubscriptionsPageInner />
    </ProGate>
  );
}
