// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useEffect, useMemo, useState } from 'react';
import { api, isLoggedIn } from '../../lib/api';
import { COUNTRIES } from '../../lib/countries';
import { useLang } from '../../lib/i18n';
import { APP_VERSION } from '../../lib/version';
import { Icon } from '../../components/icons';
import { lazyChart } from '../../components/lazy-chart';
import {
  Alert, Badge, Button, Card, CodeBlock, Field, HelpButton, IconButton, Modal, PageHeader,
  ProgressBar, SectionTitle, StatusBadge, Toggle, formatBytes,
} from '../../components/ui';

const ResponsiveContainer = lazyChart('ResponsiveContainer');
const AreaChart = lazyChart('AreaChart');
const Area = lazyChart('Area');
const XAxis = lazyChart('XAxis');
const YAxis = lazyChart('YAxis');
const Tooltip = lazyChart('Tooltip');
const CartesianGrid = lazyChart('CartesianGrid');

type NodeGeo = { countryCode: string | null; city: string | null; ip: string | null; asn: string | null; checkedAt: string };
type NodeMetricRow = {
  cpu: number; ram: number; disk: number;
  trafficUp: string; trafficDown: string; connections: number; createdAt: string;
  xrayStatus?: string | null;
};
type NodeRow = {
  id: string; name: string; address: string; port: number; status: string;
  extraIpv4Addresses?: string[] | null;
  extraIpv4InSubscription?: boolean;
  location?: string | null; geo?: NodeGeo | null; metrics?: NodeMetricRow[];
  agentVersion?: string | null;
  agentOutdated?: boolean;
  agentUpdateAvailable?: boolean;
  lastError?: string | null;
  domain?: string | null;
  jumpNodeId?: string | null;
  reachability?: 'direct' | 'jump';
  ipv6Enabled?: boolean;
  ipv6Address?: string | null;
  ipv6Addresses?: string[] | null;
  ipv6VerifiedAt?: string | null;
  ipv6LastError?: string | null;
  clientIpv6Enabled?: boolean;
  protectEntryIp?: boolean;
  trafficRole?: "entry" | "egress" | "mixed" | null;
};
type AgentForm = {
  host: string;
  port: number | string;
  username: string;
  password: string;
  privateKey: string;
  passphrase: string;
  hostKeyFingerprint: string;
  useSudo: boolean;
  targetVersion: string;
};
type AgentUpdateResult = { updated?: boolean; error?: string; output?: string };
type RevisionRow = { id: string; version: number; applied: boolean; createdAt: string };
type LogEntry = { timestamp: string; level: string; message: string };
type NodeLogs = { nodeId: string; logs: LogEntry[] };

type NodeHealth = {
  nodeId: string;
  status: string;
  online: boolean;
  lastSeenAt: string | null;
  lastError: string | null;
  latestMetric: {
    cpu: number;
    ram: number;
    disk: number;
    trafficUp: string;
    trafficDown: string;
    connections: number;
    createdAt: string;
  } | null;
};

