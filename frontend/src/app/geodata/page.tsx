// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import DataTable from '../../components/data-table';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, Card, Field, IconButton, Modal, PageHeader, StatCard, Toggle, cn } from '../../components/ui';

type Category = {
  id: string;
  type: 'geosite' | 'geoip';
  code: string;
  name: string;
  description: string | null;
  source: string;
  enabled: boolean;
};

type Inbound = { id: string; tag: string; port: number };
type RoutingProfile = { id: string; name: string; payload: any };

type RuleAction = 'blocked' | 'direct' | 'proxy';

const emptyForm = { type: 'geosite', code: '', name: '', description: '', enabled: true };

function buildPayload(items: Category[], action: RuleAction, outboundTag: string) {
  const domain = items.filter((i) => i.type === 'geosite').map((i) => `geosite:${i.code}`);
  const ip = items.filter((i) => i.type === 'geoip').map((i) => `geoip:${i.code}`);
  const payload: Record<string, unknown> = { type: 'field' };
  if (domain.length) payload.domain = domain;
  if (ip.length) payload.ip = ip;
  payload.outboundTag = action === 'proxy' ? (outboundTag.trim() || 'proxy') : action;
  return payload;
}

function suggestName(items: Category[], action: RuleAction) {
  const verb = action === 'blocked' ? 'Block' : action === 'direct' ? 'Direct' : 'Proxy';
  if (items.length === 1) return `${verb} ${items[0].type}:${items[0].code}`;
  const geosite = items.filter((i) => i.type === 'geosite').length;
  const geoip = items.filter((i) => i.type === 'geoip').length;
  const parts = [geosite ? `${geosite} geosite` : '', geoip ? `${geoip} geoip` : ''].filter(Boolean);
  return `${verb} ${parts.join(' + ')}`;
}

