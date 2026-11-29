// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import DataTable from '../../components/data-table';
import { Icon } from '../../components/icons';
import { Badge, Button, Card, PageHeader, SectionTitle } from '../../components/ui';
import { ProGate } from '../../components/pro-gate';

type LockRow = { key: string; ownerId: string | null; expiresAt: string | null; active: boolean };
type ClusterStatus = {
  role: string;
  instanceId: string;
  runsSchedulers: boolean;
  db: string;
  redis: string;
  locks: LockRow[];
};

function ClusterInner() {
  const { t, lang } = useLang();
  const [status, setStatus] = useState<ClusterStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [controlMode, setControlMode] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // Cluster is a CONTROL-only feature; a tenant panel must not show it.
      const dns = await api.get<{ mode: string }>('/api/dns/status').catch(() => ({ mode: 'tenant' }));
      const isControl = dns.mode === 'control';
      setControlMode(isControl);
      if (!isControl) return;
      setStatus(await api.get<ClusterStatus>('/api/cluster/status'));
      setError('');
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

  const columns = useMemo<ColumnDef<LockRow>[]>(() => [
    {
      accessorKey: 'key',
      header: t.clusterLockKey,
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <Icon name={row.original.active ? 'lock' : 'play'} size={14} className={row.original.active ? 'text-brand' : 'text-subtle'} />
          <code className="mono text-[11px] text-fg">{row.original.key}</code>
        </div>
      ),
    },
    {
      accessorKey: 'ownerId',
      header: t.clusterOwner,
      cell: ({ row }) => <span className="mono text-[11px] text-muted">{row.original.ownerId || '—'}</span>,
    },
    {
      accessorKey: 'active',
      header: t.status,
      cell: ({ row }) => row.original.active
        ? <Badge tone="success" dot>{t.clusterHeld}</Badge>
        : <Badge tone="neutral" dot>{t.clusterFree}</Badge>,
    },
    {
      accessorKey: 'expiresAt',
      header: t.clusterExpires,
      cell: ({ row }) => <span className="text-xs text-muted">{row.original.expiresAt ? new Date(row.original.expiresAt).toLocaleTimeString() : '—'}</span>,
    },
  ], [t]);

  return (
    <>
      <PageHeader
        eyebrow={t.cloudTitle}
        title={t.clusterTitle}
        subtitle={t.clusterSubtitle}
        icon="network"
        actions={<Button icon="refresh" onClick={load}>{t.refresh}</Button>}
      />
      {controlMode === false && (
        <Card className="py-16 text-center text-sm text-subtle">{t.clusterControlOnly}</Card>
      )}
      {controlMode !== false && error && <Card className="py-4 text-center text-xs text-danger">{error}</Card>}
      {controlMode !== false && loading && !status ? (
        <Card className="py-16 text-center text-xs text-muted">{t.loading}</Card>
      ) : status && (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
            <Card className="flex items-center gap-3 p-4">
              <div className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface-2 text-brand"><Icon name="cpu" size={17} /></div>
              <div><p className="text-[11px] text-subtle">{t.clusterRole}</p><p className="text-sm font-semibold text-fg">{status.role}</p></div>
            </Card>
            <Card className="flex items-center gap-3 p-4">
              <div className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface-2 text-cyan"><Icon name="terminal" size={17} /></div>
              <div><p className="text-[11px] text-subtle">{t.clusterInstance}</p><p className="mono truncate text-[11px] font-semibold text-fg">{status.instanceId}</p></div>
            </Card>
            <Card className="flex items-center gap-3 p-4">
              <div className={`grid h-9 w-9 place-items-center rounded-lg border ${status.db === 'ok' ? 'border-success/25 bg-success/10 text-success' : 'border-danger/25 bg-danger/10 text-danger'}`}><Icon name="database" size={17} /></div>
              <div><p className="text-[11px] text-subtle">PostgreSQL</p><p className="text-sm font-semibold text-fg">{status.db}</p></div>
            </Card>
            <Card className="flex items-center gap-3 p-4">
              <div className={`grid h-9 w-9 place-items-center rounded-lg border ${status.redis === 'ok' ? 'border-success/25 bg-success/10 text-success' : 'border-warning/25 bg-warning/10 text-warning'}`}><Icon name="activity" size={17} /></div>
              <div><p className="text-[11px] text-subtle">Redis</p><p className="text-sm font-semibold text-fg">{status.redis}</p></div>
            </Card>
          </div>

          <Card className="mb-5 p-4">
            <div className="flex items-center gap-2 text-xs text-muted">
              <Icon name={status.runsSchedulers ? 'power' : 'info'} size={15} className={status.runsSchedulers ? 'text-success' : 'text-subtle'} />
              {status.runsSchedulers ? t.clusterSchedulersOn : t.clusterSchedulersOff}
            </div>
          </Card>

          <SectionTitle title={t.clusterLocks} subtitle={t.clusterLocksSubtitle} />
          <DataTable data={status.locks} columns={columns} loading={loading} getRowId={(row) => row.key} />
        </>
      )}
    </>
  );
}

export default function ClusterPage() {
  const { t } = useLang();
  return (
    <ProGate feature="CLUSTER" title={t.clusterTitle}>
      <ClusterInner />
    </ProGate>
  );
}
