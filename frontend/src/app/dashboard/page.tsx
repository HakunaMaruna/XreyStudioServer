// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { lazyChart } from '../../components/lazy-chart';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import { fetchUpdateStatus, type UpdateStatus } from '../../lib/updates';
import { UpdateDialog } from '../../components/update-dialog';
import { Icon } from '../../components/icons';
import { Badge, Button, Card, Modal, PageHeader, ProgressBar, SectionTitle, StatCard, formatBytes } from '../../components/ui';

type Stats = { total: number; active: number; expired: number; disabled: number; trafficUsed: string };
type DoctorCheck = { id: string; severity: 'ok' | 'warning' | 'critical'; title: string };
type NodeStats = { total: number; online: number; offline: number; error: number };
type NodeLoad = { name: string; cpu: number; ram: number };
type HostMetrics = {
  cpu: number; ram: number; disk: number; networkRxBps: number; networkTxBps: number;
  cores: number; uptimeSec: number; sampledAt: string;
  panelDomain: string | null; panelIp: string | null; fail2ban: boolean | null;
};
type SpeedMetrics = {
  downloadMbps: number | null; uploadMbps: number | null; measuredAt: string; error?: string;
};
type OnlineUser = {
  userId: string; username: string | null; email: string | null; status: string | null;
  telegramId: string | null; bytesUp: string; bytesDown: string;
  upBps: number; downBps: number; totalBps: number; lastSeenAt: string;
  speedLimitUpMbps?: number; speedLimitDownMbps?: number; speedLimitExpiresAt?: string | null;
};
type OnlinePayload = { minutes: number; windowSec: number; total: number; items: OnlineUser[] };
type HostSample = {
  time: number; cpu: number; ram: number; disk: number; rx: number; tx: number;
};

const toSample = (host: HostMetrics): HostSample => ({
  time: new Date(host.sampledAt).getTime(),
  cpu: host.cpu,
  ram: host.ram,
  disk: host.disk,
  rx: Number(((host.networkRxBps * 8) / 1_000_000).toFixed(2)),
  tx: Number(((host.networkTxBps * 8) / 1_000_000).toFixed(2)),
});

const CHART_COLORS = ['var(--success)', 'var(--warning)', 'var(--danger)'];

const tooltipStyle = {
  background: 'var(--surface-2)',
  border: '1px solid var(--line)',
  borderRadius: 8,
  fontSize: 11,
  color: 'var(--fg)',
};

const ResponsiveContainer = lazyChart('ResponsiveContainer');
const PieChart = lazyChart('PieChart');
const Pie = lazyChart('Pie');
const Cell = lazyChart('Cell');
const BarChart = lazyChart('BarChart');
const Bar = lazyChart('Bar');
const CartesianGrid = lazyChart('CartesianGrid');
const XAxis = lazyChart('XAxis');
const YAxis = lazyChart('YAxis');
const Tooltip = lazyChart('Tooltip');
const AreaChart = lazyChart('AreaChart');
const Area = lazyChart('Area');

