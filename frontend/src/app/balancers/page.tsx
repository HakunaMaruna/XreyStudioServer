// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import { Icon } from '../../components/icons';
import {
  Alert, Badge, Button, Card, CodeBlock, Field, HelpButton, IconButton, Modal,
  PageHeader, SectionTitle, StatusBadge,
} from '../../components/ui';

type MemberForm = {
  id?: string;
  protocol: string;
  address: string;
  port: string;
  uuid: string;
  password: string;
  method: string;
  security: string;
  transport: string;
  sni: string;
  path: string;
  publicKey: string;
  shortId: string;
  flow: string;
  enabled: boolean;
};

type ParsedMember = {
  name: string; protocol: string; address: string; port: number;
  uuid?: string; password?: string; method?: string; security?: string; sni?: string;
  publicKey?: string; shortId?: string; flow?: string; transport?: string; path?: string;
};
type NodeSource = {
  id: string; name: string; address: string; status: string;
  inbounds: Array<{ id: string; tag: string; protocol: string; port: number; security: string }>;
};
type BalancerRow = {
  id: string;
  name: string;
  strategy: string;
  enabled: boolean;
  fallbackTag: string;
  probeUrl: string;
  probeIntervalSec: number;
  observatoryMode: string;
  burstDestination: string;
  burstIntervalSec: number;
  burstSampling: number;
  burstTimeoutSec: number;
  rule: Record<string, unknown> | null;
  members: Array<{
    id: string;
    protocol: string;
    enabled: boolean;
    config: { settings?: Record<string, any>; streamSettings?: Record<string, any> };
  }>;
};

type FormState = {
  name: string;
  strategy: string;
  enabled: boolean;
  fallbackTag: string;
  probeUrl: string;
  probeIntervalSec: string;
  observatoryMode: string;
  burstDestination: string;
  burstIntervalSec: string;
  burstSampling: string;
  burstTimeoutSec: string;
  domains: string;
  ips: string;
  port: string;
  network: string;
  /** inboundTag of an existing rule: kept on edit so it is never dropped. */
  inboundTag: string[];
  members: MemberForm[];
};

const STRATEGIES = ['random', 'roundRobin', 'leastPing', 'leastLoad'];
const PROTECTED_PROTOCOLS = ['vless', 'vmess', 'trojan', 'shadowsocks', 'freedom', 'socks', 'http'];

const emptyMember = (): MemberForm => ({
  protocol: 'vless', address: '', port: '443', uuid: '', password: '',
  method: 'aes-256-gcm', security: 'none', transport: 'tcp', sni: '', path: '', publicKey: '', shortId: '', flow: '', enabled: true,
});

const emptyForm = (): FormState => ({
  name: '', strategy: 'roundRobin', enabled: true, fallbackTag: 'direct',
  probeUrl: 'https://www.google.com/generate_204', probeIntervalSec: '30',
  observatoryMode: 'observatory',
  burstDestination: 'https://connectivitycheck.gstatic.com/generate_204',
  burstIntervalSec: '60', burstSampling: '10', burstTimeoutSec: '5',
  domains: '', ips: '', port: '', network: '', inboundTag: [], members: [emptyMember()],
});

const splitList = (value: string) => value.split(/[,;\n]/).map((item) => item.trim()).filter(Boolean);

