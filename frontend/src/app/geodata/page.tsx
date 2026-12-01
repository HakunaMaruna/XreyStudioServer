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

const emptyForm = { type: 'geosite', code: '', name: '', description: '', enabled: true };

export default function GeodataPage() {
  const { t, lang } = useLang();
  const [rows, setRows] = useState<Category[]>([]);
  const [filter, setFilter] = useState<'all' | 'geosite' | 'geoip'>('all');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);

  // Модалка «Создать правило из категории»
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyCategory, setApplyCategory] = useState<Category | null>(null);
  const [applyOutbound, setApplyOutbound] = useState<'direct' | 'blocked'>('direct');
  const [applyMode, setApplyMode] = useState<'rule' | 'routing'>('rule');
  const [applyBusy, setApplyBusy] = useState(false);

  // Мультивыбор каталога → один профиль маршрутизации (routing.rules).
  const [bundleOpen, setBundleOpen] = useState(false);
  const [bundleSearch, setBundleSearch] = useState('');
  const [bundleOutbound, setBundleOutbound] = useState<'direct' | 'blocked'>('direct');
  const [bundleName, setBundleName] = useState('');
  const [bundleEnabled, setBundleEnabled] = useState(true);
  const [bundleSelected, setBundleSelected] = useState<string[]>([]);
  const [bundleError, setBundleError] = useState('');
  const [bundleBusy, setBundleBusy] = useState(false);

  // Одна категория каталога → одно правило (Rule) или один профиль роутинга
  // (RoutingProfile), который генератор сольёт в routing.rules конфига Xray.
  const openApply = (cat: Category, mode: 'rule' | 'routing') => {
    setApplyCategory(cat);
    setApplyOutbound('direct');
    setApplyMode(mode);
    setApplyOpen(true);
  };
  const createRule = (cat: Category) => openApply(cat, 'rule');
  const createRouting = (cat: Category) => openApply(cat, 'routing');

  const applyMatcher = applyCategory
    ? {
        type: 'field',
        [applyCategory.type === 'geoip' ? 'ip' : 'domain']: [`${applyCategory.type}:${applyCategory.code}`],
        outboundTag: applyOutbound,
      }
    : null;

  const applyRule = async () => {
    if (!applyCategory || !applyMatcher) return;
    setApplyBusy(true);
    try {
      const name = `${applyCategory.type}:${applyCategory.code} → ${applyOutbound}`;
      if (applyMode === 'rule') {
        await api.post('/api/rules', {
          name,
          type: 'field',
          payload: applyMatcher,
          note: applyCategory.description || undefined,
          enabled: true,
        });
      } else {
        await api.post('/api/routing', {
          name,
          description: applyCategory.description || undefined,
          payload: { routingRules: [applyMatcher] },
          recipe: 'geodata-catalog',
          enabled: true,
        });
      }
      setApplyOpen(false);
      setApplyCategory(null);
      setNotice(`${applyMode === 'rule' ? t.ruleCreated : t.routingProfileCreated}: ${name}`);
    } catch (e: any) {
      setApplyOpen(false);
      setError(e.message || t.ruleCreateFailed);
    } finally {
      setApplyBusy(false);
    }
  };

  const applyPreview = applyCategory && applyMatcher
    ? applyMode === 'rule'
      ? applyMatcher
      : { routingRules: [applyMatcher] }
    : null;

  const bundleOptions = useMemo(() => {
    const search = bundleSearch.trim().toLowerCase();
    if (!search) return rows;
    return rows.filter((row) =>
      row.code.toLowerCase().includes(search)
      || row.name.toLowerCase().includes(search)
      || (row.description || '').toLowerCase().includes(search),
    );
  }, [rows, bundleSearch]);

  // Домены и IP группируются в два правила: так конфиг короче и читаемее.
  const bundleRules = useMemo(() => {
    const picked = rows.filter((row) => bundleSelected.includes(`${row.type}:${row.code}`));
    const domains = picked.filter((row) => row.type === 'geosite').map((row) => `geosite:${row.code}`);
    const ips = picked.filter((row) => row.type === 'geoip').map((row) => `geoip:${row.code}`);
    const rules: Record<string, unknown>[] = [];
    if (domains.length) rules.push({ type: 'field', domain: domains, outboundTag: bundleOutbound });
    if (ips.length) rules.push({ type: 'field', ip: ips, outboundTag: bundleOutbound });
    return rules;
  }, [rows, bundleSelected, bundleOutbound]);

  const toggleBundle = (key: string) => setBundleSelected((prev) =>
    prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
  );

  const openBundle = () => {
    setBundleError('');
    setBundleSearch('');
    setBundleOutbound('direct');
    setBundleEnabled(true);
    setBundleSelected([]);
    setBundleOpen(true);
  };

  const createBundleProfile = async () => {
    if (!bundleRules.length) {
      setBundleError(t.selectCategories);
      return;
    }
    setBundleBusy(true);
    setBundleError('');
    try {
      const count = bundleSelected.length;
      await api.post('/api/routing', {
        name: bundleName.trim() || `geodata:${count} → ${bundleOutbound}`,
        description: `${t.geodata}: ${count}`,
        payload: { routingRules: bundleRules },
        recipe: 'geodata-catalog',
        enabled: bundleEnabled,
      });
      setBundleOpen(false);
      setBundleName('');
      setNotice(`${t.routingProfileCreated}: ${count} × ${t.geodata}`);
    } catch (e: any) {
      setBundleError(e.message || t.ruleCreateFailed);
    } finally {
      setBundleBusy(false);
    }
  };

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

  useEffect(() => {
    if (!isLoggedIn()) { window.location.href = '/login'; return; }
    load();
  }, [load]);

  const copyRule = async (type: string, code: string) => {
    try {
      await navigator.clipboard.writeText(`"${type}:${code}"`);
      setNotice(`"${type}:${code}"`);
    } catch { setError(t.clipboardUnavailable); }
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

  const columns = useMemo<ColumnDef<Category>[]>(
    () => [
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
        accessorKey: 'description', header: t.description, size: 240,
        cell: ({ row }) => <span className="text-xs text-muted" title={row.original.description || ''}>{row.original.description || '—'}</span>,
      },
      {
        accessorKey: 'source', header: t.source, size: 110,
        cell: ({ row }) => <span className="text-xs text-subtle">{row.original.source}</span>,
      },
      { accessorKey: 'enabled', header: t.enabled, size: 90, meta: { noTruncate: true, align: 'center' }, cell: ({ row }) => <Toggle checked={row.original.enabled} onChange={() => toggle(row.original)} ariaLabel={`${t.enabled}: ${row.original.type}:${row.original.code}`} /> },
      {
        id: 'actions', header: t.actions, enableSorting: false, size: 172, meta: { noTruncate: true, align: 'right' },
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <IconButton icon="copy" label={t.copyRule} onClick={() => copyRule(row.original.type, row.original.code)} />
            <IconButton icon="route" label={t.createRule} onClick={() => createRule(row.original)} />
            <IconButton icon="sliders" label={t.createRoutingProfile} onClick={() => createRouting(row.original)} />
            {row.original.source === 'custom' && <IconButton icon="trash" label={t.delete} tone="danger" onClick={() => remove(row.original)} />}
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );

  const geosite = rows.filter((r) => r.type === 'geosite').length;
  const geoip = rows.filter((r) => r.type === 'geoip').length;

  return (
    <>
      <PageHeader eyebrow={t.routing} title={t.geodata} subtitle={t.geodataSubtitle} icon="globe"
        actions={
          <div className="flex gap-2">
            <Button icon="sliders" onClick={openBundle}>{t.catalogProfile}</Button>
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

      <Card className="mt-3 mb-4 flex flex-wrap gap-2 p-2.5">
        {(['all', 'geosite', 'geoip'] as const).map((item) => (
          <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}
            className={cn('h-7 rounded-lg border px-2.5 text-xs font-medium transition-colors',
              filter === item ? 'border-brand/40 bg-brand-soft text-brand' : 'border-line bg-surface-2 text-muted hover:text-fg')}>
            {item === 'all' ? t.all : item.toUpperCase()}
          </button>
        ))}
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

      <Modal
        open={applyOpen}
        onClose={() => { setApplyOpen(false); setApplyCategory(null); }}
        title={applyMode === 'rule' ? t.createRule : t.createRoutingProfile}
        subtitle={applyCategory ? `${applyCategory.type}:${applyCategory.code}` : undefined}
        icon={<Icon name={applyMode === 'rule' ? 'route' : 'sliders'} size={16} />}
        footer={
          <>
            <Button onClick={() => { setApplyOpen(false); setApplyCategory(null); }}>{t.cancel}</Button>
            <Button variant="primary" icon="check" loading={applyBusy} onClick={applyRule}>{t.save}</Button>
          </>
        }
      >
        {applyCategory && (
          <div className="space-y-4">
            <div className="rounded-lg border border-line bg-surface-2 p-3">
              <p className="text-sm font-medium text-fg">{applyCategory.name}</p>
              <code className="mono block text-xs text-subtle">{applyCategory.type}:{applyCategory.code}</code>
              {applyCategory.description && <p className="mt-1 text-xs text-muted">{applyCategory.description}</p>}
            </div>
            <Field label={t.outbound}>
              <select
                value={applyOutbound}
                onChange={(e) => setApplyOutbound(e.target.value as 'direct' | 'blocked')}
                className="field"
              >
                <option value="direct">direct — {t.outboundDirectHint}</option>
                <option value="blocked">blocked — {t.outboundBlockedHint}</option>
              </select>
            </Field>
            {applyMode === 'routing' && (
              <p className="rounded-lg border border-line bg-surface-2 p-3 text-xs text-muted">
                {lang === 'ru'
                  ? 'Включённый профиль добавляется в routing.rules конфига Xray всех нод организации. Управлять профилем можно на странице «Маршрутизация».'
                  : 'An enabled profile is merged into routing.rules of the generated Xray config for the organization’s nodes. Manage it on the Routing page.'}
              </p>
            )}
            <div className="rounded-lg border border-line bg-surface-2 p-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-subtle mb-1">{applyMode === 'rule' ? t.rulePreview : t.routingPreview}</p>
              <pre className="mono text-xs text-muted whitespace-pre-wrap">{JSON.stringify(applyPreview, null, 2)}</pre>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={bundleOpen}
        onClose={() => setBundleOpen(false)}
        title={t.catalogProfile}
        subtitle={t.geodataSubtitle}
        icon={<Icon name="sliders" size={16} />}
        size="lg"
        footer={
          <>
            <Button onClick={() => setBundleOpen(false)}>{t.cancel}</Button>
            <Button variant="primary" icon="check" loading={bundleBusy} onClick={createBundleProfile}>{t.save}</Button>
          </>
        }
      >
        <div className="space-y-4">
          {bundleError && <Alert>{bundleError}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.name}>
              <input
                value={bundleName}
                onChange={(e) => setBundleName(e.target.value)}
                className="field"
                placeholder={`geodata → ${bundleOutbound}`}
              />
            </Field>
            <Field label={t.outbound}>
              <select
                value={bundleOutbound}
                onChange={(e) => setBundleOutbound(e.target.value as 'direct' | 'blocked')}
                className="field"
              >
                <option value="direct">direct — {t.outboundDirectHint}</option>
                <option value="blocked">blocked — {t.outboundBlockedHint}</option>
              </select>
            </Field>
          </div>
          <Field label={`${t.selectCategories} · ${bundleSelected.length}`}>
            <input
              value={bundleSearch}
              onChange={(e) => setBundleSearch(e.target.value)}
              className="field"
              placeholder={t.search}
            />
          </Field>
          <div className="max-h-64 overflow-y-auto rounded-lg border border-line">
            {bundleOptions.map((row) => {
              const key = `${row.type}:${row.code}`;
              return (
                <label key={row.id} className="flex cursor-pointer items-center gap-2 border-b border-line/60 px-3 py-1.5 last:border-0 hover:bg-surface-2">
                  <input type="checkbox" checked={bundleSelected.includes(key)} onChange={() => toggleBundle(key)} className="h-3.5 w-3.5 shrink-0" />
                  <Badge tone={row.type === 'geosite' ? 'brand' : 'cyan'}>{row.type.toUpperCase()}</Badge>
                  <span className="min-w-0 flex-1 truncate text-xs text-fg" title={row.description || row.name}>{row.name}</span>
                  <code className="mono text-[10px] text-subtle">{row.code}</code>
                </label>
              );
            })}
            {!bundleOptions.length && <p className="p-3 text-xs text-muted">—</p>}
          </div>
          <Toggle checked={bundleEnabled} onChange={setBundleEnabled} label={t.enabled} />
          <p className="text-xs text-muted">
            {lang === 'ru'
              ? 'Включённый профиль добавляется в routing.rules конфига Xray организации. Доменые и IP-категории собираются в два правила.'
              : 'An enabled profile is merged into routing.rules of the organization’s Xray config. Domain and IP categories become two rules.'}
          </p>
          <div className="rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-subtle mb-1">{t.routingPreview}</p>
            <pre className="mono text-xs text-muted whitespace-pre-wrap">{JSON.stringify({ routingRules: bundleRules }, null, 2)}</pre>
          </div>
        </div>
      </Modal>
    </>
  );
}
