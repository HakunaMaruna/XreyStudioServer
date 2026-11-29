// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import DataTable from '../../components/data-table';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, Card, Field, Modal, PageHeader } from '../../components/ui';

type Feature = { feature: string; active: boolean; until: string | null };
type CloudRow = {
  id: string;
  email: string;
  name: string | null;
  status: string;
  balance: string;
  links: number;
  features: Feature[];
  createdAt: string;
};

const FEATURES = ['BILLING', 'DNS', 'DOMAINS', 'ASSIST', 'CLUSTER'] as const;

export default function CloudUsersPage() {
  const { t } = useLang();
  const [rows, setRows] = useState<CloudRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<CloudRow | null>(null);
  const [days, setDays] = useState('30');
  const [credit, setCredit] = useState('500');
  const [feature, setFeature] = useState<(typeof FEATURES)[number]>('BILLING');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get('/api/cloud/admin/accounts');
      setRows(Array.isArray(data) ? data : []);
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

  const flash = (text: string) => { setNotice(text); setTimeout(() => setNotice(''), 3000); };

  const grant = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api.post(`/api/cloud/admin/accounts/${target.id}/grant`, { feature, days: Number(days) });
      flash(t.saved);
      setTarget(null);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const addCredit = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api.post(`/api/cloud/admin/accounts/${target.id}/credit`, { amount: Number(credit) });
      flash(t.saved);
      setTarget(null);
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const setStatus = async (row: CloudRow) => {
    try {
      await api.post(`/api/cloud/admin/accounts/${row.id}/status`, { status: row.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' });
      await load();
    } catch (e: any) { setError(e.message); }
  };

  const columns = useMemo<ColumnDef<CloudRow>[]>(() => [
    { accessorKey: 'email', header: t.email, cell: ({ row }) => <span className="text-xs text-fg">{row.original.email}</span> },
    { accessorKey: 'balance', header: t.cloudBalance, cell: ({ row }) => <span className="font-medium text-fg tabular-nums">{Number(row.original.balance).toFixed(2)} ₽</span> },
    {
      accessorKey: 'status',
      header: t.status,
      cell: ({ row }) => <Badge tone={row.original.status === 'ACTIVE' ? 'success' : 'danger'} dot>{row.original.status}</Badge>,
    },
    {
      id: 'features',
      header: t.cloudFeatures,
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {row.original.features.filter((f) => f.active).map((f) => <Badge key={f.feature} tone="brand">{f.feature}</Badge>)}
          {row.original.features.every((f) => !f.active) && <span className="text-subtle">—</span>}
        </div>
      ),
    },
    { accessorKey: 'links', header: t.cloudLinks, cell: ({ row }) => <span className="text-xs text-muted tabular-nums">{row.original.links}</span> },
    {
      id: 'actions',
      header: t.actions,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex gap-1">
          <Button size="sm" icon="plus" onClick={() => { setTarget(row.original); setFeature('BILLING'); }}>{t.cloudGrant}</Button>
          <Button size="sm" variant={row.original.status === 'ACTIVE' ? 'ghost' : 'secondary'} icon="power" onClick={() => setStatus(row.original)}>
            {row.original.status === 'ACTIVE' ? t.disable : t.enable}
          </Button>
        </div>
      ),
    },
  ], [t]);

  return (
    <>
      <PageHeader eyebrow={t.cloudTitle} title={t.cloudUsers} subtitle={t.cloudUsersSubtitle} icon="users"
        actions={<Button icon="refresh" onClick={load}>{t.refresh}</Button>} />
      {error && <Alert className="mb-4">{error}</Alert>}
      {notice && <Alert tone="success" className="mb-4">{notice}</Alert>}
      {loading ? (
        <Card className="py-16 text-center text-xs text-muted">{t.loading}</Card>
      ) : rows.length === 0 ? (
        <Card className="py-16 text-center text-sm text-subtle">{t.cloudNoUsers}</Card>
      ) : (
        <DataTable data={rows} columns={columns} loading={loading} getRowId={(row) => row.id} />
      )}

      <Modal open={Boolean(target)} onClose={() => setTarget(null)} title={target?.email || ''} subtitle={t.cloudUsersSubtitle}
        icon={<Icon name="users" size={16} />}
        footer={<><Button onClick={() => setTarget(null)}>{t.cancel}</Button><Button variant="primary" icon="check" loading={busy} onClick={grant}>{t.cloudGrant}</Button></>}>
        <div className="space-y-4">
          <div>
            <span className="text-[11px] font-medium text-subtle">{t.cloudFeatures}</span>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {FEATURES.map((value) => (
                <button key={value} type="button" onClick={() => setFeature(value)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition ${feature === value ? 'border-brand/50 bg-brand/10 text-brand' : 'border-line bg-surface-2 text-muted hover:text-fg'}`}>
                  {value}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Дней"><input type="number" min={1} className="field" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
            <Field label={t.cloudBalance}><input type="number" min={1} className="field" value={credit} onChange={(e) => setCredit(e.target.value)} /></Field>
          </div>
          <Button variant="secondary" icon="plus" loading={busy} onClick={addCredit}>{t.cloudCredit}</Button>
        </div>
      </Modal>
    </>
  );
}
