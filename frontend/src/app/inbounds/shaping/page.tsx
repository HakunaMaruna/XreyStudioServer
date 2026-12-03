// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, isLoggedIn } from '../../../lib/api';
import { useLang } from '../../../lib/i18n';
import { Alert, Badge, Button, Card, Field, PageHeader, cn } from '../../../components/ui';

type Row = {
  id: string; tag: string; port: number; protocol: string; enabled: boolean;
  speedUpMbps: number; speedDownMbps: number;
  node: { id: string; name: string; address: string; status: string } | null;
};

export default function ShapingPage() {
  const { lang } = useLang();
  const ru = lang === 'ru';
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, { up: string; down: string }>>({});
  const [userLimits, setUserLimits] = useState<any[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [data, usersData] = await Promise.all([
        api.get('/api/shaping'),
        api.get('/api/shaping/users?limit=200').catch(() => []),
      ]);
      const list = Array.isArray(data) ? data : data.data || [];
      setRows(list);
      setDraft(Object.fromEntries(list.map((r: Row) => [r.id, { up: String(r.speedUpMbps || 0), down: String(r.speedDownMbps || 0) }])));
      setUserLimits(Array.isArray(usersData) ? usersData : usersData.data || []);
      setError('');
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { if (!isLoggedIn()) { window.location.href = '/login'; return; } load(); }, [load]);

  const save = async (row: Row) => {
    const d = draft[row.id] || { up: '0', down: '0' };
    const speedUpMbps = Math.max(0, Math.min(100000, parseInt(d.up || '0', 10) || 0));
    const speedDownMbps = Math.max(0, Math.min(100000, parseInt(d.down || '0', 10) || 0));
    setBusy(row.id);
    setError(''); setNotice('');
    try {
      await api.patch(`/api/shaping/${row.id}`, { speedUpMbps, speedDownMbps });
      setRows((prev) => prev.map((r) => r.id === row.id ? { ...r, speedUpMbps, speedDownMbps } : r));
      setNotice(ru ? `Сохранено: ${row.tag}` : `Saved: ${row.tag}`);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };

  const apply = async (row: Row) => {
    setBusy(`apply:${row.id}`);
    setError(''); setNotice('');
    try {
      await api.post(`/api/shaping/${row.id}/apply`);
      setNotice(ru ? `Применено на ноде: ${row.tag}` : `Applied on node: ${row.tag}`);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };

  const applyNode = async (nodeId: string, nodeName: string) => {
    setBusy(`node:${nodeId}`);
    setError(''); setNotice('');
    try {
      const r = await api.post(`/api/shaping/node/${nodeId}/apply`);
      setNotice(ru ? `Нода ${nodeName}: применено ${r.applied}, ошибок ${r.failed}` : `Node ${nodeName}: applied ${r.applied}, failed ${r.failed}`);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };

  const grouped = useMemo(() => {
    const map = new Map<string, { node: Row['node']; items: Row[] }>();
    for (const r of rows) {
      const key = r.node?.id || 'none';
      if (!map.has(key)) map.set(key, { node: r.node, items: [] });
      map.get(key)!.items.push(r);
    }
    return Array.from(map.values());
  }, [rows]);

  const fmtLimit = (v: number) => v > 0 ? `${v} Mbps` : (ru ? 'Без лимита' : 'Unlimited');

  return (
    <>
      <PageHeader
        eyebrow={ru ? 'Подключения' : 'Connections'}
        title={ru ? 'Шейпинг' : 'Shaping'}
        subtitle={ru ? 'Ручное управление скоростью по подключениям (MVP: tc/HTB на ноде)' : 'Manual speed control per inbound (MVP: tc/HTB on node)'}
        icon="gauge"
        actions={<Button icon="refresh" onClick={load} loading={loading}>{ru ? 'Обновить' : 'Refresh'}</Button>}
      />

      {error && <Alert className="mb-4">{error}</Alert>}
      {notice && <div role="status" className="mb-4 rounded-lg border border-brand/25 bg-brand-soft px-3 py-2 text-xs text-brand">{notice}</div>}

      <Card className="mb-4 p-4">
        <p className="text-xs text-muted leading-relaxed">
          {ru
            ? '0 = без лимита. Лимит применяется на ноде по порту подключения через tc/HTB (iptables mark + tc class). После изменения нажмите «Сохранить», затем «Применить». MVP: надёжно ограничивается скачивание (download). Ограничение загрузки (upload) пока best-effort и может не работать на всех сетевых конфигурациях.'
            : '0 = unlimited. Limit is applied on node per inbound port via tc/HTB (iptables mark + tc class). After changing limits click "Save", then "Apply". MVP: download shaping is reliable; upload shaping is currently best-effort and may not work on all network setups.'}
        </p>
      </Card>

      {loading ? (
        <Card className="p-6 text-sm text-muted">{ru ? 'Загрузка…' : 'Loading…'}</Card>
      ) : grouped.length === 0 ? (
        <Card className="p-6 text-sm text-muted">{ru ? 'Нет подключений' : 'No inbounds'}</Card>
      ) : (
        <div className="space-y-4">
          {grouped.map((g) => (
            <Card key={g.node?.id || 'none'} className="overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-fg">{g.node?.name || (ru ? 'Без ноды' : 'No node')}</p>
                  <p className="text-[11px] text-subtle">{g.node?.address || '—'}</p>
                </div>
                {g.node && (
                  <Button size="sm" icon="play" variant="secondary" loading={busy === `node:${g.node.id}`} onClick={() => applyNode(g.node!.id, g.node!.name)}>
                    {ru ? 'Применить на ноде' : 'Apply on node'}
                  </Button>
                )}
              </div>
              <div className="divide-y divide-line">
                {g.items.map((r) => {
                  const d = draft[r.id] || { up: '0', down: '0' };
                  const changed = (parseInt(d.up || '0', 10) || 0) !== r.speedUpMbps || (parseInt(d.down || '0', 10) || 0) !== r.speedDownMbps;
                  return (
                    <div key={r.id} className="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_140px_140px_auto] sm:items-end">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-sm font-medium text-fg">{r.tag}</p>
                          <Badge tone={r.enabled ? 'success' : 'neutral'}>{r.protocol}:{r.port}</Badge>
                        </div>
                        <p className="text-[11px] text-subtle">{ru ? 'Сейчас' : 'Current'}: ↓ {fmtLimit(r.speedDownMbps)} / ↑ {fmtLimit(r.speedUpMbps)}</p>
                      </div>
                      <Field label={ru ? 'Скачивание Mbps' : 'Down Mbps'}>
                        <input type="number" min={0} max={100000} className="field" value={d.down} onChange={(e) => setDraft((p) => ({ ...p, [r.id]: { ...d, down: e.target.value } }))} />
                      </Field>
                      <Field label={ru ? 'Загрузка Mbps' : 'Up Mbps'}>
                        <input type="number" min={0} max={100000} className="field" value={d.up} onChange={(e) => setDraft((p) => ({ ...p, [r.id]: { ...d, up: e.target.value } }))} />
                      </Field>
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant={changed ? 'primary' : 'secondary'} loading={busy === r.id} onClick={() => save(r)}>{ru ? 'Сохранить' : 'Save'}</Button>
                        <Button size="sm" variant="secondary" loading={busy === `apply:${r.id}`} onClick={() => apply(r)}>{ru ? 'Применить' : 'Apply'}</Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card className="mt-4 overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <p className="text-sm font-medium text-fg">{ru ? 'Лимиты пользователей' : 'User limits'}</p>
          <p className="text-[11px] text-subtle">{ru ? 'Per-user лимиты применяются через Xray policy.levels при пуше конфига.' : 'Per-user limits are applied via Xray policy.levels on config push.'}</p>
        </div>
        {userLimits.length === 0 ? (
          <div className="p-4 text-xs text-subtle">{ru ? 'Активных пользовательских лимитов нет' : 'No active user limits'}</div>
        ) : (
          <div className="divide-y divide-line">
            {userLimits.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-fg">{u.email || u.id}</p>
                  <p className="text-[11px] text-subtle">↓ {u.speedLimitDownMbps || 0} / ↑ {u.speedLimitUpMbps || 0} Mbps{u.speedLimitExpiresAt ? ` · ${ru ? 'до' : 'until'} ${new Date(u.speedLimitExpiresAt).toLocaleString()}` : ''}</p>
                </div>
                <Button size="sm" variant="secondary" loading={busy === `u:${u.id}`} onClick={async () => {
                  setBusy(`u:${u.id}`);
                  try { await api.post(`/api/shaping/user/${u.id}/clear`); await load(); }
                  catch (e: any) { setError(e.message); }
                  finally { setBusy(null); }
                }}>{ru ? 'Снять' : 'Clear'}</Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}
