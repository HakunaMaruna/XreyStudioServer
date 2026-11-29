// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import DataTable from '../../components/data-table';
import { Icon } from '../../components/icons';
import { Alert, Badge, Button, CodeBlock, Field, HelpButton, IconButton, Modal, PageHeader, Toggle } from '../../components/ui';
import { JsonConfigField } from '../../components/json-config-field';

type Recipe = { id: string; title: string; description: string; type: string; payload: Record<string, unknown> };
type RuleRow = { id: string; name: string; type: string; payload: Record<string, unknown>; recipe?: string | null; note?: string | null; enabled: boolean; inboundId?: string | null; inbound?: { id: string; tag: string; port: number } | null };
type RuleForm = { name: string; type: string; payloadText: string; recipe: string; note: string; enabled: boolean; inboundId: string };

const emptyForm: RuleForm = { name: '', type: 'field', payloadText: '{}', recipe: '', note: '', enabled: true, inboundId: '' };

export default function RulesPage() {
  const { t, lang } = useLang();
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<RuleForm>(emptyForm);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [inbounds, setInbounds] = useState<{ id: string; tag: string; port: number }[]>([]);
  const [notice, setNotice] = useState('');
  const [modalError, setModalError] = useState('');
  const [modalNotice, setModalNotice] = useState('');

  const chooseRecipe = (id: string) => {
    const recipe = recipes.find((r) => r.id === id);
    if (!recipe) return;
    setForm({ ...form, recipe: id, type: recipe.type, payloadText: JSON.stringify(recipe.payload, null, 2), note: recipe.description });
  };

  const validate = async () => {
    setModalError('');
    setModalNotice('');
    try {
      const payload = JSON.parse(form.payloadText);
      const result = await api.post('/api/rules/validate', { payload });
      if (result.valid) setModalNotice(t.ruleValid);
      else setModalError(result.errors?.join('; ') || t.ruleInvalid);
    } catch (e: any) {
      setModalError(e.message || t.invalidJson);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const data = await api.get('/api/rules');
      setRules(Array.isArray(data) ? data : data.data || []);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isLoggedIn()) {
      window.location.href = '/login';
      return;
    }
    api.get('/api/rules/recipes/list').then((d) => setRecipes(Array.isArray(d) ? d : d.data || [])).catch(() => undefined);
    api.get('/api/inbounds').then((d) => setInbounds(Array.isArray(d) ? d : d.data || [])).catch(() => undefined);
    load();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError('');
    setModalNotice('');
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(form.payloadText);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(t.invalidJson);
    } catch {
      setModalError(t.invalidJson);
      return;
    }
    setBusy(true);
    try {
      const body = { name: form.name, type: form.type, payload, recipe: form.recipe || undefined, note: form.note || undefined, enabled: form.enabled, inboundId: form.inboundId || null };
      if (editing) await api.patch(`/api/rules/${editing}`, body);
      else await api.post('/api/rules', body);
      setForm(emptyForm);
      setEditing(null);
      setOpen(false);
      setNotice(t.saved);
      setTimeout(() => setNotice(''), 3000);
      await load();
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (rule: RuleRow) => {
    setEditing(rule.id);
    setForm({ name: rule.name, type: rule.type, payloadText: JSON.stringify(rule.payload, null, 2), recipe: rule.recipe || '', note: rule.note || '', enabled: rule.enabled, inboundId: rule.inboundId || '' });
    setModalError('');
    setModalNotice('');
    setOpen(true);
  };

  const remove = async (id: string) => {
    if (!confirm(t.confirmDelete)) return;
    try {
      await api.delete(`/api/rules/${id}`);
      if (editing === id) { setEditing(null); setForm(emptyForm); }
      await load();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const columns = useMemo<ColumnDef<RuleRow>[]>(
    () => [
      {
        accessorKey: 'name', header: t.name,
        cell: ({ row }) => (
          <div className="flex items-center gap-3">
            <div className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface-2 text-warning"><Icon name="route" size={15} /></div>
            <p className="font-medium text-fg">{row.original.name}</p>
          </div>
        ),
      },
      {
        accessorKey: 'inbound', header: t.applyToInbound, enableSorting: false,
        cell: ({ row }) => row.original.inbound
          ? <Badge tone="brand">{row.original.inbound.tag} · {row.original.inbound.port}</Badge>
          : <Badge tone="neutral">{t.allInbounds}</Badge>,
      },
      { accessorKey: 'type', header: t.type, cell: ({ row }) => <Badge tone="cyan">{row.original.type}</Badge> },
      { accessorKey: 'recipe', header: t.recipe, cell: ({ row }) => row.original.recipe ? <Badge tone="brand">{recipes.find((r) => r.id === row.original.recipe)?.title || row.original.recipe}</Badge> : <span className="text-subtle">—</span> },
      {
        id: 'payload', header: t.payload, enableSorting: false,
        cell: ({ row }) => <code className="mono text-[11px] text-muted">{JSON.stringify(row.original.payload)}</code>,
      },
      { accessorKey: 'enabled', header: t.enabled, cell: ({ row }) => row.original.enabled ? <Badge tone="success" dot>{t.enabled}</Badge> : <Badge tone="neutral" dot>{t.disabled}</Badge> },
      {
        id: 'actions', header: t.actions, enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <IconButton icon="edit" label={t.edit} onClick={() => startEdit(row.original)} />
            <IconButton icon="trash" label={t.delete} tone="danger" onClick={() => remove(row.original.id)} />
          </div>
        ),
      },
    ],
    [t, inbounds],
  );

  return (
    <>
      <PageHeader
        eyebrow={t.infrastructure}
        title={t.rules}
        subtitle={t.rulesSubtitle}
        icon="route"
        actions={<><HelpButton title={t.help}><p>{lang === 'ru' ? 'Правило решает, куда уйдёт соединение: direct мимо туннеля или blocked в blackhole. geosite/geoip-коды требуют geodata на ноде. Перед сохранением нажмите «Проверить».' : 'A rule decides where a connection goes: direct bypasses the tunnel, blocked drops it. geosite/geoip codes need geodata on the node. Validate before saving.'}</p></HelpButton><Button icon="plus" variant="primary" onClick={() => { setEditing(null); setForm(emptyForm); setModalError(''); setModalNotice(''); setOpen(true); }}>{t.newRule}</Button></>}
      />

      {error && (
        <div role="alert" className="mb-4 flex items-center gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
          <Icon name="alert" size={15} /> {error}
        </div>
      )}
      {notice && <div role="status" className="mb-4 rounded-lg border border-success/25 bg-success/10 px-3 py-2 text-xs text-success">{notice}</div>}

      <DataTable data={rules} columns={columns} loading={loading} getRowId={(row) => row.id} />

      <Modal open={open} onClose={() => { setOpen(false); setEditing(null); setForm(emptyForm); }} title={editing ? t.editRule : t.newRule} subtitle={t.routingRuleJson} size="lg" icon={<Icon name="route" size={16} />}
        footer={<><Button onClick={() => { setOpen(false); setEditing(null); setForm(emptyForm); }}>{t.cancel}</Button><Button icon="shield" onClick={validate}>{t.validateRule}</Button><Button variant="primary" icon="check" form="rule-form" loading={busy}>{editing ? t.save : t.create}</Button></>}>
        <form id="rule-form" onSubmit={submit} className="space-y-4">
          <Alert>{modalError}</Alert>
          <Alert tone="success">{modalNotice}</Alert>
          <Field label={t.recipe} hint={t.recipeHint}>
            <select value={form.recipe} onChange={(e) => chooseRecipe(e.target.value)} className="field">
              <option value="">{t.customRule}</option>
              {recipes.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
            </select>
          </Field>
          {recipes.find((r) => r.id === form.recipe) && (
            <p className="rounded-lg border border-brand/25 bg-brand-soft px-3 py-2 text-[11px] text-muted">{recipes.find((r) => r.id === form.recipe)?.description}</p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.name}><input placeholder="block-ads" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="field" required /></Field>
            <Field label={t.type}><input placeholder="field" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="field" required /></Field>
          </div>
          <JsonConfigField label={t.payload} rows={8} expect="object" value={form.payloadText}
            onChange={(value) => setForm({ ...form, payloadText: value })} />
          <Field label={t.note}><textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className="field" /></Field>
          <Field label={t.applyToInbound} hint={lang === 'ru' ? 'Правило будет добавлено только в конфиг ноды с этим подключением' : 'The rule will be injected only into the config of the node owning this connection'}>
            <select className="field" value={form.inboundId} onChange={(e) => setForm({ ...form, inboundId: e.target.value })}>
              <option value="">{t.allInbounds}</option>
              {inbounds.map((inbound) => <option key={inbound.id} value={inbound.id}>{inbound.tag} · {inbound.port}</option>)}
            </select>
          </Field>
          <Toggle checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} label={t.enabled} />
          {form.payloadText.trim() && (
            <div>
              <p className="mb-2 text-[11px] text-subtle">{t.preview}</p>
              <CodeBlock>{JSON.stringify((() => { try { return JSON.parse(form.payloadText); } catch { return { error: t.invalidJson }; } })(), null, 2)}</CodeBlock>
            </div>
          )}
        </form>
      </Modal>
    </>
  );
}