export default function BalancersPage() {
  const { t, lang } = useLang();
  const [rows, setRows] = useState<BalancerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  /** Create wizard: 0 basics, 1 nodes, 2 review. null = editing an existing balancer. */
  const [step, setStep] = useState<number | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [notice, setNotice] = useState('');
  const [recipes, setRecipes] = useState<Array<{ id: string; name: string; description: string; payload: any }>>([]);
  const [importSource, setImportSource] = useState('');
  const [parsed, setParsed] = useState<ParsedMember[]>([]);
  const [selectedMembers, setSelectedMembers] = useState<number[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [memberAdvanced, setMemberAdvanced] = useState<Record<number, boolean>>({});
  const [nodeSources, setNodeSources] = useState<NodeSource[]>([]);
  const [selectedNodes, setSelectedNodes] = useState<string[]>([]);
  const [checkResults, setCheckResults] = useState<any[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get<BalancerRow[]>('/api/balancers');
      setRows(Array.isArray(data) ? data : (data as any).data || []);
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (!isLoggedIn()) { window.location.href = '/login'; return; }
    load();
    api.get('/api/balancers/recipes').then((data: any) => setRecipes(Array.isArray(data) ? data : data.items || [])).catch(() => undefined);
    api.get('/api/balancers/nodes').then((data: any) => setNodeSources(Array.isArray(data) ? data : [])).catch(() => undefined);
  }, [load]);

  const memberToForm = (member: BalancerRow['members'][number]): MemberForm => {
    const settings = member.config?.settings || {};
    const stream = member.config?.streamSettings || {};
    return {
      id: member.id,
      protocol: member.protocol,
      address: String(settings.address || ''),
      port: String(settings.port || '443'),
      uuid: String(settings.clients?.[0]?.id || ''),
      password: String(settings.clients?.[0]?.password || ''),
      method: String(settings.clients?.[0]?.method || 'aes-256-gcm'),
      security: String(stream.security || 'none'),
      transport: String(stream.network || 'tcp'),
      sni: String(stream.realitySettings?.serverName || stream.tlsSettings?.serverName || ''),
      path: String(stream.wsSettings?.path || ''),
      publicKey: String(stream.realitySettings?.publicKey || ''),
      shortId: String(stream.realitySettings?.shortId || ''),
      flow: String(settings.clients?.[0]?.flow || ''),
      enabled: member.enabled,
    };
  };

  const importNodes = async () => {
    if (!selectedNodes.length) return;
    setBusy(true); setModalError('');
    try {
      const selections = selectedNodes.map((key) => {
        const [nodeId, inboundId] = key.split('|');
        return { nodeId, inboundId };
      });
      const data = await api.post('/api/balancers/nodes/import', { selections });
      const members: ParsedMember[] = Array.isArray(data) ? data : (data as any).members || [];
      setForm((prev) => ({
        ...prev,
        members: [
          ...prev.members.filter((member) => member.address || member.uuid || member.password),
          ...members.map((member) => ({
            ...emptyMember(),
            protocol: member.protocol,
            address: member.address,
            port: String(member.port),
            uuid: member.uuid || '',
            password: member.password || '',
            security: member.security || 'none',
            sni: member.sni || '',
            publicKey: member.publicKey || '',
            shortId: member.shortId || '',
            flow: member.flow || '',
            transport: member.transport || 'tcp',
            enabled: true,
          })),
        ],
      }));
      setSelectedNodes([]);
      const applied = Array.isArray((data as any).applied) ? (data as any).applied.length : 0;
      const errors = Array.isArray((data as any).applyErrors) ? (data as any).applyErrors.length : 0;
      setNotice(errors ? `${t.balancerApplyNotice} ${t.balancerApplyErrors}: ${errors}` : `${t.balancerApplied}: ${applied}`);
    } catch (e: any) { setModalError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const checkChannels = async (row: BalancerRow) => {
    setBusy(true); setError('');
    try {
      const results = await api.post(`/api/balancers/${row.id}/check`, {});
      setCheckResults(Array.isArray(results) ? results : (results as any).results || []);
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const parseSource = async () => {
    setModalError(''); setBusy(true);
    try {
      const data = await api.post('/api/balancers/parse', { source: importSource });
      const members: ParsedMember[] = Array.isArray(data) ? data : (data as any).members || [];
      setParsed(members);
      setSelectedMembers(members.map((_, index) => index));
      if (!members.length) setModalError(t.balancerNoLinks);
    } catch (e: any) { setParsed([]); setModalError(e.message || t.balancerNoLinks); }
    finally { setBusy(false); }
  };

  const addParsed = () => {
    const chosen = parsed.filter((_, index) => selectedMembers.includes(index));
    setForm((prev) => ({
      ...prev,
      members: [
        ...prev.members.filter((member) => member.address || member.uuid || member.password),
        ...chosen.map((member) => ({
          ...emptyMember(),
          protocol: member.protocol,
          address: member.address,
          port: String(member.port),
          uuid: member.uuid || '',
          password: member.password || '',
          method: member.method || 'aes-256-gcm',
          security: member.security || 'none',
          sni: member.sni || '',
          publicKey: member.publicKey || '',
          shortId: member.shortId || '',
          flow: member.flow || '',
          transport: member.transport || 'tcp',
          path: member.path || '',
          enabled: true,
        })),
      ],
    }));
    setParsed([]); setImportSource('');
  };

  const startCreate = () => {
    setEditing(null); setForm(emptyForm()); setPreview(null); setModalError(''); setParsed([]); setImportSource('');
    setSelectedNodes([]); setShowAdvanced(false); setStep(0); setOpen(true);
  };

  const startEdit = (row: BalancerRow) => {
    setEditing(row.id);
    setForm({
      name: row.name,
      strategy: row.strategy,
      enabled: row.enabled,
      fallbackTag: row.fallbackTag,
      probeUrl: row.probeUrl,
      probeIntervalSec: String(row.probeIntervalSec),
      observatoryMode: row.observatoryMode || 'observatory',
      burstDestination: row.burstDestination || 'https://connectivitycheck.gstatic.com/generate_204',
      burstIntervalSec: String(row.burstIntervalSec || 60),
      burstSampling: String(row.burstSampling || 10),
      burstTimeoutSec: String(row.burstTimeoutSec || 5),
      domains: ((row.rule?.domain as string[]) || []).join(', '),
      ips: ((row.rule?.ip as string[]) || []).join(', '),
      port: String(row.rule?.port || ''),
      network: String(row.rule?.network || ''),
      inboundTag: Array.isArray(row.rule?.inboundTag) ? (row.rule?.inboundTag as string[]) : [],
      members: row.members.map(memberToForm),
    });
    setPreview(null); setModalError(''); setParsed([]); setImportSource(''); setSelectedNodes([]);
    setStep(null); setOpen(true);
  };

  const applyRecipe = (recipe: any) => {
    const payload = recipe.payload || {};
    setEditing(null);
    setForm({
      name: String(payload.name || ''),
      strategy: String(payload.strategy || 'roundRobin'),
      enabled: Boolean(payload.enabled),
      fallbackTag: String(payload.fallbackTag || 'direct'),
      probeUrl: String(payload.probeUrl || 'https://www.google.com/generate_204'),
      probeIntervalSec: String(payload.probeIntervalSec || 30),
      observatoryMode: String(payload.observatoryMode || 'observatory'),
      burstDestination: String(payload.burstDestination || ''),
      burstIntervalSec: String(payload.burstIntervalSec || 60),
      burstSampling: String(payload.burstSampling || 10),
      burstTimeoutSec: String(payload.burstTimeoutSec || 5),
      domains: ((payload.rule?.domain as string[]) || []).join(', '),
      ips: ((payload.rule?.ip as string[]) || []).join(', '),
      port: String(payload.rule?.port || ''),
      network: String(payload.rule?.network || ''),
      members: (payload.members || []).map((m: any) => ({
        ...emptyMember(),
        protocol: String(m.protocol || 'vless'),
        address: String(m.address || ''),
        port: String(m.port || 443),
        uuid: String(m.uuid || ''),
        password: String(m.password || ''),
        security: String(m.security || 'none'),
        sni: String(m.sni || ''),
        publicKey: String(m.publicKey || ''),
        shortId: String(m.shortId || ''),
        flow: String(m.flow || ''),
        enabled: m.enabled !== false,
      })),
      inboundTag: [],
    });
    setPreview(null); setModalError(''); setParsed([]); setImportSource(''); setSelectedNodes([]);
    // A recipe is a complete payload: skip straight to the review step.
    setShowAdvanced(true); setStep(2); setOpen(true);
  };

  const buildPayload = () => ({
    name: form.name,
    strategy: form.strategy,
    enabled: form.enabled,
    fallbackTag: form.fallbackTag,
    probeUrl: form.probeUrl,
    probeIntervalSec: Number(form.probeIntervalSec) || 30,
    observatoryMode: form.observatoryMode,
    burstDestination: form.burstDestination,
    burstIntervalSec: Number(form.burstIntervalSec) || 60,
    burstSampling: Number(form.burstSampling) || 10,
    burstTimeoutSec: Number(form.burstTimeoutSec) || 5,
    rule: {
      ...(form.inboundTag.length ? { inboundTag: form.inboundTag } : {}),
      ...(splitList(form.domains).length ? { domain: splitList(form.domains) } : {}),
      ...(splitList(form.ips).length ? { ip: splitList(form.ips) } : {}),
      ...(form.port ? { port: form.port } : {}),
      ...(form.network ? { network: form.network } : {}),
    },
    members: form.members.map((member) => ({
      ...(member.id ? { id: member.id } : {}),
      protocol: member.protocol,
      address: member.address,
      port: Number(member.port) || 443,
      uuid: member.uuid,
      password: member.password,
      method: member.method,
      security: member.security,
      transport: member.transport,
      sni: member.sni,
      path: member.path,
      ...(member.security === 'reality' ? { publicKey: member.publicKey.trim(), shortId: member.shortId.trim() } : {}),
      ...(member.protocol === 'vless' ? { flow: member.flow } : {}),
      enabled: member.enabled,
    })),
  });

  const describeResult = (created: any, wasEdit: boolean) => {
    const parts = [wasEdit ? t.saved : t.balancerCreated];
    const entry = Array.isArray(created?.entry) ? created.entry.length : 0;
    if (entry) parts.push(t.balancerEntryCreated.replace('{count}', String(entry)));
    const applied = Array.isArray(created?.applied) ? created.applied.length : 0;
    const failed = Array.isArray(created?.applyErrors) ? created.applyErrors.length : 0;
    if (applied) parts.push(`${t.balancerApplied} ${applied}`);
    if (failed) parts.push(`${t.balancerApplyErrors} ${failed}`);
    return parts.join(' · ');
  };

  /** The review step must show real latency numbers, so probe right after creation. */
  const autoCheck = async (id: string) => {
    try {
      const results = await api.post(`/api/balancers/${id}/check`, {});
      setCheckResults(Array.isArray(results) ? results : (results as any).results || []);
    } catch {
      // A failed probe must never hide the balancer that was just created.
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    // Enter on an earlier step just moves the wizard forward.
    if (step !== null && step < 2) { setStep(step + 1); return; }
    setBusy(true); setModalError(''); setNotice('');
    try {
      const entryNodeIds = [...new Set(selectedNodes.map((key) => key.split('|')[0]))];
      const created: any = !editing && entryNodeIds.length
        // One request: entry inbounds on the chosen nodes plus members imported from them.
        ? await api.post('/api/balancers/quick', { name: form.name, strategy: form.strategy, nodeIds: entryNodeIds })
        : editing
          ? await api.patch(`/api/balancers/${editing}`, buildPayload())
          : await api.post('/api/balancers', buildPayload());
      setOpen(false);
      setStep(null);
      setNotice(describeResult(created, Boolean(editing)));
      await load();
      if (!editing && created?.id) void autoCheck(created.id);
    } catch (e: any) { setModalError(e.message); } finally { setBusy(false); }
  };

  const showPreview = async () => {
    if (!editing) return;
    setBusy(true); setModalError('');
    try {
      setPreview(await api.post(`/api/balancers/${editing}/preview`, {}));
    } catch (e: any) { setModalError(e.message); } finally { setBusy(false); }
  };

  const toggle = async (row: BalancerRow) => {
    try {
      await api.patch(`/api/balancers/${row.id}`, { enabled: !row.enabled });
      await load();
    } catch (e: any) { setError(e.message); }
  };

  const remove = async (row: BalancerRow) => {
    if (!window.confirm(`${t.delete}? ${row.name}`)) return;
    try {
      await api.delete(`/api/balancers/${row.id}`);
      await load();
    } catch (e: any) { setError(e.message); }
  };

  const updateMember = (index: number, patch: Partial<MemberForm>) =>
    setForm((current) => ({ ...current, members: current.members.map((item, i) => i === index ? { ...item, ...patch } : item) }));

  const hint = (ru: string, en: string) => (lang === 'ru' ? ru : en);

  const strategyLabel = (strategy: string) => {
    const key: Record<string, string> = {
      random: 'balancerStrategyRandom', roundRobin: 'balancerStrategyEven',
      leastPing: 'balancerStrategyFastest', leastLoad: 'balancerStrategyLeastLoad',
    };
    return (t as any)[key[strategy]] || strategy;
  };

  const strategyHint = (strategy: string) => {
    const key: Record<string, string> = {
      random: 'balancerHelpRandom', roundRobin: 'balancerHelpRoundRobin',
      leastPing: 'balancerHelpLeastPing', leastLoad: 'balancerHelpLeastLoad',
    };
    return (t as any)[key[strategy]] || '';
  };

  return (
    <>
      <PageHeader
        eyebrow={t.infrastructure}
        title={t.balancers}
        subtitle={t.balancersSubtitle}
        icon="zap"
        actions={
          <>
            <HelpButton title={t.help}>
              <p>{lang === 'ru' ? 'Балансировщик распределяет трафик между исходящими подключениями. Выберите стратегию, добавьте участников и, при необходимости, задайте правило — например, домены для балансировки. Xray сгенерирует routing.balancers и observatory.' : 'A balancer distributes traffic across outbound connections. Pick a strategy, add members and optionally a rule such as domains to balance. Xray generates routing.balancers and observatory.'}</p>
              <p>{lang === 'ru' ? 'random и roundRobin работают без проверки доступности; leastPing и leastLoad требуют observatory и используют Probe URL.' : 'random and roundRobin work without probing; leastPing and leastLoad require observatory and use the Probe URL.'}</p>
            </HelpButton>
            <Button icon="plus" variant="primary" onClick={startCreate}>{t.balancerNew}</Button>
          </>
        }
      />

      {error && <Alert className="mb-4">{error}</Alert>}
      {notice && <Alert tone="success" className="mb-4">{notice}</Alert>}

      {loading ? (
        <Card className="py-16 text-center text-xs text-muted">{t.loading}</Card>
      ) : !rows.length ? (
        <Card className="py-16 text-center text-xs text-subtle">{t.noData}</Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {rows.map((row) => (
            <Card key={row.id} className="node-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-brand/30 bg-brand/10 text-brand"><Icon name="zap" size={16} /></div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-fg">{row.name}</p>
                      <Badge tone="brand">{row.strategy}</Badge>
                      <Badge tone={row.enabled ? 'success' : 'neutral'} dot>{row.enabled ? t.enabled : t.disabled}</Badge>
                    </div>
                    <p className="mono mt-0.5 text-[10px] text-subtle">{row.id.slice(0, 12)} · fallback: {row.fallbackTag}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  <IconButton icon="activity" label={t.balancerCheck} onClick={() => void checkChannels(row)} />
                  <IconButton icon="power" label={row.enabled ? t.disable : t.enable} onClick={() => toggle(row)} />
                  <IconButton icon="edit" label={t.edit} onClick={() => startEdit(row)} />
                  <IconButton icon="trash" label={t.delete} tone="danger" onClick={() => remove(row)} />
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-[10px] text-muted">
                <span>{t.balancerMembers}: {row.members.length}</span>
                <span>·</span>
                <span>{t.balancerProbeInterval}: {row.probeIntervalSec}s</span>
                <span>·</span>
                <span>{row.observatoryMode === 'burstObservatory' ? 'burst' : 'observatory'}</span>
                {row.rule && Object.keys(row.rule).length > 0 && <><span>·</span><span>{t.balancerRule}: {Object.keys(row.rule).join(', ')}</span></>}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? `${t.edit}: ${form.name}` : t.balancerNew}
        subtitle={t.balancersSubtitle}
        icon={<Icon name="zap" size={16} />}
        size="xl"
        footer={
          step === null ? (
            <>
              <Button onClick={() => setOpen(false)}>{t.cancel}</Button>
              {editing && <Button icon="code" onClick={showPreview} loading={busy}>{t.balancerPreview}</Button>}
              <Button variant="primary" icon="check" form="balancer-form" loading={busy}>{t.save}</Button>
            </>
          ) : (
            <>
              <Button icon={step === 0 ? undefined : 'chevronLeft'} onClick={() => (step === 0 ? setOpen(false) : setStep(step - 1))}>
                {step === 0 ? t.cancel : t.previous}
              </Button>
              {step < 2 ? (
                <Button variant="primary" icon="chevronRight" disabled={!form.name.trim()} onClick={() => setStep(step + 1)}>
                  {t.next}
                </Button>
              ) : (
                <Button variant="primary" icon="check" form="balancer-form" loading={busy}>{t.create}</Button>
              )}
            </>
          )
        }
      >
        <Alert className="mb-4">{modalError}</Alert>
        {step !== null && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/40 px-3 py-2">
            <div className="flex flex-wrap items-center gap-3">
              {[t.balancerStepBasics, t.balancerStepNodes, t.balancerStepReview].map((label, index) => (
                <span key={label} className={`flex items-center gap-1.5 text-[11px] ${index === step ? 'font-semibold text-fg' : 'text-subtle'}`}>
                  <span className={`grid h-4 w-4 place-items-center rounded-full text-[9px] ${index === step ? 'bg-brand text-white' : index < step ? 'bg-brand/25 text-brand' : 'border border-line'}`}>{index + 1}</span>
                  {label}
                </span>
              ))}
            </div>
            <span className="text-[10px] text-muted">{t.balancerStep.replace('{current}', String(step + 1)).replace('{total}', '3')}</span>
          </div>
        )}
        {(step === null || step === 2) && (
        <div className="mb-4 rounded-lg border border-line bg-surface-2/40 p-3">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">{t.balancerImport}</p>
          <div className="flex items-start gap-2">
            <textarea
              className="field min-h-[64px] flex-1"
              placeholder={t.balancerImportPlaceholder}
              value={importSource}
              onChange={(e) => setImportSource(e.target.value)}
            />
            <Button icon="check" loading={busy} disabled={!importSource.trim()} onClick={() => void parseSource()}>{t.balancerParse}</Button>
          </div>
          <p className="mt-1 text-[10px] text-muted">{t.balancerImportHint}</p>
          {parsed.length > 0 && (
            <div className="mt-3 space-y-1">
              <p className="text-[11px] text-subtle">{t.balancerFound.replace('{count}', String(parsed.length))}</p>
              {parsed.map((item, index) => (
                <label key={index} className="flex items-center gap-2 rounded border border-line px-2 py-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={selectedMembers.includes(index)}
                    onChange={(e) => setSelectedMembers((prev) => e.target.checked ? [...prev, index] : prev.filter((i) => i !== index))}
                  />
                  <span className="font-medium text-fg">{item.name}</span>
                  <span className="mono text-[10px] text-muted">{item.protocol} · {item.address}:{item.port}</span>
                </label>
              ))}
              <Button size="sm" variant="primary" icon="plus" onClick={addParsed}>{t.balancerAddSelected}</Button>
            </div>
          )}
        </div>
        )}
        {(step === null || step === 1) && nodeSources.length > 0 && (
          <div className="mb-4 rounded-lg border border-line bg-surface-2/40 p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">{t.balancerOurNodes}</p>
            <div className="space-y-1">
              {nodeSources.flatMap((node) => node.inbounds.map((inbound) => {
                const key = `${node.id}|${inbound.id}`;
                return (
                  <label key={key} className="flex items-center gap-2 rounded border border-line px-2 py-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={selectedNodes.includes(key)}
                      onChange={(e) => setSelectedNodes((prev) => e.target.checked ? [...prev, key] : prev.filter((item) => item !== key))}
                    />
                    <span className="font-medium text-fg">{node.name} / {inbound.tag}</span>
                    <span className="mono text-[10px] text-muted">{inbound.protocol} · {node.address}:{inbound.port}</span>
                  </label>
                );
              }))}
            </div>
            {step === null ? (
              <div className="mt-2 flex items-center gap-2">
                <Button size="sm" variant="primary" icon="plus" disabled={!selectedNodes.length} loading={busy} onClick={() => void importNodes()}>{t.balancerAddSelected}</Button>
                <span className="text-[10px] text-muted">{t.balancerUseNodes}</span>
              </div>
            ) : (
              <div className="mt-2 space-y-1">
                <p className="text-[10px] text-muted">{t.balancerEntryHint}</p>
                {!selectedNodes.length && <p className="text-[10px] text-subtle">{t.balancerEntryOrManual}</p>}
              </div>
            )}
          </div>
        )}
        {step === 1 && nodeSources.length === 0 && (
          <p className="mb-4 text-center text-xs text-subtle">{t.noData}</p>
        )}
        {(step === null || step === 0) && recipes.length > 0 && (
          <div className="mb-4 rounded-lg border border-line bg-surface-2/40 p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">{lang === 'ru' ? 'Готовые рецепты' : 'Ready recipes'}</p>
            <div className="flex flex-wrap gap-2">
              {recipes.map((recipe) => (
                <button type="button" key={recipe.id} onClick={() => applyRecipe(recipe)}
                  title={recipe.description}
                  className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted transition hover:border-brand/40 hover:text-fg">
                  {recipe.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <form id="balancer-form" onSubmit={save} className="space-y-5">
          {(step === 0 || step === null) && (
            <>
              <div className={step === 0 ? 'grid gap-4' : 'grid gap-4 sm:grid-cols-2'}>
                <Field label={t.name} hint={hint('Имя балансировщика, видно в конфиге Xray','Balancer name shown in the Xray config')}><input className="field" autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field>
                {step === null && (
                  <Field label={t.balancerFallback} hint={hint('Куда направить трафик, если все участники недоступны','Where to send traffic when no member is healthy')}>
                    <select className="field" value={form.fallbackTag} onChange={(e) => setForm({ ...form, fallbackTag: e.target.value })}>
                      <option value="direct">direct</option><option value="blocked">blocked</option>
                    </select>
                  </Field>
                )}
              </div>

              <div>
                <span className="text-[11px] font-medium text-subtle">{t.balancerStrategy}</span>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {STRATEGIES.map((strategy) => (
                    <button key={strategy} type="button" aria-pressed={form.strategy === strategy} onClick={() => setForm({ ...form, strategy })}
                      className={`rounded-lg border px-3 py-2 text-left transition ${form.strategy === strategy ? 'border-brand/50 bg-brand/10' : 'border-line bg-surface-2 hover:border-brand/30'}`}>
                      <span className="block text-xs font-semibold text-fg">{strategyLabel(strategy)}</span>
                      <span className="mt-0.5 block text-[10px] text-muted">{strategyHint(strategy)}</span>
                    </button>
                  ))}
                </div>
              </div>

              {step === 0 && <p className="text-[10px] text-muted">{t.balancerWizardHint}</p>}
            </>
          )}

          {step === 2 && (
            <div className="rounded-lg border border-line bg-surface-2/40 p-3">
              <dl className="grid gap-x-4 gap-y-2 text-[11px] sm:grid-cols-2">
                <div className="flex justify-between gap-2"><dt className="text-subtle">{t.name}</dt><dd className="truncate text-fg">{form.name}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-subtle">{t.balancerStrategy}</dt><dd className="text-fg">{strategyLabel(form.strategy)}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-subtle">{t.balancerEntrySummary}</dt>
                  <dd className="text-fg">{selectedNodes.length ? [...new Set(selectedNodes.map((key) => key.split('|')[0]))].length : '—'}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-subtle">{t.balancerExitSummary}</dt>
                  <dd className="text-fg">{selectedNodes.length ? [...new Set(selectedNodes.map((key) => key.split('|')[0]))].length : form.members.filter((member) => member.address).length}</dd></div>
              </dl>
              {selectedNodes.length > 0 && <p className="mt-2 text-[10px] text-muted">{t.balancerEntryHint}</p>}
              {!selectedNodes.length && <p className="mt-2 text-[10px] text-subtle">{t.balancerNoNodes}</p>}
            </div>
          )}

          {(step === null || step === 2) && (
            <button type="button" onClick={() => setShowAdvanced((value) => !value)} className="flex w-full items-center justify-between rounded-lg border border-line bg-surface-2/40 px-3 py-2 text-xs text-muted transition hover:border-brand/30">
              {t.balancerAdvanced}
              <Icon name="chevronDown" size={14} className={showAdvanced ? 'rotate-180' : ''} />
            </button>
          )}
          {(step === null || step === 2) && showAdvanced && <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.balancerProbe} hint={hint('URL для проверки доступности участников','URL used to probe member availability')}><input className="field" value={form.probeUrl} onChange={(e) => setForm({ ...form, probeUrl: e.target.value })} /></Field>
            <Field label={t.balancerProbeInterval} hint={hint('Как часто проверять участников, секунды','How often to probe members, seconds')}><input className="field" type="number" min={10} max={3600} value={form.probeIntervalSec} onChange={(e) => setForm({ ...form, probeIntervalSec: e.target.value })} /></Field>
            <Field label={t.balancerObservatoryMode} hint={hint('Обычные пробы или короткие пакетные замеры','Regular probing or short burst measurements')}>
              <select className="field" value={form.observatoryMode} onChange={(e) => setForm({ ...form, observatoryMode: e.target.value })}>
                <option value="observatory">observatory</option>
                <option value="burstObservatory">burstObservatory</option>
              </select>
            </Field>
            {form.observatoryMode === 'burstObservatory' && (
              <>
                <Field label={t.balancerBurstDestination} hint={hint('Цель для burst-проб','Destination for burst probes')}><input className="field" value={form.burstDestination} onChange={(e) => setForm({ ...form, burstDestination: e.target.value })} /></Field>
                <Field label={t.balancerBurstInterval} hint={hint('Интервал burst-проб, секунды','Burst probe interval, seconds')}><input className="field" type="number" min={10} max={3600} value={form.burstIntervalSec} onChange={(e) => setForm({ ...form, burstIntervalSec: e.target.value })} /></Field>
                <Field label={t.balancerBurstSampling} hint={hint('Сколько замеров в одной серии','Samples per burst')}><input className="field" type="number" min={1} max={50} value={form.burstSampling} onChange={(e) => setForm({ ...form, burstSampling: e.target.value })} /></Field>
                <Field label={t.balancerBurstTimeout} hint={hint('Таймаут одного замера, секунды','Single probe timeout, seconds')}><input className="field" type="number" min={1} max={60} value={form.burstTimeoutSec} onChange={(e) => setForm({ ...form, burstTimeoutSec: e.target.value })} /></Field>
              </>
            )}
            {step === null && (
              <>
                <Field label="Domains" hint={hint('Домены, которые пойдут через балансировщик; geosite:* поддерживается','Domains routed through the balancer; geosite:* supported')}><input className="field" placeholder="example.com, geosite:google" value={form.domains} onChange={(e) => setForm({ ...form, domains: e.target.value })} /></Field>
                <Field label="IP / CIDR" hint={hint('IP и подсети для правила маршрутизации','IPs and CIDRs for the routing rule')}><input className="field" placeholder="0.0.0.0/0" value={form.ips} onChange={(e) => setForm({ ...form, ips: e.target.value })} /></Field>
                <Field label={t.port} hint={hint('Порты через запятую или диапазон','Comma-separated ports or a range')}><input className="field" placeholder="443,1000-2000" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} /></Field>
                <Field label="Network" hint={hint('tcp, udp или tcp,udp','tcp, udp or tcp,udp')}><input className="field" placeholder="tcp,udp" value={form.network} onChange={(e) => setForm({ ...form, network: e.target.value })} /></Field>
              </>
            )}
          </div>}

          {step === 2 && !selectedNodes.length && (
            <div className="space-y-4">
              <SectionTitle title={t.balancerRule} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Domains" hint={hint('Домены, которые пойдут через балансировщик; geosite:* поддерживается','Domains routed through the balancer; geosite:* supported')}><input className="field" placeholder="example.com, geosite:google" value={form.domains} onChange={(e) => setForm({ ...form, domains: e.target.value })} /></Field>
                <Field label="IP / CIDR" hint={hint('IP и подсети для правила маршрутизации','IPs and CIDRs for the routing rule')}><input className="field" placeholder="0.0.0.0/0" value={form.ips} onChange={(e) => setForm({ ...form, ips: e.target.value })} /></Field>
                <Field label={t.port} hint={hint('Порты через запятую или диапазон','Comma-separated ports or a range')}><input className="field" placeholder="443,1000-2000" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} /></Field>
                <Field label="Network" hint={hint('tcp, udp или tcp,udp','tcp, udp or tcp,udp')}><input className="field" placeholder="tcp,udp" value={form.network} onChange={(e) => setForm({ ...form, network: e.target.value })} /></Field>
              </div>
              {!form.domains && !form.ips && !form.port && !form.network && !form.inboundTag.length && (
                <p className="text-[10px] text-muted">{t.balancerNoRule}</p>
              )}
            </div>
          )}

          {(step === null || (step === 2 && !selectedNodes.length)) && (
          <div>
            <SectionTitle
              title={t.balancerMembers}
              action={<Button size="sm" icon="plus" onClick={() => setForm({ ...form, members: [...form.members, emptyMember()] })}>{t.balancerAddMember}</Button>}
            />
            {!form.members.length && <p className="py-3 text-center text-xs text-subtle">{t.balancerNoMembers}</p>}
            <div className="space-y-3">
              {form.members.map((member, index) => (
                <div key={index} className="rounded-lg border border-line bg-surface-2/40 p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge tone="cyan">#{index + 1}</Badge>
                      <button type="button" onClick={() => setMemberAdvanced((prev) => ({ ...prev, [index]: !prev[index] }))} className="text-[10px] text-muted underline hover:text-fg">{t.balancerAdvanced}</button>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-1.5 text-[10px] text-muted">
                        <input type="checkbox" checked={member.enabled} onChange={(e) => updateMember(index, { enabled: e.target.checked })} />
                        {t.enabled}
                      </label>
                      <Button size="sm" variant="danger" icon="trash" onClick={() => setForm({ ...form, members: form.members.filter((_, i) => i !== index) })}>{t.delete}</Button>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label={t.protocol} hint={hint('Протокол исходящего подключения участника','Outbound protocol of the member')}>
                      <select className="field" value={member.protocol} onChange={(e) => updateMember(index, { protocol: e.target.value })}>
                        {PROTECTED_PROTOCOLS.map((protocol) => <option key={protocol}>{protocol}</option>)}
                      </select>
                    </Field>
                    <Field label={t.balancerAddress} hint={hint('Домен или IP сервера участника','Member server domain or IP')}><input className="field" value={member.address} onChange={(e) => updateMember(index, { address: e.target.value })} /></Field>
                    <Field label={t.balancerPort} hint={hint('Порт сервера участника, 1–65535','Member server port, 1–65535')}><input className="field" type="number" min={1} max={65535} value={member.port} onChange={(e) => updateMember(index, { port: e.target.value })} /></Field>
                    <Field label={t.balancerUuid} hint={hint('UUID клиента для VLESS/VMess','Client UUID for VLESS/VMess')}><input className="field" value={member.uuid} onChange={(e) => updateMember(index, { uuid: e.target.value })} /></Field>
                    <Field label={t.balancerPassword} hint={hint('Пароль для Trojan/Shadowsocks','Password for Trojan/Shadowsocks')}><input className="field" type="password" value={member.password} onChange={(e) => updateMember(index, { password: e.target.value })} /></Field>
                    {memberAdvanced[index] && (
                      <>
                    <Field label={t.balancerMethod} hint={hint('Шифр Shadowsocks, например aes-256-gcm','Shadowsocks cipher, e.g. aes-256-gcm')}><input className="field" value={member.method} onChange={(e) => updateMember(index, { method: e.target.value })} /></Field>
                    <Field label={t.balancerSecurity} hint={hint('Шифрование транспорта: none, tls или reality','Transport security: none, tls or reality')}>
                      <select className="field" value={member.security} onChange={(e) => updateMember(index, { security: e.target.value })}>
                        <option value="none">none</option><option value="tls">tls</option><option value="reality">reality</option>
                      </select>
                    </Field>
                    <Field label={t.balancerTransport} hint={hint('Транспорт: tcp, ws, grpc и т.д.','Transport: tcp, ws, grpc, etc.')}><input className="field" value={member.transport} onChange={(e) => updateMember(index, { transport: e.target.value })} /></Field>
                    <Field label={t.balancerSni} hint={hint('Имя сервера для TLS/REALITY','Server name for TLS/REALITY')}><input className="field" value={member.sni} onChange={(e) => updateMember(index, { sni: e.target.value })} /></Field>
                    {member.security === 'reality' && (
                      <>
                        <Field label="REALITY public key" hint={hint('Публичный ключ (pbk) подключения на ноде-выходе. Есть в ссылке vless://…&pbk=…','Public key (pbk) of the exit node inbound, found in the vless:// link as pbk=…')}><input className="field font-mono" required value={member.publicKey} onChange={(e) => updateMember(index, { publicKey: e.target.value })} /></Field>
                        <Field label="REALITY shortId" hint={hint('Short ID (sid) из ссылки подключения, до 16 hex-символов','Short ID (sid) from the connection link, up to 16 hex chars')}><input className="field font-mono" value={member.shortId} onChange={(e) => updateMember(index, { shortId: e.target.value })} /></Field>
                      </>
                    )}
                    {member.protocol === 'vless' && (
                      <Field label="Flow" hint={hint('xtls-rprx-vision — если подключение на выходе использует Vision (так создаёт мастер)','xtls-rprx-vision if the exit inbound uses Vision (wizard default)')}>
                        <select className="field" value={member.flow} onChange={(e) => updateMember(index, { flow: e.target.value })}>
                          <option value="">none</option><option value="xtls-rprx-vision">xtls-rprx-vision</option>
                        </select>
                      </Field>
                    )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          )}

          {preview && <CodeBlock>{String(JSON.stringify(preview, null, 2))}</CodeBlock>}
        </form>
      </Modal>

      <Modal open={checkResults !== null} onClose={() => setCheckResults(null)} title={t.balancerCheckResults} icon={<Icon name="activity" size={16} />}>
        <div className="space-y-2">
          {(checkResults || []).map((result: any, index: number) => (
            <div key={index} className="flex items-center justify-between gap-2 rounded border border-line px-3 py-2 text-xs">
              <span className="mono truncate text-muted">{result.address}:{result.port}</span>
              <span className={result.ok ? 'text-success' : 'text-danger'}>
                {result.ok ? `${t.enabled}${result.status ? ` · HTTP ${result.status}` : ''} · ${result.latencyMs ?? 0} ms${result.via ? ` · ${result.via}` : ''}` : (result.error || t.disabled)}
              </span>
            </div>
          ))}
        </div>
      </Modal>
    </>
  );
}