export default function NodesPage() {
  const { t, lang } = useLang();
  const [nodes, setNodes] = useState<NodeRow[]>([]);
  const [pings, setPings] = useState<Record<string, number | null>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [modalError, setModalError] = useState('');
  const [uiSettings, setUiSettings] = useState<{ autoRefresh?: boolean; metricsEnabled?: boolean }>({});
  const [updatingAgentId, setUpdatingAgentId] = useState<string | null>(null);
  const [busyNode, setBusyNode] = useState<{ id: string; label: string } | null>(null);
  const [ipv6Node, setIpv6Node] = useState<NodeRow | null>(null);
  const [ipv6Addresses, setIpv6Addresses] = useState<string[]>([]);
  const [ipv6Selected, setIpv6Selected] = useState('');
  const [ipv6Check, setIpv6Check] = useState<any>(null);
  const [ipv6Busy, setIpv6Busy] = useState(false);
  const [clientIpv6, setClientIpv6] = useState(true);
  const [revisionsNode, setRevisionsNode] = useState<NodeRow | null>(null);
  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [revisionsLoading, setRevisionsLoading] = useState(false);
  const [configAudit, setConfigAudit] = useState<any[] | null>(null);
  const [configAuditLoading, setConfigAuditLoading] = useState(false);
  const [logsNode, setLogsNode] = useState<NodeRow | null>(null);
  const [logsData, setLogsData] = useState<NodeLogs | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [editNodeId, setEditNodeId] = useState<string | null>(null);
  const [editData, setEditData] = useState<any>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [metricsNode, setMetricsNode] = useState<NodeRow | null>(null);
  const [metricsData, setMetricsData] = useState<any>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsLogs, setMetricsLogs] = useState<any>(null);
  const [metricsLogsLoading, setMetricsLogsLoading] = useState(false);
  const [checkNode, setCheckNode] = useState<NodeRow | null>(null);
  const [checkData, setCheckData] = useState<any>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkStep, setCheckStep] = useState(0);
  const [search, setSearch] = useState('');
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [agentNode, setAgentNode] = useState<NodeRow | null>(null);
  const [agentForm, setAgentForm] = useState<AgentForm | null>(null);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentResult, setAgentResult] = useState<AgentUpdateResult | null>(null);

  const countryNames = useMemo(
    () => new Intl.DisplayNames([lang === 'ru' ? 'ru' : 'en'], { type: 'region' }),
    [lang],
  );
  const flagFor = (code?: string | null) => COUNTRIES.find((c) => c.code === code)?.flag || '';

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await api.get('/api/nodes');
      setNodes(Array.isArray(data) ? data : data.data || []);
      setLastUpdated(Date.now());
      if (!silent) setError('');
    } catch (e: any) {
      if (!silent) setError(e.message);
    } finally {
      if (!silent) setLoading(false);
    }
    // Пинг до агента может ждать таймаут, поэтому не задерживаем показ списка.
    api.get('/api/nodes/pings')
      .then((latency) => {
        setPings(latency && typeof latency === 'object' ? latency as Record<string, number | null> : {});
        setLastUpdated(Date.now());
      })
      .catch(() => {});
  };

  useEffect(() => {
    try {
      const stored = localStorage.getItem('xss_settings');
      if (stored) setUiSettings(JSON.parse(stored));
    } catch {}
  }, []);

  useEffect(() => {
    if (!isLoggedIn()) {
      window.location.href = '/login';
      return;
    }
    load();
    // Метрики и пинг обновляем каждые 15 секунд, как их присылает агент.
    if (uiSettings.autoRefresh === false) return () => {};
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      load(true);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [uiSettings.autoRefresh]);

  const openAgentUpdate = (node: NodeRow) => {
    setAgentNode(node);
    setAgentResult(null);
    setAgentForm({
      host: node.address,
      port: 22,
      username: 'root',
      password: '',
      privateKey: '',
      passphrase: '',
      hostKeyFingerprint: '',
      useSudo: true,
      targetVersion: APP_VERSION,
    });
  };

  const submitAgentUpdate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!agentNode || !agentForm) return;
    setAgentBusy(true);
    setAgentResult(null);
    try {
      const payload: Record<string, unknown> = {
        host: agentForm.host,
        port: Number(agentForm.port) || 22,
        username: agentForm.username,
        hostKeyFingerprint: agentForm.hostKeyFingerprint,
        useSudo: agentForm.useSudo,
        targetVersion: agentForm.targetVersion || undefined,
      };
      if (agentForm.password) payload.password = agentForm.password;
      if (agentForm.privateKey) payload.privateKey = agentForm.privateKey;
      if (agentForm.passphrase) payload.passphrase = agentForm.passphrase;
      const result = await api.post(`/api/node-provision/${agentNode.id}/update`, payload);
      setAgentResult(result);
      if (result?.updated) await load();
    } catch (e: any) {
      setAgentResult({ updated: false, error: e.message });
    } finally {
      setAgentBusy(false);
    }
  };

  const openIpv6 = async (node: NodeRow) => {
    setIpv6Node(node);
    setIpv6Selected(node.ipv6Address || '');
    setClientIpv6(node.clientIpv6Enabled !== false);
    setIpv6Check(null);
    setModalError('');
    setIpv6Busy(true);
    try {
      const data: any = await api.get(`/api/nodes/${node.id}/ipv6/addresses`);
      const addresses: string[] = Array.isArray(data) ? data : data.addresses || [];
      setIpv6Addresses(addresses);
      setIpv6Selected((current) => current || addresses[0] || '');
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setIpv6Busy(false);
    }
  };

  const checkIpv6 = async () => {
    if (!ipv6Node || !ipv6Selected) return;
    setIpv6Busy(true);
    try {
      setIpv6Check(await api.post(`/api/nodes/${ipv6Node.id}/ipv6/check`, { address: ipv6Selected }));
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setIpv6Busy(false);
    }
  };

  const saveClientIpv6 = async (enabled: boolean) => {
    if (!ipv6Node) return;
    setClientIpv6(enabled);
    setIpv6Busy(true);
    setModalError('');
    try {
      await api.patch(`/api/nodes/${ipv6Node.id}/client-ipv6`, { enabled });
      setNotice(t.clientIpv6Changed);
      await load();
    } catch (e: any) {
      setModalError(e.message);
      setClientIpv6(!enabled);
    } finally {
      setIpv6Busy(false);
    }
  };

  const saveIpv6 = async (enabled: boolean) => {
    if (!ipv6Node) return;
    setIpv6Busy(true);
    setModalError('');
    try {
      await api.post(`/api/nodes/${ipv6Node.id}/ipv6`, { enabled, address: enabled ? ipv6Selected : null });
      setIpv6Node(null);
      setNotice(t.saved);
      await load();
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setIpv6Busy(false);
    }
  };

  const updateAgentLatest = async (node: NodeRow) => {
    setUpdatingAgentId(node.id);
    setError('');
    setNotice('');
    try {
      const result = await api.post<any>(`/api/node-provision/${node.id}/update-latest`, {});
      await load(true);
      if (result?.updated) {
        setNotice(`${t.updateAgentDone}: ${node.name} → ${result.targetVersion || ''}`);
      } else {
        setError(result?.output || result?.error || t.updateAgentFailed);
      }
    } catch (e: any) {
      setError(e.message || t.updateAgentFailed);
    } finally {
      setUpdatingAgentId(null);
    }
  };

  const runNodeAction = async (node: NodeRow, label: string, action: () => Promise<unknown>) => {
    setBusyNode({ id: node.id, label });
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(`${label}: ${node.name} — OK`);
    } catch (e: any) {
      setError(e.message || `${label}: ${node.name}`);
    } finally {
      setBusyNode(null);
    }
  };

  const apply = async (id: string) => {
    try {
      const audit: any = await api.get(`/api/nodes/${id}/config-audit`);
      const warnings = Array.isArray(audit?.warnings) ? audit.warnings : [];
      const critical = warnings.filter((w: any) => w.level === 'critical');
      if (critical.length && !confirm(`Config audit: ${critical.length} critical warning(s). Apply anyway?\n${critical.map((w: any) => w.code).join(', ')}`)) {
        throw new Error('Apply cancelled: config audit has critical warnings');
      }
    } catch (e: any) {
      if (String(e?.message || '').startsWith('Apply cancelled')) throw e;
      // Audit endpoint failure should not block apply; surface as notice.
      setNotice(`Config audit unavailable: ${e?.message || 'unknown error'}`);
    }
    await api.post(`/api/nodes/${id}/apply`, {});
    await load();
  };

  const restart = async (id: string) => {
    await api.post(`/api/nodes/${id}/restart`, {});
    await load();
  };

  const remove = async (node: NodeRow) => {
    if (!confirm(`${node.name}\n\n${t.nodeDeleteConfirm}`)) return;
    try {
      await api.delete(`/api/nodes/${node.id}`);
      await load();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const openRevisions = async (node: NodeRow) => {
    setRevisionsNode(node);
    setRevisions([]);
    setConfigAudit(null);
    setModalError('');
    setRevisionsLoading(true);
    try {
      const data = await api.get(`/api/nodes/${node.id}/revisions`);
      setRevisions(Array.isArray(data) ? data : data.data || []);
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setRevisionsLoading(false);
    }
  };

  const runConfigAudit = async () => {
    if (!revisionsNode) return;
    setConfigAuditLoading(true);
    setModalError('');
    try {
      const data = await api.get(`/api/nodes/${revisionsNode.id}/config-audit`);
      setConfigAudit(Array.isArray(data?.warnings) ? data.warnings : []);
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setConfigAuditLoading(false);
    }
  };

  const applyRevision = async (revisionId: string) => {
    if (!revisionsNode) return;
    let audit = configAudit;
    if (!audit) {
      try {
        const data: any = await api.get(`/api/nodes/${revisionsNode.id}/config-audit`);
        audit = Array.isArray(data?.warnings) ? data.warnings : [];
        setConfigAudit(audit);
      } catch {
        audit = [];
      }
    }
    const critical = (audit || []).filter((w: any) => w.level === 'critical');
    if (critical.length && !confirm(`Config audit: ${critical.length} critical warning(s). Apply anyway?`)) return;
    try {
      const result: any = await api.post(`/api/nodes/${revisionsNode.id}/apply`, revisionId ? { revisionId } : {});
      const warnings = Array.isArray(result?.warnings) ? result.warnings : [];
      if (warnings.length) setModalError(`Config audit: ${warnings.map((w: any) => w.code).join(', ')}`);
      await openRevisions(revisionsNode);
      await load();
    } catch (e: any) {
      setModalError(e.message);
    }
  };

  const rollback = async (revisionId: string) => {
    if (!revisionsNode || !confirm(`${t.rollback}?`)) return;
    try {
      await api.post(`/api/nodes/${revisionsNode.id}/rollback/${revisionId}`, {});
      await openRevisions(revisionsNode);
      await load();
    } catch (e: any) {
      setModalError(e.message);
    }
  };

  const openLogs = async (node: NodeRow) => {
    setLogsNode(node);
    setLogsData(null);
    setModalError('');
    setLogsLoading(true);
    try {
      const data = await api.get(`/api/nodes/${node.id}/logs?limit=200`);
      setLogsData(data);
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setLogsLoading(false);
    }
  };

  const openEdit = async (node: NodeRow) => {
    setEditNodeId(node.id);
    setEditData(null);
    setError('');
    setModalError('');
    try {
      const data = await api.get(`/api/wizard/nodes/${node.id}`);
      setEditData({
        ...data,
        name: data.name || node.name,
        address: data.address || node.address,
        extraIpv4Addresses: Array.isArray(data.extraIpv4Addresses) ? data.extraIpv4Addresses : [],
        extraIpv4Text: (Array.isArray(data.extraIpv4Addresses) ? data.extraIpv4Addresses : []).join('\n'),
        extraIpv4InSubscription: Boolean(data.extraIpv4InSubscription),
      });
    } catch (e: any) {
      setEditNodeId(null);
      setError(e.message);
    }
  };

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editNodeId || !editData) return;
    setEditBusy(true);
    setModalError('');
    setNotice('');
    try {
      const extraIpv4Addresses = String(editData.extraIpv4Text || '')
        .split(/[\n,]+/)
        .map((v) => v.trim())
        .filter(Boolean);
      const body: Record<string, unknown> = {
        name: editData.name,
        address: editData.address,
        extraIpv4Addresses,
        extraIpv4InSubscription: Boolean(editData.extraIpv4InSubscription),
        location: editData.location || undefined,
        sshUser: editData.sshUser,
        sshPort: Number(editData.sshPort) || 22,
        authMode: editData.authMode,
        ipv4: editData.ipv4 || undefined,
        ipv6: editData.ipv6 || undefined,
        userDomain: editData.userDomain || undefined,
        jumpNodeId: editData.jumpNodeId || null,
        protectEntryIp: Boolean(editData.protectEntryIp),
        trafficRole: editData.trafficRole || null,
      };
      if (editData.password) body.password = editData.password;
      if (editData.privateKey) body.privateKey = editData.privateKey;
      if (editData.passphrase) body.passphrase = editData.passphrase;
      await api.patch(`/api/wizard/nodes/${editNodeId}`, body);
      setEditNodeId(null);
      setNotice(t.saved);
      await load();
    } catch (e: any) {
      setModalError(e.message);
    } finally {
      setEditBusy(false);
    }
  };

  const openMetrics = async (node: NodeRow) => {
    setMetricsNode(node);
    setMetricsData(null);
    setMetricsLogs(null);
    setModalError('');
    setMetricsLoading(true);
    setMetricsLogsLoading(true);
    try {
      const [healthRes, logsRes] = await Promise.allSettled([
        api.get(`/api/nodes/${node.id}/health`),
        api.get(`/api/nodes/${node.id}/logs?service=xray&lines=80`),
      ]);
      if (healthRes.status === 'fulfilled') setMetricsData(healthRes.value);
      else setModalError(healthRes.reason?.message || 'Failed to load metrics');
      if (logsRes.status === 'fulfilled') setMetricsLogs(logsRes.value);
      else setMetricsLogs({ error: logsRes.reason?.message || 'Failed to load logs' });
    } finally {
      setMetricsLoading(false);
      setMetricsLogsLoading(false);
    }
  };

  const runCheburcheck = async (node: NodeRow) => {
    setCheckNode(node);
    setCheckData(null);
    setCheckStep(1);
    setCheckBusy(true);
    setModalError('');
    const timer = window.setInterval(() => setCheckStep((current) => Math.min(3, current + 1)), 6000);
    try {
      const data = await api.post('/api/cheburcheck/check', { nodeId: node.id });
      setCheckData(data);
      setCheckStep(4);
    } catch (e: any) {
      setModalError(e.message);
      setCheckStep(4);
    } finally {
      window.clearInterval(timer);
      setCheckBusy(false);
    }
  };

  const filteredNodes = nodes.filter((node) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return [node.name, node.address, node.id, node.location, node.geo?.countryCode, node.geo?.city]
      .some((value) => String(value || '').toLowerCase().includes(query));
  });

  const online = nodes.filter((node) => node.status === 'ONLINE').length;

  return (
    <>
      <PageHeader
        eyebrow={t.infrastructure}
        title={t.nodes}
        subtitle={t.nodesSubtitle}
        icon="server"
        actions={
          <>
            <HelpButton title={t.help}>
              <p>{lang === 'ru' ? 'Здесь собраны ноды и их состояние. Карточка ноды показывает CPU, RAM, скорость сети и число подключений — данные приходят от агента каждые 15 секунд.' : 'Nodes and their status live here. The node card shows CPU, RAM, network speed and connections — the agent reports every 15 seconds.'}</p>
              <p>{lang === 'ru' ? 'Кнопки рядом: метрики и Ping, история конфигов, редактирование параметров мастера, проверка Cheburcheck, применение конфига, перезапуск и логи.' : 'Buttons next to the card: metrics and ping, config history, wizard parameters, Cheburcheck check, apply config, restart and logs.'}</p>
            </HelpButton>
            <Button variant="secondary" onClick={() => window.open('https://h2onetwork.pro', '_blank', 'noopener,noreferrer')}>
              {lang === 'ru' ? 'Купить VPS' : 'Buy VPS'}
            </Button>
            <Button icon="plus" variant="primary" onClick={() => { window.location.href = '/wizard'; }}>
              {t.wizard}
            </Button>
          </>
        }
      />

      {notice && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-success/25 bg-success/10 px-4 py-3 text-xs text-success" role="status">
          <Icon name="checkCircle" size={15} /> {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
          <Icon name="alert" size={15} className="mt-0.5 shrink-0" />
          <pre className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words font-sans leading-relaxed text-danger">{error}</pre>
          <button type="button" className="shrink-0 rounded p-1 text-danger hover:bg-danger/10" aria-label={t.close} onClick={() => setError('')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        <Card className="flex items-center gap-2.5 p-3">
          <div className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface-2 text-muted"><Icon name="server" size={17} /></div>
          <div><p className="text-[11px] text-subtle">{t.totalNodesLabel}</p><p className="text-base font-semibold text-fg tabular-nums">{nodes.length}</p></div>
        </Card>
        <Card className="flex items-center gap-2.5 p-3">
          <div className="grid h-8 w-8 place-items-center rounded-lg border border-success/25 bg-success/10 text-success"><Icon name="activity" size={17} /></div>
          <div><p className="text-[11px] text-subtle">{t.online}</p><p className="text-base font-semibold text-fg tabular-nums">{online}</p></div>
        </Card>
        <Card className="flex items-center gap-2.5 p-3">
          <div className="grid h-8 w-8 place-items-center rounded-lg border border-warning/25 bg-warning/10 text-warning"><Icon name="pulse" size={17} /></div>
          <div><p className="text-[11px] text-subtle">{t.availability}</p><p className="text-base font-semibold text-fg tabular-nums">{nodes.length ? Math.round((online / nodes.length) * 100) : 0}%</p></div>
        </Card>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative max-w-xs flex-1">
          <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle" />
          <input
            aria-label={t.search}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.search}
            className="field pl-9"
          />
        </div>
        <Badge tone="neutral">{filteredNodes.length} / {nodes.length}</Badge>
        {lastUpdated && (
          <span className="inline-flex items-center gap-1.5 text-[10px] text-subtle">
            <span className="animate-soft-pulse h-1.5 w-1.5 rounded-full bg-success" />
            {t.lastUpdated} {new Date(lastUpdated).toLocaleTimeString()}
          </span>
        )}
      </div>

      {loading ? (
        <Card className="py-16 text-center text-xs text-muted">{t.loading}</Card>
      ) : filteredNodes.length === 0 ? (
        <Card className="py-16 text-center text-xs text-subtle">{t.noData}</Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filteredNodes.map((node) => {
            const metric = node.metrics?.[0];
            const upMbps = metric ? Number((Number(metric.trafficUp) * 8 / 15 / 1_000_000).toFixed(3)) : 0;
            const downMbps = metric ? Number((Number(metric.trafficDown) * 8 / 15 / 1_000_000).toFixed(3)) : 0;
            const flag = flagFor(node.geo?.countryCode || node.location);
            return (
              <Card key={node.id} className="node-card p-3 sm:p-4">
                <div className="flex items-start gap-3">
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-brand/30 bg-brand/10 text-brand">
                    <Icon name="server" size={22} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {flag && <span title={node.geo?.countryCode || node.location || ''}>{flag}</span>}
                      <p className="truncate font-semibold text-fg">{node.name}</p>
                      <StatusBadge status={node.status} />
                      {node.reachability === 'jump' && <Badge tone="brand" dot>jump</Badge>}
                      {node.protectEntryIp && <Badge tone="success" dot>Protect IP</Badge>}
                      {node.trafficRole && <Badge tone={node.trafficRole === 'entry' ? 'brand' : node.trafficRole === 'egress' ? 'cyan' : 'warning'} dot>{node.trafficRole}</Badge>}
                      {node.trafficRole === 'entry' && !node.protectEntryIp && <Badge tone="warning" dot>no protect</Badge>}
                      {busyNode?.id === node.id && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-brand">
                          <Icon name="refresh" size={11} className="animate-spin" /> {busyNode.label}…
                        </span>
                      )}
                      {node.geo?.countryCode && <Badge tone="neutral">{node.geo.countryCode}</Badge>}
                      {node.agentVersion && (
                        <Badge tone={node.agentOutdated ? 'warning' : node.agentUpdateAvailable ? 'brand' : 'success'} dot>
                          {t.agentVersion}: {node.agentVersion}
                        </Badge>
                      )}
                      {node.ipv6Enabled && node.ipv6Address && (
                        <Badge tone="cyan" dot>IPv6: {node.ipv6Address}</Badge>
                      )}
                    </div>
                    <p className="mono mt-0.5 truncate text-[10px] text-subtle">
                      {node.address}:{node.port} · {t.idLabel} {node.id.slice(0, 8)}
                    </p>
                    {Array.isArray(node.extraIpv4Addresses) && node.extraIpv4Addresses.length > 0 && (
                      <p className="mono mt-0.5 truncate text-[10px] text-cyan">
                        +IPv4: {node.extraIpv4Addresses.join(', ')}
                      </p>
                    )}
                    {node.domain && (
                      <p className="mt-0.5 flex min-w-0 items-center gap-1 text-[10px] text-brand">
                        <Icon name="globe" size={12} className="shrink-0" />
                        <a href={`https://${node.domain}`} target="_blank" rel="noopener noreferrer" className="truncate hover:underline">
                          {node.domain}
                        </a>
                      </p>
                    )}
                    {node.status === 'ERROR' && node.lastError && (
                      <p className="mt-1 flex items-start gap-1 text-[10px] text-danger" title={node.lastError}>
                        <Icon name="alert" size={12} className="mt-px shrink-0" />
                        <span className="line-clamp-2 break-all">{node.lastError}</span>
                      </p>
                    )}
                    {(node.geo?.city || node.geo?.ip || node.geo?.asn) && (
                      <p className="mt-0.5 truncate text-[10px] text-muted">
                        {[node.geo?.city, node.geo?.ip, node.geo?.asn].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>
                </div>

                {(() => {
                  const hasPing = Object.prototype.hasOwnProperty.call(pings, node.id);
                  const latency = pings[node.id];
                  const level = !hasPing ? 'idle' : latency == null ? 'down' : latency <= 100 ? 'good' : latency <= 300 ? 'fair' : 'poor';
                  const color = {
                    idle: 'text-subtle', down: 'text-danger', good: 'text-success',
                    fair: 'text-warning', poor: 'text-danger',
                  }[level];
                  const dot = {
                    idle: 'bg-subtle', down: 'bg-danger', good: 'bg-success',
                    fair: 'bg-warning', poor: 'bg-danger',
                  }[level];
                  const display = !hasPing ? '—' : latency == null ? t.unreachable : `${latency} ms`;
                  return (
                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px]">
                      <span className="flex items-center gap-1.5 text-subtle">
                        <Icon name="activity" size={12} /> {t.ping}
                      </span>
                      <span className={`flex items-center gap-1.5 font-semibold tabular-nums ${color}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${dot} ${level === 'good' ? 'animate-soft-pulse' : ''}`} />
                        {display}
                      </span>
                    </div>
                  );
                })()}

                {uiSettings.metricsEnabled !== false && <div className="mt-3 grid grid-cols-2 gap-3">
                  <div title={metric ? `CPU ${Number(metric.cpu).toFixed(1)}%` : undefined}>
                    <div className="mb-1 flex justify-between text-[10px] text-subtle"><span>CPU</span><span className="tabular-nums text-fg">{metric ? Number(metric.cpu).toFixed(0) : '—'}%</span></div>
                    <ProgressBar value={metric ? Number(metric.cpu) : 0} tone={metric && Number(metric.cpu) > 85 ? 'danger' : metric && Number(metric.cpu) > 65 ? 'warning' : 'success'} />
                  </div>
                  <div title={metric ? `RAM ${Number(metric.ram).toFixed(1)}%` : undefined}>
                    <div className="mb-1 flex justify-between text-[10px] text-subtle"><span>RAM</span><span className="tabular-nums text-fg">{metric ? Number(metric.ram).toFixed(0) : '—'}%</span></div>
                    <ProgressBar value={metric ? Number(metric.ram) : 0} tone={metric && Number(metric.ram) > 85 ? 'danger' : metric && Number(metric.ram) > 65 ? 'warning' : 'cyan'} />
                  </div>
                </div>}

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-subtle">
                  <span className="flex items-center gap-1"><Icon name="upload" size={13} className="text-brand" /> ↑ {upMbps} Mbps</span>
                  <span className="flex items-center gap-1"><Icon name="download" size={13} className="text-cyan" /> ↓ {downMbps} Mbps</span>
                  <span className="flex items-center gap-1"><Icon name="activity" size={13} className="text-success" /> {metric?.connections ?? 0} {t.connections.toLowerCase()}</span>
                  {metric?.xrayStatus && <Badge tone={metric.xrayStatus === 'running' ? 'success' : 'danger'}>Xray {metric.xrayStatus}</Badge>}
                </div>

                <div className="mt-3 flex flex-wrap gap-1 border-t border-line pt-3">
                  <IconButton icon="gauge" label={t.metrics} tone="brand" onClick={() => openMetrics(node)} />
                  <IconButton icon="shield" label={t.cheburcheckCheck} tone="brand" disabled={Boolean(busyNode)} onClick={() => runNodeAction(node, t.cheburcheckCheck, async () => { await runCheburcheck(node); })} />
                  <IconButton icon="edit" label={t.edit} onClick={() => openEdit(node)} />
                  <IconButton icon="play" label={t.apply} tone="brand" disabled={Boolean(busyNode)} onClick={() => runNodeAction(node, t.apply, () => apply(node.id))} />
                  <IconButton icon="download" label={t.updateAgent} tone="brand" onClick={() => openAgentUpdate(node)} />
                  <IconButton icon="network" label={t.ipv6Entry} tone={node.ipv6Enabled ? 'brand' : 'default'} onClick={() => openIpv6(node)} />
                  {(node.agentOutdated || node.agentUpdateAvailable) && (
                    <Button size="sm" variant="primary" icon="refresh" loading={updatingAgentId === node.id}
                      title={`${node.agentVersion || '—'} → ${APP_VERSION}`}
                      disabled={Boolean(updatingAgentId)} onClick={() => updateAgentLatest(node)}>
                      {t.updateAgentLatest}
                    </Button>
                  )}
                  <IconButton icon="refresh" label={t.restart} disabled={Boolean(busyNode)} onClick={() => runNodeAction(node, t.restart, () => restart(node.id))} />
                  <IconButton icon="history" label={t.revisions} onClick={() => openRevisions(node)} />
                  <IconButton icon="terminal" label={t.logs} onClick={() => openLogs(node)} />
                  <Button size="sm" variant="danger" icon="trash" className="ml-auto" onClick={() => remove(node)}>
                    {t.deleteNode}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal open={Boolean(revisionsNode)} onClose={() => setRevisionsNode(null)} title={`${t.revisions} — ${revisionsNode?.name || ''}`} size="lg">
        <Alert className="mb-3">{modalError}</Alert>
        <div className="mb-4 rounded-lg border border-line bg-surface-2/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-fg">{t.configAudit}</div>
              <div className="text-[11px] text-muted">{t.configAuditHint}</div>
            </div>
            <Button size="sm" variant="ghost" icon="shield" onClick={runConfigAudit} loading={configAuditLoading}>{t.configAuditRun}</Button>
          </div>
          {configAudit && (
            <div className="mt-3 space-y-2">
              {configAudit.length === 0 ? (
                <div className="text-[11px] text-emerald-400">{t.configAuditClean}</div>
              ) : configAudit.map((w: any, i: number) => (
                <div key={`${w.code}-${i}`} className="flex items-start gap-2 rounded-md border border-line bg-surface px-2.5 py-2 text-[11px]">
                  <Badge tone={w.level === 'critical' ? 'danger' : w.level === 'warn' ? 'warning' : 'neutral'}>{w.level}</Badge>
                  <div><div className="font-medium text-fg">{w.code}</div><div className="text-muted">{w.message}</div></div>
                </div>
              ))}
            </div>
          )}
        </div>
        <SectionTitle title={t.configHistory} action={<Button size="sm" icon="play" onClick={() => applyRevision('')} loading={revisionsLoading}>{t.applyLatest}</Button>} />
        {revisionsLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted"><Icon name="refresh" size={15} className="animate-spin text-brand" />{t.loading}</div>
        ) : revisions.length === 0 ? (
          <div className="py-10 text-center text-xs text-subtle">{t.noData}</div>
        ) : (
          <div className="relative space-y-3 pl-6">
            <div className="absolute bottom-3 left-[7px] top-3 w-px bg-line" />
            {revisions.map((revision) => (
              <div key={revision.id} className="relative rounded-lg border border-line bg-surface-2/50 p-3.5">
                <span className="absolute -left-[22px] top-5 h-2.5 w-2.5 rounded-full border-2 border-surface bg-brand" />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Badge tone="brand">v{revision.version}</Badge>
                    {revision.applied && <Badge tone="success" dot>{t.applied}</Badge>}
                    <span className="text-[11px] text-subtle">{new Date(revision.createdAt).toLocaleString()}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="sm" icon="play" onClick={() => applyRevision(revision.id)}>{t.apply}</Button>
                    <Button size="sm" variant="ghost" icon="history" onClick={() => rollback(revision.id)}>{t.rollback}</Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(agentNode)}
        onClose={() => { setAgentNode(null); setAgentForm(null); setAgentResult(null); }}
        title={t.updateAgentTitle}
        subtitle={agentNode ? `${agentNode.name} · ${agentNode.agentVersion || '—'}` : undefined}
        icon={<Icon name="download" size={16} />}
        size="lg"
        footer={<>
          <Button onClick={() => { setAgentNode(null); setAgentForm(null); setAgentResult(null); }}>{t.close}</Button>
          <Button variant="primary" icon="download" form="agent-update-form" loading={agentBusy}>{t.updateNow}</Button>
        </>}
      >
        {agentForm ? (
          <form id="agent-update-form" onSubmit={submitAgentUpdate} className="space-y-4">
            <p className="text-xs text-muted">{t.updateAgentHint}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t.wizardHost}>
                <input className="field" value={agentForm.host} onChange={(e) => setAgentForm({ ...agentForm, host: e.target.value })} required />
              </Field>
              <Field label={t.wizardPort}>
                <input className="field" type="number" min={1} max={65535} value={agentForm.port} onChange={(e) => setAgentForm({ ...agentForm, port: e.target.value })} required />
              </Field>
              <Field label={t.wizardUser}>
                <input className="field" value={agentForm.username} onChange={(e) => setAgentForm({ ...agentForm, username: e.target.value })} required />
              </Field>
              <Field label={t.updateAgentTarget}>
                <input className="field mono" value={agentForm.targetVersion} placeholder={`v${APP_VERSION}`} onChange={(e) => setAgentForm({ ...agentForm, targetVersion: e.target.value })} />
              </Field>
              <Field label={t.wizardFingerprint} hint={t.wizardFingerprintHint}>
                <input className="field mono text-[11px]" value={agentForm.hostKeyFingerprint} onChange={(e) => setAgentForm({ ...agentForm, hostKeyFingerprint: e.target.value })} placeholder="SHA256:..." required />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t.wizardPassword} hint={t.secretNeverStored}>
                <input className="field" type="password" autoComplete="new-password" value={agentForm.password} onChange={(e) => setAgentForm({ ...agentForm, password: e.target.value })} />
              </Field>
              <Field label={t.wizardPassphrase} hint={t.secretNeverStored}>
                <input className="field" type="password" autoComplete="off" value={agentForm.passphrase} onChange={(e) => setAgentForm({ ...agentForm, passphrase: e.target.value })} />
              </Field>
            </div>
            <Field label={t.wizardKey} hint={t.secretNeverStored}>
              <textarea className="field mono min-h-24 text-[11px]" value={agentForm.privateKey} onChange={(e) => setAgentForm({ ...agentForm, privateKey: e.target.value })} />
            </Field>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={agentForm.useSudo} onChange={(e) => setAgentForm({ ...agentForm, useSudo: e.target.checked })} />
              sudo
            </label>

            {agentResult && (
              <div className="space-y-2 border-t border-line pt-4">
                <div className={`flex items-center gap-2 text-xs ${agentResult.updated ? 'text-success' : 'text-danger'}`}>
                  <Icon name={agentResult.updated ? 'checkCircle' : 'alert'} size={14} />
                  {agentResult.updated ? t.updateAgentDone : (agentResult.error || t.updateAgentFailed)}
                </div>
                {agentResult.output && (
                  <>
                    <p className="text-[11px] uppercase tracking-wider text-subtle">{t.updateAgentOutput}</p>
                    <CodeBlock className="max-h-56">{agentResult.output}</CodeBlock>
                  </>
                )}
              </div>
            )}
          </form>
        ) : (
          <div className="py-10 text-center text-xs text-subtle"><Icon name="refresh" size={15} className="mx-auto animate-spin text-brand" /></div>
        )}
      </Modal>

      <Modal
        open={Boolean(logsNode)}
        onClose={() => { setLogsNode(null); setLogsData(null); }}
        title={t.logs}
        subtitle={logsNode?.name}
        icon={<Icon name="server" size={16} />}
        size="lg"
      >
        <Alert className="mb-3">{modalError}</Alert>
        {logsLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted">
            <Icon name="refresh" size={15} className="animate-spin text-brand" />{t.loading}
          </div>
        ) : logsData?.logs?.length ? (
          <div className="mono max-h-[60vh] space-y-1 overflow-y-auto rounded-lg border border-line bg-app/70 p-3 text-[11px] leading-relaxed">
            {logsData.logs.map((entry, index) => (
              <div key={`${entry.timestamp}-${index}`} className="flex gap-3">
                <span className="shrink-0 text-subtle">{new Date(entry.timestamp).toLocaleTimeString()}</span>
                <span className={entry.level === 'error' ? 'shrink-0 text-danger' : entry.level === 'warn' ? 'shrink-0 text-warning' : 'shrink-0 text-brand'}>
                  {entry.level.toUpperCase()}
                </span>
                <span className="min-w-0 break-all text-muted">{entry.message}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-12 text-center text-xs text-subtle">{t.noLogs}</div>
        )}
      </Modal>


      <Modal
        open={Boolean(editNodeId)}
        onClose={() => { setEditNodeId(null); setEditData(null); }}
        title={t.editNode}
        subtitle={editData?.name || undefined}
        icon={<Icon name="edit" size={16} />}
        size="lg"
        footer={<>
          <Button onClick={() => { setEditNodeId(null); setEditData(null); }}>{t.cancel}</Button>
          <Button variant="primary" icon="check" form="edit-node-form" loading={editBusy}>{t.save}</Button>
        </>}
      >
        {editData ? (
          <form id="edit-node-form" onSubmit={saveEdit} className="space-y-4">
            <Alert>{modalError}</Alert>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t.name}>
                <input className="field" value={editData.name || ''} onChange={(e) => setEditData({ ...editData, name: e.target.value })} required />
              </Field>
              <Field label={t.wizardHost}>
                <input className="field" value={editData.address || ''} onChange={(e) => setEditData({ ...editData, address: e.target.value })} required />
              </Field>
              <Field label={lang === 'ru' ? 'Дополнительные IPv4' : 'Extra IPv4 addresses'} hint={lang === 'ru' ? 'По одному IP в строке или через запятую. Эти адреса указывают на ту же ноду.' : 'One IP per line or comma-separated. These addresses point to the same node.'}>
                <textarea className="field mono min-h-20 text-[11px]" value={editData.extraIpv4Text || ''} onChange={(e) => setEditData({ ...editData, extraIpv4Text: e.target.value })} placeholder="2.27.255.170" />
                <label className="mt-2 flex items-center gap-2 text-[11px] text-muted">
                  <input type="checkbox" checked={Boolean(editData.extraIpv4InSubscription)} onChange={(e) => setEditData({ ...editData, extraIpv4InSubscription: e.target.checked })} />
                  {lang === 'ru' ? 'Генерировать доп. IPv4 ссылки в подписке (opt-in)' : 'Generate extra IPv4 links in subscription (opt-in)'}
                </label>
              </Field>
              <Field label={t.wizardLocation}>
                <select className="field" value={editData.location || ''} onChange={(e) => setEditData({ ...editData, location: e.target.value || null })}>
                  <option value="">—</option>
                  {COUNTRIES.map((country) => (
                    <option key={country.code} value={country.code}>
                      {country.flag} {countryNames.of(country.code)} ({country.code})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t.wizardAuthMode}>
                <select className="field" value={editData.authMode || 'key'} onChange={(e) => setEditData({ ...editData, authMode: e.target.value })}>
                  <option value="key">{t.wizardKey}</option>
                  <option value="password">{t.wizardPassword}</option>
                  <option value="password_key">{t.wizardPassword} + {t.wizardKey}</option>
                </select>
              </Field>
              <Field label={t.wizardUser}>
                <input className="field" value={editData.sshUser || ''} onChange={(e) => setEditData({ ...editData, sshUser: e.target.value })} />
              </Field>
              <Field label={t.wizardPort}>
                <input className="field" type="number" min={1} max={65535} value={editData.sshPort ?? 22} onChange={(e) => setEditData({ ...editData, sshPort: e.target.value })} />
              </Field>
              <Field label={t.wizardIpv4}>
                <input className="field" value={editData.ipv4 || ''} onChange={(e) => setEditData({ ...editData, ipv4: e.target.value })} />
              </Field>
              <Field label={t.wizardIpv6}>
                <input className="field" value={editData.ipv6 || ''} onChange={(e) => setEditData({ ...editData, ipv6: e.target.value })} />
              </Field>
              <Field label={t.wizardUserDomain}>
                <input className="field" value={editData.userDomain || ''} onChange={(e) => setEditData({ ...editData, userDomain: e.target.value })} />
              </Field>
              <Field label={t.wizardJumpNode || 'Jump node'}>
                <select className="field" value={editData.jumpNodeId || ''} onChange={(e) => setEditData({ ...editData, jumpNodeId: e.target.value || null })}>
                  <option value="">—</option>
                  {nodes.filter((n) => n.id !== editNodeId).map((n) => (
                    <option key={n.id} value={n.id}>{n.name} ({n.address})</option>
                  ))}
                </select>
              </Field>
              <Field label="Traffic role">
                <select className="field" value={editData.trafficRole || ''} onChange={(e) => setEditData({ ...editData, trafficRole: e.target.value || null })}>
                  <option value="">—</option>
                  <option value="entry">Entry</option>
                  <option value="egress">Egress</option>
                  <option value="mixed">Mixed (risk)</option>
                </select>
                {editData.trafficRole === 'entry' && !editData.protectEntryIp && (
                  <div className="mt-1 text-[11px] text-warning">Entry без Protect Entry IP: риск утечки entry IP при direct/fallback.</div>
                )}
                {editData.trafficRole === 'mixed' && (
                  <div className="mt-1 text-[11px] text-warning">Mixed: entry и exit на одной ноде — выше риск блокировки IP.</div>
                )}
              </Field>
              <label className="flex items-center gap-2 rounded-lg border border-line bg-surface-2/40 px-3 py-2 text-xs text-fg sm:col-span-2">
                <input type="checkbox" checked={Boolean(editData.protectEntryIp)} onChange={(e) => setEditData({ ...editData, protectEntryIp: e.target.checked })} />
                <span>
                  <span className="font-medium">{t.protectEntryIp}</span>
                  <span className="block text-[11px] text-muted">{t.protectEntryIpHint}</span>
                </span>
              </label>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t.wizardPassword} hint={t.keepSecret}>
                <input className="field" type="password" autoComplete="new-password" value={editData.password || ''} onChange={(e) => setEditData({ ...editData, password: e.target.value })} />
              </Field>
              <Field label={t.wizardKey} hint={t.keepSecret}>
                <textarea className="field mono min-h-20 text-[11px]" value={editData.privateKey || ''} onChange={(e) => setEditData({ ...editData, privateKey: e.target.value })} />
              </Field>
              <Field label={t.wizardPassphrase} hint={t.keepSecret}>
                <input className="field" type="password" autoComplete="off" value={editData.passphrase || ''} onChange={(e) => setEditData({ ...editData, passphrase: e.target.value })} />
              </Field>
            </div>
          </form>
        ) : (
          <div className="py-10 text-center text-xs text-subtle"><Icon name="refresh" size={15} className="mx-auto animate-spin text-brand" /></div>
        )}
      </Modal>

      <Modal
        open={Boolean(metricsNode)}
        onClose={() => { setMetricsNode(null); setMetricsData(null); setMetricsLogs(null); }}
        title={t.metrics}
        subtitle={metricsNode?.name}
        icon={<Icon name="gauge" size={16} />}
        size="lg"
      >
        <Alert className="mb-3">{modalError}</Alert>
        {metricsLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted">
            <Icon name="refresh" size={15} className="animate-spin text-brand" />{t.loading}
          </div>
        ) : metricsData ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={metricsData.online ? 'success' : 'danger'} dot>{(t as any).node || 'Нода'}: {metricsData.online ? ((t as any).online || 'online') : ((t as any).offline || 'offline')}</Badge>
              <Badge tone={metricsData.ping?.reachable ? 'success' : 'danger'} dot>Agent: {metricsData.ping?.reachable ? `${metricsData.ping.latencyMs} ms` : ((t as any).unreachable || 'unreachable')}</Badge>
              <Badge tone={metricsData.xray === 'running' ? 'success' : 'danger'} dot>Xray: {metricsData.xray || 'unknown'}</Badge>
              {metricsData.reachability === 'jump' && <Badge tone="brand" dot>via jump</Badge>}
              {metricsNode?.protectEntryIp && <Badge tone="success" dot>Protect IP</Badge>}
              {metricsNode?.trafficRole && <Badge tone={metricsNode.trafficRole === 'entry' ? 'brand' : metricsNode.trafficRole === 'egress' ? 'cyan' : 'warning'} dot>{metricsNode.trafficRole}</Badge>}
            </div>

            {metricsData.lastError && (
              <div className="rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
                <p className="font-semibold mb-1">{(t as any).lastError || 'Последняя ошибка'}</p>
                <p className="mono break-all whitespace-pre-wrap">{String(metricsData.lastError)}</p>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { label: t.upload || 'Upload', value: `${metricsData.network?.uploadMbps ?? 0} Mbps` },
                { label: t.download || 'Download', value: `${metricsData.network?.downloadMbps ?? 0} Mbps` },
                { label: (t as any).connections || 'Connections', value: String(metricsData.latestMetric?.connections ?? 0) },
                { label: 'CPU / RAM', value: `${Number(metricsData.latestMetric?.cpu ?? 0).toFixed(1)}% / ${Number(metricsData.latestMetric?.ram ?? 0).toFixed(1)}%` },
              ].map((item) => (
                <div key={item.label} className="rounded-lg border border-line bg-surface-2/50 p-3">
                  <p className="text-[11px] text-subtle">{item.label}</p>
                  <p className="mt-1 text-sm font-semibold text-fg tabular-nums">{item.value}</p>
                </div>
              ))}
            </div>

            {(metricsData.metricsHistory || []).length > 1 && (
              <div className="space-y-3">
                <p className="text-[11px] text-subtle">{(t as any).traffic || 'Трафик'} / CPU / {(t as any).connections || 'Connections'}</p>
                <div className="h-44 w-full rounded-lg border border-line bg-surface-2/30 p-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={metricsData.metricsHistory}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                      <XAxis dataKey="at" tickFormatter={(v: any) => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} width={36} />
                      <Tooltip />
                      <Area type="monotone" dataKey="downloadMbps" stroke="#4de3ff" fill="#4de3ff22" name="Down Mbps" />
                      <Area type="monotone" dataKey="uploadMbps" stroke="#b7ff3c" fill="#b7ff3c22" name="Up Mbps" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
                <div className="h-36 w-full rounded-lg border border-line bg-surface-2/30 p-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={metricsData.metricsHistory}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                      <XAxis dataKey="at" tickFormatter={(v: any) => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} width={36} />
                      <Tooltip />
                      <Area type="monotone" dataKey="cpu" stroke="#f59e0b" fill="#f59e0b22" name="CPU %" />
                      <Area type="monotone" dataKey="ram" stroke="#a78bfa" fill="#a78bfa22" name="RAM %" />
                      <Area type="monotone" dataKey="connections" stroke="#34d399" fill="#34d39922" name="Conn" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-line bg-surface-2/30 p-3">
                <p className="mb-2 text-[11px] text-subtle">{(t as any).onlineUsers || 'Онлайн пользователи'} ({(metricsData.onlineUsers || []).length})</p>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {(metricsData.onlineUsers || []).length ? (metricsData.onlineUsers || []).map((u: any) => (
                    <div key={u.userId} className="flex items-center justify-between gap-2 rounded border border-line/60 px-2 py-1 text-[11px]">
                      <span className="min-w-0 truncate text-fg">{u.email}</span>
                      <span className="shrink-0 tabular-nums text-muted">↓{(u.downloadBps * 8 / 1_000_000).toFixed(2)} ↑{(u.uploadBps * 8 / 1_000_000).toFixed(2)} Mbps</span>
                    </div>
                  )) : <p className="text-[11px] text-subtle">{t.noData}</p>}
                </div>
              </div>
              <div className="rounded-lg border border-line bg-surface-2/30 p-3">
                <p className="mb-2 text-[11px] text-subtle">{(t as any).squads || 'Группы'} / {(t as any).rules || 'Правила'}</p>
                <div className="max-h-48 space-y-2 overflow-y-auto text-[11px]">
                  <div>
                    <p className="mb-1 text-subtle">{(t as any).squads || 'Группы'}</p>
                    {(metricsData.squads || []).length ? (metricsData.squads || []).map((s: any) => (
                      <div key={s.id} className="flex justify-between gap-2 py-0.5"><span className="truncate text-fg">{s.name}</span><span className="text-muted">{s.members}</span></div>
                    )) : <p className="text-subtle">{t.noData}</p>}
                  </div>
                  <div className="border-t border-line/60 pt-2">
                    <p className="mb-1 text-subtle">{(t as any).rules || 'Правила'}</p>
                    {(metricsData.rules || []).length ? (metricsData.rules || []).map((r: any) => (
                      <div key={r.id} className="flex justify-between gap-2 py-0.5"><span className="truncate text-fg">{r.name}</span><span className="text-muted">{r.type}</span></div>
                    )) : <p className="text-subtle">{t.noData}</p>}
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-line bg-surface-2/30 p-3">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[11px] text-subtle">{(t as any).logs || 'Логи'}</p>
                <Badge tone="neutral">{metricsLogs?.service || 'xray'}</Badge>
              </div>
              {metricsLogsLoading ? (
                <p className="text-[11px] text-muted">{t.loading}</p>
              ) : metricsLogs?.error ? (
                <p className="text-[11px] text-danger">{String(metricsLogs.error)}</p>
              ) : metricsLogs?.output ? (
                <pre className="mono max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-app/60 p-2 text-[10px] leading-relaxed text-muted">{String(metricsLogs.output).split('\n').slice(-80).join('\n')}</pre>
              ) : (
                <p className="text-[11px] text-subtle">{t.noData}</p>
              )}
            </div>
          </div>
        ) : (
          <div className="py-12 text-center text-xs text-subtle">{t.noData}</div>
        )}
      </Modal>


      <Modal
        open={Boolean(checkNode)}
        onClose={() => { setCheckNode(null); setCheckData(null); }}
        title={t.cheburcheck}
        subtitle={checkNode?.address}
        icon={<Icon name="shield" size={16} />}
        size="lg"
        footer={<Button onClick={() => { setCheckNode(null); setCheckData(null); }}>{t.close}</Button>}
      >
        <Alert className="mb-3">{modalError}</Alert>
        {checkBusy && (
          <div className="flex flex-col items-center gap-5 py-6">
            <div className="cheb-radar"><span /><span /><span /><i /></div>
            <p className="text-sm font-medium text-fg">{t.cheburcheckChecking}</p>
            <div className="w-full max-w-md space-y-2">
              {[t.cheburcheckStep1, t.cheburcheckStep2, t.cheburcheckStep3].map((label, index) => (
                <div key={label} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-all ${checkStep >= index + 1 ? 'border-brand/30 bg-brand/10 text-fg' : 'border-line bg-surface-2 text-subtle'}`}>
                  <span className={`grid h-5 w-5 place-items-center rounded-full border ${checkStep > index + 1 ? 'border-success/40 bg-success/20 text-success' : checkStep === index + 1 ? 'border-brand/40 bg-brand/20 text-brand' : 'border-line text-subtle'}`}>
                    {checkStep > index + 1 ? '✓' : index + 1}
                  </span>
                  {label}
                </div>
              ))}
            </div>
          </div>
        )}

        {!checkBusy && checkData && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={checkData.blocked ? 'danger' : 'success'} dot>
                {checkData.blocked ? t.cheburcheckBlocked : t.cheburcheckOk}
              </Badge>
              <Badge tone="brand">{t.cheburcheckVerdict}: {checkData.verdict}</Badge>
              <Badge tone="neutral">{checkData.targetType || '—'}</Badge>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-line bg-surface-2/50 p-3">
                <p className="text-[11px] text-subtle">{t.cheburcheckTarget}</p>
                <p className="mono mt-1 text-sm text-fg">{checkData.target}</p>
                <p className="mt-1 text-[11px] text-muted">{checkData.ips?.join(', ') || '—'}</p>
              </div>
              <div className="rounded-lg border border-line bg-surface-2/50 p-3">
                <p className="text-[11px] text-subtle">{t.cheburcheckGeo}</p>
                <p className="mt-1 text-sm text-fg">{checkData.geo?.location || '—'}</p>
                <p className="mt-1 text-[11px] text-muted">{checkData.geo?.organisation || ''} {checkData.geo?.asn || ''}</p>
              </div>
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-[11px] text-subtle">{t.cheburcheckProbes}</p>
                <Badge tone="neutral">{checkData.probes?.length || 0}</Badge>
              </div>
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {(checkData.probes || []).map((probe: any, index: number) => (
                  <div key={`${probe.probeId}-${index}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2/40 px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-muted">
                      <span className="mono text-brand">#{probe.probeId}</span>
                      <span>{probe.region || '—'}</span>
                      <span>{probe.provider || ''}</span>
                      <span className="mono">{probe.asn || ''}</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(probe.verdicts || []).map((verdict: string) => (
                        <Badge key={verdict} tone={verdict === 'ok' ? 'success' : verdict === 'uncertain' ? 'warning' : 'danger'}>{verdict}</Badge>
                      ))}
                    </div>
                  </div>
                ))}
                {!checkData.probes?.length && <p className="py-4 text-center text-xs text-subtle">{checkData.probeError || t.noData}</p>}
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(ipv6Node)} onClose={() => setIpv6Node(null)} title={t.ipv6Entry}
        subtitle={ipv6Node?.name} icon={<Icon name="network" size={16} />} size="lg"
        footer={<>
          <Button onClick={() => setIpv6Node(null)}>{t.close}</Button>
          <Button onClick={checkIpv6} loading={ipv6Busy} disabled={!ipv6Selected}>{t.check}</Button>
          {ipv6Node?.ipv6Enabled
            ? <Button variant="danger" onClick={() => saveIpv6(false)} loading={ipv6Busy}>{t.disable}</Button>
            : <Button variant="primary" onClick={() => saveIpv6(true)} loading={ipv6Busy} disabled={!ipv6Selected}>{t.enable}</Button>}
        </>}>
        <div className="space-y-4">
          <Alert>{modalError}</Alert>
          <p className="text-xs text-muted">{t.ipv6EntryHint}</p>
          <div className="flex min-h-10 items-center rounded-lg border border-line bg-surface-2/40 px-3">
            <Toggle checked={clientIpv6} onChange={saveClientIpv6} label={t.clientIpv6} className="w-full justify-between gap-3" />
          </div>
          <p className="text-[11px] text-subtle">{t.clientIpv6Hint}</p>
          <Field label={t.ipv6Address} hint={t.ipv6AddressHint}>
            {ipv6Addresses.length ? (
              <select className="field" value={ipv6Selected} onChange={(e) => setIpv6Selected(e.target.value)}>
                <option value="">—</option>
                {ipv6Addresses.map((address) => <option key={address} value={address}>{address}</option>)}
              </select>
            ) : (
              <input className="field mono" value={ipv6Selected} onChange={(e) => setIpv6Selected(e.target.value)} placeholder="2001:db8::1" />
            )}
          </Field>
          {ipv6Check && (
            <div className={`rounded-lg border px-3 py-2 text-xs ${ipv6Check.reachable ? 'border-success/30 bg-success/10 text-success' : 'border-danger/30 bg-danger/10 text-danger'}`}>
              {ipv6Check.reachable ? t.ipv6CheckOk : t.ipv6CheckFail}
              <span className="mono ml-2">{(ipv6Check.results || []).map((r: any) => `${r.port}:${r.reachable ? 'OK' : '—'}`).join(' ')}</span>
            </div>
          )}
          {ipv6Node?.ipv6LastError && <p role="alert" className="text-xs text-danger">{ipv6Node.ipv6LastError}</p>}
        </div>
      </Modal>

    </>
  );
}