function formatBps(bps: number) {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let v = bps; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

function MiniMetric({
  title,
  value,
  data,
  series,
  domain,
  delay,
}: {
  title: string;
  value: string;
  data: HostSample[];
  series: Array<{ key: keyof HostSample; color: string }>;
  domain?: [number | string, number | string];
  delay?: number;
}) {
  return (
    <Card delay={delay} className="p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-[10px] font-medium uppercase tracking-wide text-subtle" title={title}>{title}</p>
        <p className="shrink-0 text-xs font-semibold tabular-nums text-fg">{value}</p>
      </div>
      <div className="mt-1.5 h-[58px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
            <defs>
              {series.map(({ key, color }) => (
                <linearGradient key={String(key)} id={`xss-grad-${String(key)}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={color} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            <YAxis hide domain={domain} />
            <Tooltip contentStyle={tooltipStyle} formatter={(item: any) => [`${Number(item).toFixed(1)}`, title]} />
            {series.map(({ key, color }) => (
              <Area
                key={String(key)}
                type="monotone"
                dataKey={String(key)}
                stroke={color}
                strokeWidth={1.5}
                fill={`url(#xss-grad-${String(key)})`}
                dot={false}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}

export default function DashboardPage() {
  const { t, lang } = useLang();
  const ru = lang === 'ru';
  const [stats, setStats] = useState<Stats | null>(null);
  const [nodeStats, setNodeStats] = useState<NodeStats | null>(null);
  const [loads, setLoads] = useState<NodeLoad[]>([]);
  const [inboundCount, setInboundCount] = useState<number | null>(null);
  const [problems, setProblems] = useState<DoctorCheck[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [host, setHost] = useState<HostMetrics | null>(null);
  const [history, setHistory] = useState<HostSample[]>([]);
  const [speed, setSpeed] = useState<SpeedMetrics | null>(null);
  const [speedLoading, setSpeedLoading] = useState(false);
  const [online, setOnline] = useState<OnlinePayload | null>(null);
  const [onlineOpen, setOnlineOpen] = useState(false);
  const [limitEdit, setLimitEdit] = useState<{ userId: string; email: string; up: string; down: string; minutes: string } | null>(null);
  const [limitBusy, setLimitBusy] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([
      api.get<Stats>('/api/users/stats').then(setStats).catch(() => setStats(null)),
      api.get<NodeStats>('/api/nodes/stats').then(setNodeStats).catch(() => setNodeStats(null)),
      api.get<HostMetrics>('/api/metrics/host')
        .then((value) => {
          setHost(value);
          setHistory((prev) => [...prev, toSample(value)].slice(-30));
        })
        .catch(() => setHost(null)),
      api.get<any[]>('/api/inbounds')
        .then((rows) => setInboundCount((Array.isArray(rows) ? rows : (rows as any).data || []).length))
        .catch(() => setInboundCount(null)),
      api.get<DoctorCheck[]>('/api/doctor')
        .then((checks) => setProblems((Array.isArray(checks) ? checks : []).filter((check) => check.severity !== 'ok')))
        .catch(() => setProblems([])),
      fetchUpdateStatus()
        .then(setUpdate)
        .catch(() => setUpdate(null)),
      api.get<OnlinePayload>('/api/traffic/online?minutes=2&limit=200')
        .then(setOnline)
        .catch(() => setOnline(null)),
      api
        .get<any>('/api/nodes')
        .then((nodes) =>
          setLoads(
            (Array.isArray(nodes) ? nodes : nodes.data || []).map((node: any) => ({
              name: node.name,
              cpu: Number(node.metrics?.[0]?.cpu || 0),
              ram: Number(node.metrics?.[0]?.ram || 0),
            })),
          ),
        )
        .catch(() => setLoads([])),
    ]);
    setRefreshing(false);
  }, []);

  const measureSpeed = useCallback(async () => {
    setSpeedLoading(true);
    try {
      setSpeed(await api.get<SpeedMetrics>('/api/metrics/speed'));
    } catch {
      setSpeed({
        downloadMbps: null,
        uploadMbps: null,
        measuredAt: new Date().toISOString(),
        error: 'failed',
      });
    } finally {
      setSpeedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isLoggedIn()) {
      window.location.href = '/login';
      return;
    }
    load();
  }, [load]);

  // Keep a short rolling history so the host charts show a live trend.
  useEffect(() => {
    if (!isLoggedIn()) return;
    const timer = window.setInterval(() => {
      api.get<HostMetrics>('/api/metrics/host')
        .then((value) => {
          setHost(value);
          setHistory((prev) => [...prev, toSample(value)].slice(-30));
        })
        .catch(() => undefined);
      api.get<OnlinePayload>('/api/traffic/online?minutes=2&limit=200')
        .then(setOnline)
        .catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const applyUserLimit = async () => {
    if (!limitEdit) return;
    setLimitBusy(true);
    try {
      const speedUpMbps = Math.max(0, parseInt(limitEdit.up || '0', 10) || 0);
      const speedDownMbps = Math.max(0, parseInt(limitEdit.down || '0', 10) || 0);
      const mins = Math.max(0, parseInt(limitEdit.minutes || '0', 10) || 0);
      const expiresAt = mins > 0 ? new Date(Date.now() + mins * 60_000).toISOString() : null;
      await api.patch(`/api/shaping/user/${limitEdit.userId}`, { speedUpMbps, speedDownMbps, expiresAt });
      setLimitEdit(null);
      const data = await api.get<OnlinePayload>('/api/traffic/online?minutes=2&limit=200').catch(() => null);
      if (data) setOnline(data);
    } catch (e: any) {
      alert(e.message || 'Failed');
    } finally {
      setLimitBusy(false);
    }
  };

  const clearUserLimit = async (userId: string) => {
    setLimitBusy(true);
    try {
      await api.post(`/api/shaping/user/${userId}/clear`);
      const data = await api.get<OnlinePayload>('/api/traffic/online?minutes=2&limit=200').catch(() => null);
      if (data) setOnline(data);
    } catch (e: any) {
      alert(e.message || 'Failed');
    } finally {
      setLimitBusy(false);
    }
  };

  const userStatus = [
    { name: t.activeUsers, value: stats?.active || 0 },
    { name: t.expired, value: stats?.expired || 0 },
    { name: t.disabledUsers, value: stats?.disabled || 0 },
  ];
  const nodeStatus = [
    { name: 'Online', value: nodeStats?.online || 0 },
    { name: 'Offline', value: nodeStats?.offline || 0 },
    { name: 'Error', value: nodeStats?.error || 0 },
  ];
  const totalUsers = stats?.total || 0;
  const totalNodes = nodeStats?.total || 0;

  return (
    <>
      <PageHeader
        eyebrow={t.overview}
        title={t.dashboard}
        subtitle={t.dashboardSubtitle}
        icon="grid"
        actions={
          <>
            <span className="inline-flex items-center gap-2 rounded-lg border border-success/25 bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success">
              <span className="animate-soft-pulse h-1.5 w-1.5 rounded-full bg-success" />
              {t.live}
            </span>
            <Button icon="refresh" size="sm" onClick={load} loading={refreshing}>{t.refresh}</Button>
          </>
        }
      />

      {update?.error && (
        <div className="mb-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          {t.updateCheckError.replace('{error}', update.error)}
        </div>
      )}

      {update?.updateAvailable && (
        <Card className="mb-4 border-warning/30 bg-warning/5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-warning/30 bg-warning/10 text-warning">
                <Icon name="download" size={18} />
              </div>
              <div>
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
                  {t.updateAvailable}
                  <Badge tone="warning">v{update.latestVersion}</Badge>
                </p>
                <p className="mt-1 text-xs text-muted">
                  {t.updateAvailableHint
                    .replace('{current}', update.currentVersion)
                    .replace('{latest}', update.latestVersion || '')}
                </p>
                {update.releaseUrl && (
                  <a
                    href={update.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-brand hover:underline"
                  >
                    {t.updateNotes}
                    <Icon name="external" size={12} />
                  </a>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {update.agents.outdated > 0 && (
                <Link href="/nodes">
                  <Badge tone="danger" dot>
                    {t.agentsOutdated.replace('{count}', String(update.agents.outdated))}
                  </Badge>
                </Link>
              )}
              <Button
                icon="download"
                variant="primary"
                onClick={() => setUpdateOpen(true)}
              >
                {t.updateNow}
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 sm:gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard delay={0} label={t.totalUsers} value={stats?.total ?? '—'} icon="users" tone="brand" hint={t.registeredAccounts} />
        <StatCard delay={60} label={t.activeUsers} value={stats?.active ?? '—'} icon="checkCircle" tone="success" hint={totalUsers ? `${Math.round(((stats?.active || 0) / totalUsers) * 100)}${t.percentOfUsers}` : undefined} />
        <StatCard delay={120} label={t.totalNodes} value={nodeStats?.total ?? '—'} icon="server" tone="cyan" hint={t.configuredNodes} />
        <StatCard delay={180} label={t.onlineNodes} value={nodeStats?.online ?? '—'} icon="activity" tone="success" hint={totalNodes ? `${Math.round(((nodeStats?.online || 0) / totalNodes) * 100)}% ${t.availability}` : undefined} />
        <StatCard delay={240} label={t.totalInbounds} value={inboundCount ?? '—'} icon="plug" tone="cyan" hint={t.configuredInbounds} />
        <Link href="/doctor" className="block min-w-0">
          <StatCard
            delay={300}
            label={t.problems}
            value={problems.length}
            icon={problems.length ? 'alert' : 'checkCircle'}
            tone={problems.length ? 'danger' : 'success'}
            hint={problems.length ? problems[0].title : t.noProblems}
          />
        </Link>
      </div>

      <div className="mt-3">
        <SectionTitle title={t.panelHost} subtitle={t.panelHostSubtitle} />
        <Card delay={0} className="mb-2.5 p-2.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
            <span className="text-subtle">{t.panelIp}</span>
            <span className="font-medium tabular-nums text-fg">{host?.panelIp ?? '—'}</span>
            <span className="text-subtle">•</span>
            <span className="text-subtle">{t.panelDomain}</span>
            <span className="max-w-[220px] truncate font-medium text-fg">{host?.panelDomain ?? '—'}</span>
            <span className="text-subtle">•</span>
            <span className="text-subtle">{t.panelFail2ban}</span>
            <Badge tone={host?.fail2ban == null ? 'warning' : host.fail2ban ? 'success' : 'danger'}>
              {host?.fail2ban == null ? '—' : host.fail2ban ? t.enabled : t.disabled}
            </Badge>
            <button
              type="button"
              onClick={measureSpeed}
              disabled={speedLoading}
              title={speedLoading ? t.speedMeasuring : speed?.error ? t.speedTestError : t.speedMeasure}
              className="ml-auto rounded-md border border-line px-2 py-1 font-medium text-muted transition-colors hover:border-brand/40 hover:text-fg disabled:opacity-60"
            >
              {speedLoading
                ? t.speedMeasuring
                : `${t.panelInternetSpeed}: ${speed?.downloadMbps ?? '—'} ↓ · ${speed?.uploadMbps ?? '—'} ↑ Mbps`}
            </button>
          </div>
        </Card>
        <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 sm:gap-3 xl:grid-cols-4">
          <MiniMetric
            delay={60}
            title={t.panelCpu}
            value={`${host?.cpu ?? '—'}${host ? '%' : ''}`}
            data={history}
            series={[{ key: 'cpu', color: 'var(--brand)' }]}
            domain={[0, 100]}
          />
          <MiniMetric
            delay={120}
            title={t.panelRam}
            value={`${host?.ram ?? '—'}${host ? '%' : ''}`}
            data={history}
            series={[{ key: 'ram', color: 'var(--cyan)' }]}
            domain={[0, 100]}
          />
          <MiniMetric
            delay={180}
            title={t.panelDisk}
            value={`${host?.disk ?? '—'}${host ? '%' : ''}`}
            data={history}
            series={[{ key: 'disk', color: 'var(--warning)' }]}
            domain={[0, 100]}
          />
          <MiniMetric
            delay={240}
            title={t.panelNetwork}
            value={host ? `${(host.networkRxBps * 8 / 1_000_000).toFixed(1)} ↓ · ${(host.networkTxBps * 8 / 1_000_000).toFixed(1)} ↑ Mbps` : '—'}
            data={history}
            series={[
              { key: 'rx', color: 'var(--success)' },
              { key: 'tx', color: 'var(--cyan)' },
            ]}
          />
        </div>
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <Card delay={240}>
          <SectionTitle title={t.usersByStatus} subtitle={t.distributionStatuses} />
          <div className="flex items-center gap-4">
            <div className="relative h-[150px] w-[150px] shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={userStatus} dataKey="value" nameKey="name" innerRadius={46} outerRadius={66} paddingAngle={3} stroke="none">
                    {userStatus.map((entry, index) => (
                      <Cell key={entry.name} fill={CHART_COLORS[index]} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-xl font-semibold tracking-tight text-fg tabular-nums">{totalUsers}</span>
                <span className="text-[11px] text-subtle">{t.total}</span>
              </div>
            </div>
            <div className="flex-1 space-y-3">
              {userStatus.map((item, index) => (
                <div key={item.name}>
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                    <span className="flex min-w-0 items-center gap-2 text-muted">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: CHART_COLORS[index] }} />
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span className="shrink-0 font-medium text-fg tabular-nums">{item.value}</span>
                  </div>
                  <ProgressBar value={totalUsers ? (item.value / totalUsers) * 100 : 0} tone={index === 0 ? 'success' : index === 1 ? 'warning' : 'danger'} />
                </div>
              ))}
            </div>
          </div>
        </Card>

        <Card delay={300}>
          <SectionTitle title={t.nodesByStatus} subtitle={t.healthAcrossLocations} />
          <ResponsiveContainer width="100%" height={180}>
            <BarChart data={nodeStatus} barSize={42}>
              <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 3" />
              <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: 'var(--subtle)', fontSize: 11 }} dy={8} />
              <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: 'var(--subtle)', fontSize: 11 }} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-2)' }} />
              <Bar dataKey="value" radius={[6, 6, 0, 0]}>
                {nodeStatus.map((entry, index) => (
                  <Cell key={entry.name} fill={CHART_COLORS[index]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Card>
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-3">
        <Card delay={360} className="xl:col-span-2">
          <SectionTitle title={t.nodeLoad} subtitle={t.cpuRamByNode} />
          {loads.length === 0 ? (
            <div className="grid h-[180px] place-items-center text-xs text-subtle">{t.noNodeMetrics}</div>
          ) : (
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={loads} barGap={4}>
                <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 3" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: 'var(--subtle)', fontSize: 10 }} dy={8} />
                <YAxis domain={[0, 100]} axisLine={false} tickLine={false} tick={{ fill: 'var(--subtle)', fontSize: 11 }} />
                <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-2)' }} />
                <Bar dataKey="cpu" name={t.cpu} fill="var(--brand)" radius={[4, 4, 0, 0]} />
                <Bar dataKey="ram" name={t.ram} fill="var(--cyan)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Card>

        <Card delay={420}>
          <SectionTitle title={t.trafficOverview} subtitle={t.aggregatedUsage} />
          <div className="rounded-lg border border-line bg-surface-2/60 p-3">
            <div className="flex items-center gap-3">
              <div className="grid h-8 w-8 place-items-center rounded-lg border border-cyan/25 bg-cyan/10 text-cyan">
                <Icon name="activity" size={20} />
              </div>
              <div>
                <p className="text-[11px] text-subtle">{t.trafficUsed}</p>
                <p className="text-xl font-semibold tracking-tight text-fg tabular-nums">{formatBytes(stats?.trafficUsed)}</p>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 border-t border-line pt-3">
              <div>
                <p className="text-[11px] text-subtle">{t.active}</p>
                <p className="mt-1 text-sm font-medium text-fg tabular-nums">{stats?.active ?? '—'}</p>
              </div>
              <div>
                <p className="text-[11px] text-subtle">{t.online}</p>
                <p className="mt-1 text-sm font-medium text-fg tabular-nums">{nodeStats?.online ?? '—'}</p>
              </div>
            </div>
          </div>
          <div className="mt-3 space-y-2">
            <Link href="/users" className="flex items-center justify-between rounded-lg border border-line bg-surface-2/40 px-3 py-2 text-xs text-muted transition-colors hover:border-line-2 hover:text-fg">
              <span className="flex items-center gap-2"><Icon name="users" size={18} className="text-brand" /> {t.manageSubscribers}</span>
              <Icon name="arrowUpRight" size={18} />
            </Link>
            <Link href="/nodes" className="flex items-center justify-between rounded-lg border border-line bg-surface-2/40 px-3 py-2 text-xs text-muted transition-colors hover:border-line-2 hover:text-fg">
              <span className="flex items-center gap-2"><Icon name="server" size={18} className="text-cyan" /> {t.inspectNodes}</span>
              <Icon name="arrowUpRight" size={18} />
            </Link>
          </div>
        </Card>
      </div>

      <div className="mt-3">
        <Card delay={480}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionTitle
              title={ru ? 'Онлайн сейчас' : 'Online now'}
              subtitle={ru ? `Топ по скорости за ${online?.minutes || 5} мин · всего ${online?.total ?? '—'}` : `Top by speed over ${online?.minutes || 5} min · total ${online?.total ?? '—'}`}
            />
            <Button size="sm" variant="secondary" onClick={() => setOnlineOpen(true)}>
              {ru ? 'Все онлайн' : 'All online'}
            </Button>
          </div>
          {!online?.items?.length ? (
            <div className="grid h-[120px] place-items-center text-xs text-subtle">{ru ? 'Нет активных пользователей' : 'No active users'}</div>
          ) : (
            <>
              <div className="space-y-2 sm:hidden">
                {online.items.slice(0, 5).map((u, i) => (
                  <div key={u.userId} className="flex items-center gap-3 rounded-lg border border-line bg-surface-2/40 p-2.5">
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-surface-3 text-[10px] text-subtle">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{u.username || u.email || u.userId.slice(0, 8)}</p>
                      <p className="text-[11px] text-subtle">↓ {formatBps(u.downBps)} · ↑ {formatBps(u.upBps)}</p>
                    </div>
                    <p className="shrink-0 text-xs font-medium tabular-nums text-fg">{formatBps(u.totalBps)}</p>
                  </div>
                ))}
              </div>
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-line text-[11px] text-subtle">
                      <th className="py-2 pr-3 font-medium">{ru ? 'Пользователь' : 'User'}</th>
                      <th className="py-2 pr-3 font-medium">↓</th>
                      <th className="py-2 pr-3 font-medium">↑</th>
                      <th className="py-2 pr-3 font-medium">{ru ? 'Всего' : 'Total'}</th>
                      <th className="py-2 font-medium">{ru ? 'Последняя активность' : 'Last seen'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {online.items.slice(0, 5).map((u, i) => (
                      <tr key={u.userId} className="border-b border-line/60 last:border-0">
                        <td className="py-2 pr-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-surface-2 text-[10px] text-subtle">{i + 1}</span>
                            <div className="min-w-0">
                              <p className="truncate font-medium text-fg">{u.username || u.email || u.userId.slice(0, 8)}</p>
                              <p className="truncate text-[11px] text-subtle">{u.email || u.userId.slice(0, 8)}</p>
                            </div>
                          </div>
                        </td>
                        <td className="py-2 pr-3 tabular-nums text-cyan">{formatBps(u.downBps)}</td>
                        <td className="py-2 pr-3 tabular-nums text-brand">{formatBps(u.upBps)}</td>
                        <td className="py-2 pr-3 tabular-nums font-medium text-fg">{formatBps(u.totalBps)}</td>
                        <td className="py-2 tabular-nums text-subtle">{new Date(u.lastSeenAt).toLocaleTimeString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      </div>

      <Modal
        open={onlineOpen}
        onClose={() => { setOnlineOpen(false); setLimitEdit(null); }}
        title={ru ? 'Пользователи онлайн' : 'Online users'}
        subtitle={ru ? `Окно ${online?.minutes || 5} мин · ${online?.total ?? 0} пользователей` : `${online?.minutes || 5} min window · ${online?.total ?? 0} users`}
        size="xl"
      >
        {limitEdit && (
          <div className="mb-3 rounded-lg border border-brand/25 bg-brand-soft/30 p-3">
            <p className="mb-2 text-xs font-medium text-fg">{ru ? 'Лимит скорости' : 'Speed limit'}: {limitEdit.email}</p>
            <div className="grid gap-2 sm:grid-cols-[140px_140px_140px_auto_auto] sm:items-end">
              <label className="text-[11px] text-subtle">
                <span className="mb-1 block">{ru ? 'Скачивание Mbps' : 'Down Mbps'}</span>
                <input type="number" min={0} className="field w-full" value={limitEdit.down} onChange={(e) => setLimitEdit({ ...limitEdit, down: e.target.value })} />
              </label>
              <label className="text-[11px] text-subtle">
                <span className="mb-1 block">{ru ? 'Загрузка Mbps' : 'Up Mbps'}</span>
                <input type="number" min={0} className="field w-full" value={limitEdit.up} onChange={(e) => setLimitEdit({ ...limitEdit, up: e.target.value })} />
              </label>
              <label className="text-[11px] text-subtle">
                <span className="mb-1 block">{ru ? 'Минут (0=постоянно)' : 'Minutes (0=permanent)'}</span>
                <input type="number" min={0} className="field w-full" value={limitEdit.minutes} onChange={(e) => setLimitEdit({ ...limitEdit, minutes: e.target.value })} />
              </label>
              <Button size="sm" loading={limitBusy} onClick={applyUserLimit}>{ru ? 'Применить' : 'Apply'}</Button>
              <Button size="sm" variant="secondary" onClick={() => setLimitEdit(null)}>{ru ? 'Отмена' : 'Cancel'}</Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[{d:10,u:10,m:60},{d:20,u:10,m:60},{d:50,u:20,m:120},{d:5,u:5,m:30}].map((p) => (
                <button key={`${p.d}-${p.u}-${p.m}`} type="button" className="rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:border-brand/40 hover:text-fg" onClick={() => setLimitEdit({ ...limitEdit, down: String(p.d), up: String(p.u), minutes: String(p.m) })}>
                  ↓{p.d}/↑{p.u} · {p.m}m
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="max-h-[60vh] overflow-auto -mx-1 px-1">
          {/* Mobile cards */}
          <div className="space-y-2 md:hidden">
            {(online?.items || []).map((u) => {
              const limited = (u.speedLimitDownMbps || 0) > 0 || (u.speedLimitUpMbps || 0) > 0;
              return (
                <div key={u.userId} className="rounded-lg border border-line bg-surface-2/40 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-fg">{u.username || u.email || u.userId.slice(0, 8)}</p>
                      <p className="truncate text-[11px] text-subtle">{u.email || u.userId}</p>
                    </div>
                    {limited && <span className="shrink-0 rounded-md bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning">↓{u.speedLimitDownMbps}/↑{u.speedLimitUpMbps}</span>}
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
                    <div><p className="text-subtle">↓</p><p className="tabular-nums text-cyan">{formatBps(u.downBps)}</p></div>
                    <div><p className="text-subtle">↑</p><p className="tabular-nums text-brand">{formatBps(u.upBps)}</p></div>
                    <div><p className="text-subtle">{ru ? 'Всего' : 'Total'}</p><p className="tabular-nums font-medium text-fg">{formatBps(u.totalBps)}</p></div>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <p className="text-[11px] text-subtle">{new Date(u.lastSeenAt).toLocaleTimeString()}</p>
                    <div className="flex gap-1.5">
                      <button type="button" className="rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:border-brand/40 hover:text-fg" onClick={() => setLimitEdit({ userId: u.userId, email: u.email || u.userId.slice(0,8), up: String(u.speedLimitUpMbps || 0), down: String(u.speedLimitDownMbps || 0), minutes: '60' })}>{ru ? 'Лимит' : 'Limit'}</button>
                      {limited && <button type="button" className="rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:border-danger/40 hover:text-danger" disabled={limitBusy} onClick={() => clearUserLimit(u.userId)}>{ru ? 'Снять' : 'Clear'}</button>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {/* Desktop table */}
          <table className="hidden w-full text-left text-xs md:table">
            <thead className="sticky top-0 bg-surface">
              <tr className="border-b border-line text-[11px] text-subtle">
                <th className="py-2 pr-3 font-medium">{ru ? 'Пользователь' : 'User'}</th>
                <th className="py-2 pr-3 font-medium">↓</th>
                <th className="py-2 pr-3 font-medium">↑</th>
                <th className="py-2 pr-3 font-medium">{ru ? 'Всего' : 'Total'}</th>
                <th className="py-2 pr-3 font-medium">{ru ? 'Лимит' : 'Limit'}</th>
                <th className="py-2 pr-3 font-medium">{ru ? 'Последняя активность' : 'Last seen'}</th>
                <th className="py-2 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {(online?.items || []).map((u) => {
                const limited = (u.speedLimitDownMbps || 0) > 0 || (u.speedLimitUpMbps || 0) > 0;
                return (
                  <tr key={u.userId} className="border-b border-line/60 last:border-0">
                    <td className="py-2 pr-3">
                      <p className="truncate font-medium text-fg">{u.username || u.email || u.userId.slice(0, 8)}</p>
                      <p className="truncate text-[11px] text-subtle">{u.email || u.userId}</p>
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-cyan">{formatBps(u.downBps)}</td>
                    <td className="py-2 pr-3 tabular-nums text-brand">{formatBps(u.upBps)}</td>
                    <td className="py-2 pr-3 tabular-nums font-medium text-fg">{formatBps(u.totalBps)}</td>
                    <td className="py-2 pr-3 text-[11px] text-subtle">
                      {limited ? <span className="text-warning">↓{u.speedLimitDownMbps}/↑{u.speedLimitUpMbps} Mbps</span> : '—'}
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-subtle">{new Date(u.lastSeenAt).toLocaleString()}</td>
                    <td className="py-2">
                      <div className="flex gap-1.5">
                        <button type="button" className="rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:border-brand/40 hover:text-fg" onClick={() => setLimitEdit({ userId: u.userId, email: u.email || u.userId.slice(0,8), up: String(u.speedLimitUpMbps || 0), down: String(u.speedLimitDownMbps || 0), minutes: '60' })}>{ru ? 'Лимит' : 'Limit'}</button>
                        {limited && <button type="button" className="rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:border-danger/40 hover:text-danger" disabled={limitBusy} onClick={() => clearUserLimit(u.userId)}>{ru ? 'Снять' : 'Clear'}</button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Modal>

      {updateOpen && <UpdateDialog open onClose={() => setUpdateOpen(false)} status={update} />}
    </>
  );
}
