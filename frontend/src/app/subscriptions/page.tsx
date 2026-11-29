// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import DataTable from '../../components/data-table';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, Card, PageHeader } from '../../components/ui';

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

export default function SubscriptionsPage() {
  const { t } = useLang();
  const [rows, setRows] = useState<SubscriptionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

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

  useEffect(() => {
    if (!isLoggedIn()) { window.location.href = '/login'; return; }
    load();
  }, [load]);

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