export default function GeodataPage() {
  const { t } = useLang();
  const [rows, setRows] = useState<Category[]>([]);
  const [filter, setFilter] = useState<'all' | 'geosite' | 'geoip'>('all');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [inbounds, setInbounds] = useState<Inbound[]>([]);
  const [profiles, setProfiles] = useState<RoutingProfile[]>([]);

  const [ruleOpen, setRuleOpen] = useState(false);
  const [ruleItems, setRuleItems] = useState<Category[]>([]);
  const [ruleAction, setRuleAction] = useState<RuleAction>('blocked');
  const [ruleOutbound, setRuleOutbound] = useState('proxy');
  const [ruleName, setRuleName] = useState('');
  const [ruleInbound, setRuleInbound] = useState('');
  const [ruleEnabled, setRuleEnabled] = useState(true);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [ruleError, setRuleError] = useState('');
  const [ruleNotice, setRuleNotice] = useState('');

  const [rtOpen, setRtOpen] = useState(false);
  const [rtItems, setRtItems] = useState<Category[]>([]);
  const [rtAction, setRtAction] = useState<RuleAction>('direct');
  const [rtOutbound, setRtOutbound] = useState('proxy');
  const [rtProfile, setRtProfile] = useState('');
  const [rtPosition, setRtPosition] = useState<'start' | 'end'>('end');
  const [rtBusy, setRtBusy] = useState(false);
  const [rtError, setRtError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = filter === 'all' ? '' : `?type=${filter}`;
      const data = await api.get(`/api/geodata${params}`);
      setRows(Array.isArray(data) ? data : data.data || []);
      setError('');
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }, [filter]);

  const loadAux = useCallback(async () => {
    try {
      const [inb, rt] = await Promise.all([
        api.get('/api/inbounds').catch(() => []),
        api.get('/api/routing').catch(() => []),
      ]);
      setInbounds(Array.isArray(inb) ? inb : inb.data || []);
      setProfiles(Array.isArray(rt) ? rt : rt.data || []);
    } catch { /* optional */ }
  }, []);

  useEffect(() => {
    if (!isLoggedIn()) { window.location.href = '/login'; return; }
    load();
    loadAux();
  }, [load, loadAux]);

  const copyRule = async (type: string, code: string) => {
    try {
      await navigator.clipboard.writeText(`"${type}:${code}"`);
      setNotice(`"${type}:${code}"`);
    } catch { setError(t.clipboardUnavailable); }
  };

  const openCreateRule = (items: Category[]) => {
    setRuleItems(items);
    setRuleAction('blocked');
    setRuleOutbound('proxy');
    setRuleName(suggestName(items, 'blocked'));
    setRuleInbound('');
    setRuleEnabled(true);
    setRuleError('');
    setRuleNotice('');
    setRuleOpen(true);
  };

  const openAddToRouting = (items: Category[]) => {
    setRtItems(items);
    setRtAction('direct');
    setRtOutbound('proxy');
    setRtProfile(profiles[0]?.id || '');
    setRtPosition('end');
    setRtError('');
    setRtOpen(true);
  };

  useEffect(() => {
    setRuleName((prev) => {
      const old = suggestName(ruleItems, ruleAction === 'blocked' ? 'direct' : ruleAction === 'direct' ? 'proxy' : 'blocked');
      if (!prev || prev === old || prev === suggestName(ruleItems, 'blocked') || prev === suggestName(ruleItems, 'direct') || prev === suggestName(ruleItems, 'proxy')) {
        return suggestName(ruleItems, ruleAction);
      }
      return prev;
    });
  }, [ruleAction, ruleItems]);

  const submitRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setRuleError('');
    setRuleNotice('');
    setRuleBusy(true);
    try {
      const payload = buildPayload(ruleItems, ruleAction, ruleOutbound);
      await api.post('/api/rules', { name: ruleName, type: 'field', payload, enabled: ruleEnabled, inboundId: ruleInbound || null });
      setRuleOpen(false);
      setSelected(new Set());
      setNotice(t.geodataRuleCreated);
    } catch (e: any) { setRuleError(e.message); }
    finally { setRuleBusy(false); }
  };

  const validateRule = async () => {
    setRuleError('');
    setRuleNotice('');
    try {
      const payload = buildPayload(ruleItems, ruleAction, ruleOutbound);
      const result = await api.post('/api/rules/validate', { payload });
      if (result.valid) setRuleNotice(t.ruleValid);
      else setRuleError(result.errors?.join('; ') || t.ruleInvalid);
    } catch (e: any) { setRuleError(e.message || t.invalidJson); }
  };

  const submitRouting = async (e: React.FormEvent) => {
    e.preventDefault();
    setRtError('');
    setRtBusy(true);
    try {
      const profile = profiles.find((p) => p.id === rtProfile);
      if (!profile) throw new Error(t.geodataNoProfiles);
      const payload = typeof profile.payload === 'object' && profile.payload ? { ...profile.payload } : null;
      if (!payload || !Array.isArray(payload.rules)) throw new Error(t.geodataInvalidRoutingPayload);
      const rule = buildPayload(rtItems, rtAction, rtOutbound);
      payload.rules = rtPosition === 'start' ? [rule, ...payload.rules] : [...payload.rules, rule];
      await api.patch(`/api/routing/${profile.id}`, { payload });
      setProfiles((prev) => prev.map((p) => (p.id === profile.id ? { ...p, payload } : p)));
      setRtOpen(false);
      setSelected(new Set());
      setNotice(t.geodataAddedToRouting);
    } catch (e: any) { setRtError(e.message); }
    finally { setRtBusy(false); }
  };

  const resync = async () => {
    setBusy(true);
    try {
      const result = await api.post('/api/geodata/seed');
      setNotice(`${t.resync}: +${result.added}`);
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setModalError('');
    try {
      await api.post('/api/geodata', form);
      setOpen(false);
      setForm(emptyForm);
      setNotice(t.saved);
      await load();
    } catch (e: any) { setModalError(e.message); }
    finally { setBusy(false); }
  };

  const toggle = async (row: Category) => {
    try {
      await api.patch(`/api/geodata/${row.id}`, { enabled: !row.enabled });
      await load();
    } catch (e: any) { setError(e.message); }
  };

  const remove = async (row: Category) => {
    if (!confirm(t.confirmDelete)) return;
    try { await api.delete(`/api/geodata/${row.id}`); await load(); }
    catch (e: any) { setError(e.message); }
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const selectedItems = rows.filter((r) => selected.has(r.id));

  const columns = useMemo<ColumnDef<Category>[]>(
    () => [
      {
        id: 'select', header: () => (
          <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="select all" />
        ), size: 40, enableSorting: false,
        cell: ({ row }) => <input type="checkbox" checked={selected.has(row.original.id)} onChange={() => toggleSelect(row.original.id)} aria-label={row.original.code} />,
      },
      {
        accessorKey: 'type', header: t.type, size: 100,
        cell: ({ row }) => <Badge tone={row.original.type === 'geosite' ? 'brand' : 'cyan'}>{row.original.type.toUpperCase()}</Badge>,
      },
      {
        accessorKey: 'code', header: t.code, size: 260, meta: { noTruncate: true },
        cell: ({ row }) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-fg" title={row.original.name}>{row.original.name}</p>
            <code className="mono block truncate text-[10px] text-subtle" title={`${row.original.type}:${row.original.code}`}>
              {row.original.type}:{row.original.code}
            </code>
          </div>
        ),
      },
      {
        accessorKey: 'description', header: t.description, size: 220,
        cell: ({ row }) => <span className="text-xs text-muted" title={row.original.description || ''}>{row.original.description || '—'}</span>,
      },
      {
        accessorKey: 'source', header: t.source, size: 90,
        cell: ({ row }) => <span className="text-xs text-subtle">{row.original.source}</span>,
      },
      { accessorKey: 'enabled', header: t.enabled, size: 90, meta: { noTruncate: true, align: 'center' }, cell: ({ row }) => <Toggle checked={row.original.enabled} onChange={() => toggle(row.original)} ariaLabel={`${t.enabled}: ${row.original.type}:${row.original.code}`} /> },
      {
        id: 'actions', header: t.actions, enableSorting: false, size: 160, meta: { noTruncate: true, align: 'right' },
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <IconButton icon="copy" label={t.copyRule} onClick={() => copyRule(row.original.type, row.original.code)} />
            <IconButton icon="plus" label={t.geodataCreateRule} onClick={() => openCreateRule([row.original])} />
            <IconButton icon="route" label={t.geodataAddToRouting} onClick={() => openAddToRouting([row.original])} />
            {row.original.source === 'custom' && <IconButton icon="trash" label={t.delete} tone="danger" onClick={() => remove(row.original)} />}
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, rows, selected, allSelected, profiles],
  );

  const geosite = rows.filter((r) => r.type === 'geosite').length;
  const geoip = rows.filter((r) => r.type === 'geoip').length;

  return (
    <>
      <PageHeader eyebrow={t.routing} title={t.geodata} subtitle={t.geodataSubtitle} icon="globe"
        actions={
          <div className="flex gap-2">
            <Button icon="refresh" onClick={resync} loading={busy}>{t.resync}</Button>
            <Button icon="plus" variant="primary" onClick={() => { setForm(emptyForm); setModalError(''); setOpen(true); }}>{t.create}</Button>
          </div>
        } />
      {error && <Alert className="mb-4">{error}</Alert>}
      {notice && (
        <div role="status" aria-live="polite" className="mb-4 rounded-lg border border-brand/25 bg-brand-soft px-3 py-2 text-xs text-brand">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        <StatCard label={t.total} value={rows.length} icon="box" tone="brand" />
        <StatCard label="geosite" value={geosite} icon="globe" tone="cyan" />
        <StatCard label="geoip" value={geoip} icon="server" tone="info" />
      </div>

      <Card className="mt-3 mb-4 flex flex-wrap items-center gap-2 p-2.5">
        {(['all', 'geosite', 'geoip'] as const).map((item) => (
          <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}
            className={cn('h-7 rounded-lg border px-2.5 text-xs font-medium transition-colors',
              filter === item ? 'border-brand/40 bg-brand-soft text-brand' : 'border-line bg-surface-2 text-muted hover:text-fg')}>
            {item === 'all' ? t.all : item.toUpperCase()}
          </button>
        ))}
        {selectedItems.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted">{t.geodataSelected}: {selectedItems.length}</span>
            <Button size="sm" icon="plus" variant="primary" onClick={() => openCreateRule(selectedItems)}>{t.geodataBulkCreate}</Button>
            <Button size="sm" icon="route" onClick={() => openAddToRouting(selectedItems)}>{t.geodataAddToRouting}</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{t.cancel}</Button>
          </div>
        )}
      </Card>

      <DataTable data={rows} columns={columns} loading={loading} getRowId={(row) => row.id} />

      <Modal open={open} onClose={() => setOpen(false)} title={t.custom} subtitle={t.geodataSubtitle} icon={<Icon name="globe" size={16} />}
        footer={<><Button onClick={() => setOpen(false)}>{t.cancel}</Button><Button variant="primary" icon="check" form="geodata-form" loading={busy}>{t.save}</Button></>}>
        <form id="geodata-form" onSubmit={create} className="space-y-4">
          <Alert>{modalError}</Alert>
          <Field label={t.type}>
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="field">
              <option value="geosite">geosite</option>
              <option value="geoip">geoip</option>
            </select>
          </Field>
          <Field label={t.code}><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} className="field mono" placeholder="my-category" required /></Field>
          <Field label={t.name}><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="field" required /></Field>
          <Field label={t.description}><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="field" /></Field>
          <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label={t.enabled} />
        </form>
      </Modal>

      <Modal open={ruleOpen} onClose={() => setRuleOpen(false)} title={t.geodataCreateRule} subtitle={ruleItems.map((i) => `${i.type}:${i.code}`).join(', ')} icon={<Icon name="plus" size={16} />}
        footer={<><Button onClick={() => setRuleOpen(false)}>{t.cancel}</Button><Button icon="shield" onClick={validateRule}>{t.validateRule}</Button><Button variant="primary" icon="check" form="geodata-rule-form" loading={ruleBusy}>{t.create}</Button></>}>
        <form id="geodata-rule-form" onSubmit={submitRule} className="space-y-4">
          <Alert>{ruleError}</Alert>
          <Alert tone="success">{ruleNotice}</Alert>
          <Field label={t.name}><input value={ruleName} onChange={(e) => setRuleName(e.target.value)} className="field" required /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.geodataRuleAction}>
              <select value={ruleAction} onChange={(e) => setRuleAction(e.target.value as RuleAction)} className="field">
                <option value="blocked">{t.geodataActionBlock}</option>
                <option value="direct">{t.geodataActionDirect}</option>
                <option value="proxy">{t.geodataActionProxy}</option>
              </select>
            </Field>
            {ruleAction === 'proxy' && (
              <Field label={t.geodataOutboundTag}><input value={ruleOutbound} onChange={(e) => setRuleOutbound(e.target.value)} className="field" placeholder="proxy" /></Field>
            )}
          </div>
          <Field label={t.applyToInbound}>
            <select value={ruleInbound} onChange={(e) => setRuleInbound(e.target.value)} className="field">
              <option value="">{t.allInbounds}</option>
              {inbounds.map((inb) => <option key={inb.id} value={inb.id}>{inb.tag} · {inb.port}</option>)}
            </select>
          </Field>
          <Toggle checked={ruleEnabled} onChange={setRuleEnabled} label={t.enabled} />
          <div>
            <p className="mb-2 text-[11px] text-subtle">{t.preview}</p>
            <pre className="overflow-auto rounded-lg border border-line bg-surface-2 p-3 text-[11px] text-muted mono">{JSON.stringify(buildPayload(ruleItems, ruleAction, ruleOutbound), null, 2)}</pre>
          </div>
        </form>
      </Modal>

      <Modal open={rtOpen} onClose={() => setRtOpen(false)} title={t.geodataAddToRouting} subtitle={rtItems.map((i) => `${i.type}:${i.code}`).join(', ')} icon={<Icon name="route" size={16} />}
        footer={<><Button onClick={() => setRtOpen(false)}>{t.cancel}</Button><Button variant="primary" icon="check" form="geodata-rt-form" loading={rtBusy}>{t.save}</Button></>}>
        <form id="geodata-rt-form" onSubmit={submitRouting} className="space-y-4">
          <Alert>{rtError}</Alert>
          <Field label={t.geodataSelectProfile}>
            <select value={rtProfile} onChange={(e) => setRtProfile(e.target.value)} className="field" required>
              <option value="">{profiles.length ? '—' : t.geodataNoProfiles}</option>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.geodataRuleAction}>
              <select value={rtAction} onChange={(e) => setRtAction(e.target.value as RuleAction)} className="field">
                <option value="direct">{t.geodataActionDirect}</option>
                <option value="blocked">{t.geodataActionBlock}</option>
                <option value="proxy">{t.geodataActionProxy}</option>
              </select>
            </Field>
            <Field label={t.geodataRulePosition}>
              <select value={rtPosition} onChange={(e) => setRtPosition(e.target.value as 'start' | 'end')} className="field">
                <option value="end">{t.geodataPositionEnd}</option>
                <option value="start">{t.geodataPositionStart}</option>
              </select>
            </Field>
          </div>
          {rtAction === 'proxy' && (
            <Field label={t.geodataOutboundTag}><input value={rtOutbound} onChange={(e) => setRtOutbound(e.target.value)} className="field" placeholder="proxy" /></Field>
          )}
          <div>
            <p className="mb-2 text-[11px] text-subtle">{t.preview}</p>
            <pre className="overflow-auto rounded-lg border border-line bg-surface-2 p-3 text-[11px] text-muted mono">{JSON.stringify(buildPayload(rtItems, rtAction, rtOutbound), null, 2)}</pre>
          </div>
        </form>
      </Modal>
    </>
  );
}
