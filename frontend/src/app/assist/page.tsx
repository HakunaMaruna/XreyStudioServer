// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import { Alert, Badge, Button, Card, Field, PageHeader, cn } from '../../components/ui';
import { Icon } from '../../components/icons';

type Attachment = { name: string; url: string; size?: number; mime?: string };
type TicketContext = {
  panelUrl?: string | null; panelDomain?: string | null; panelIp?: string | null;
  appVersion?: string | null; capturedAt?: string;
  nodes?: { total: number; online: number; offline: number };
  users?: { total: number }; inbounds?: number;
};
type Ticket = {
  id: string; subject: string; status: string; priority: string;
  createdByEmail: string; organizationId: string | null; sourcePanelUrl: string | null;
  appVersion: string | null; lastMessageAt: string; unreadForMaster: boolean; unreadForTenant: boolean;
  createdAt: string; assignedToEmail: string | null; context?: TicketContext | null;
};
type Msg = { id: string; authorType: string; authorLabel: string | null; body: string; internal: boolean; createdAt: string; attachments?: Attachment[] | null };
type Grant = { id: string; name: string; expiresAt: string; revokedAt: string | null; lastUsedAt: string | null; active: boolean; token?: string };

const STATUS_TONE: Record<string, 'neutral' | 'success' | 'warning' | 'danger'> = {
  OPEN: 'warning', IN_PROGRESS: 'neutral', WAITING_TENANT: 'warning', RESOLVED: 'success', CLOSED: 'danger',
};

function formatSize(bytes?: number) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function downloadAttachment(url: string, name: string) {
  const token = typeof window !== 'undefined' ? localStorage.getItem('xss_access') || '' : '';
  const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name || 'attachment';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

function AttachmentList({ items, compact }: { items?: Attachment[] | null; compact?: boolean }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <div className={cn('mt-2 flex flex-wrap gap-2', compact && 'mt-1.5')}>
      {items.map((a, i) => (
        <button key={`${a.url}-${i}`} type="button" onClick={() => void downloadAttachment(a.url, a.name).catch(() => undefined)}
          className="inline-flex max-w-full items-center gap-2 rounded-lg border border-line bg-panel/60 px-2.5 py-1.5 text-[11px] text-fg hover:border-brand/40 hover:bg-brand/5">
          <Icon name="file" size={14} className="shrink-0 text-brand" />
          <span className="min-w-0 truncate">{a.name}</span>
          {a.size ? <span className="shrink-0 text-subtle">{formatSize(a.size)}</span> : null}
        </button>
      ))}
    </div>
  );
}

export default function SupportPage() {
  const { t } = useLang();
  const [me, setMe] = useState<{ role: string; organizationId?: string | null; email?: string } | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [filter, setFilter] = useState<string>('');
  const [selected, setSelected] = useState<string | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [text, setText] = useState('');
  const [internal, setInternal] = useState(false);
  const [subject, setSubject] = useState('');
  const [newMsg, setNewMsg] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showGrant, setShowGrant] = useState(false);
  const [grantName, setGrantName] = useState('Claude Agent');
  const [grantTtl, setGrantTtl] = useState(24);
  const [grantNodes, setGrantNodes] = useState(false);
  const [issuedToken, setIssuedToken] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const isMaster = me?.role === 'ADMIN' && !me?.organizationId;
  const statusLabel = (s: string) => ({ OPEN: t.supportStatusOpen, IN_PROGRESS: t.supportStatusInProgress, WAITING_TENANT: t.supportStatusWaiting, RESOLVED: t.supportStatusResolved, CLOSED: t.supportStatusClosed } as any)[s] || s;
  const priorityLabel = (p: string) => ({ low: t.supportPriorityLow, normal: t.supportPriorityNormal, high: t.supportPriorityHigh, urgent: t.supportPriorityUrgent } as any)[p] || p;

  const loadTickets = useCallback(async () => {
    try {
      const qs = filter ? `?status=${encodeURIComponent(filter)}` : '';
      const data = await api.get(`/api/support/tickets${qs}`);
      setTickets(Array.isArray(data) ? data : []);
    } catch (e: any) { setError(e.message); }
  }, [filter]);

  const loadThread = useCallback(async (id: string) => {
    try {
      const [tData, mData] = await Promise.all([
        api.get(`/api/support/tickets/${id}`),
        api.get(`/api/support/tickets/${id}/messages`),
      ]);
      setTicket(tData);
      setMessages(Array.isArray(mData) ? mData : []);
      if (isMaster) {
        const g = await api.get(`/api/support/tickets/${id}/grants`).catch(() => []);
        setGrants(Array.isArray(g) ? g : []);
      }
    } catch (e: any) { setError(e.message); }
  }, [isMaster]);

  useEffect(() => {
    if (!isLoggedIn()) { window.location.href = '/login'; return; }
    api.get('/api/auth/me').then(setMe).catch(() => {});
  }, []);

  useEffect(() => { if (me) void loadTickets(); }, [me, loadTickets]);
  useEffect(() => {
    if (!selected) return;
    void loadThread(selected);
    const timer = setInterval(() => void loadThread(selected), 5000);
    return () => clearInterval(timer);
  }, [selected, loadThread]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages.length]);

  const uploadFiles = async (files: FileList | null) => {
    if (!files || !selected) return;
    setUploading(true); setError('');
    try {
      for (const file of Array.from(files).slice(0, 5)) {
        const form = new FormData();
        form.append('file', file);
        const token = localStorage.getItem('xss_access') || '';
        const res = await fetch(`/api/support/tickets/${selected}/attachments`, {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: form,
        });
        if (!res.ok) {
          let msg = `Upload failed (${res.status})`;
          try { const d = await res.json(); msg = d.message || d.error || msg; } catch {}
          throw new Error(msg);
        }
        const att = await res.json();
        setAttachments((prev) => [...prev, att]);
      }
    } catch (e: any) { setError(e.message); } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const createTicket = async () => {
    if (!subject.trim() || !newMsg.trim()) return;
    setBusy(true); setError('');
    try {
      const tkt = await api.post('/api/support/tickets', { subject: subject.trim(), message: newMsg.trim() });
      setShowNew(false); setSubject(''); setNewMsg('');
      await loadTickets();
      setSelected(tkt.id);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const send = async () => {
    if (!selected || (!text.trim() && attachments.length === 0)) return;
    setBusy(true); setError('');
    try {
      await api.post(`/api/support/tickets/${selected}/messages`, {
        text: text.trim(),
        internal: isMaster ? internal : false,
        attachments: attachments.length ? attachments : undefined,
      });
      setText('');
      setInternal(false);
      setAttachments([]);
      await loadThread(selected);
      await loadTickets();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const setStatus = async (status: string) => {
    if (!selected) return;
    setBusy(true); setError('');
    try {
      await api.patch(`/api/support/tickets/${selected}`, { status });
      await loadThread(selected); await loadTickets();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const createGrant = async () => {
    if (!selected) return;
    setBusy(true); setError(''); setIssuedToken('');
    try {
      const res = await api.post(`/api/support/tickets/${selected}/grants`, { name: grantName.trim() || 'Agent', ttlHours: grantTtl, nodes: grantNodes });
      setIssuedToken(res.token || '');
      setNotice(t.supportTokenCopiedHint);
      await loadThread(selected);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const revokeGrant = async (grantId: string) => {
    if (!selected) return;
    setBusy(true);
    try { await api.post(`/api/support/tickets/${selected}/grants/${grantId}/revoke`); await loadThread(selected); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const statusBadge = (s: string) => <Badge tone={STATUS_TONE[s] || 'neutral'} dot>{statusLabel(s)}</Badge>;
  const ctx = ticket?.context;

  return (
    <>
      <PageHeader
        title="Поддержка"
        subtitle={isMaster ? 'Входящие обращения от tenant-панелей и чат с клиентами' : t.assistSubtitle}
        actions={<Button icon="plus" variant="primary" onClick={() => setShowNew(true)}>{t.supportNewTicket}</Button>}
      />
      {error && <Alert tone="danger">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}

      <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)_320px]">
        <Card className="p-0 overflow-hidden">
          <div className="border-b border-line p-3">
            <div className="flex gap-1 flex-wrap">
              {[['', t.supportAll], ['OPEN', t.supportFilterOpen], ['IN_PROGRESS', t.supportFilterInProgress], ['WAITING_TENANT', t.supportFilterWaiting], ['RESOLVED', t.supportFilterResolved]].map(([v, l]) => (
                <button key={v} onClick={() => setFilter(v)} className={cn('rounded-md px-2.5 py-1.5 text-[11px] transition-colors', filter === v ? 'bg-brand/15 text-brand font-medium' : 'text-muted hover:bg-panel-2 hover:text-fg')}>{l}</button>
              ))}
            </div>
          </div>
          <div className="max-h-[70vh] overflow-y-auto">
            {tickets.length === 0 && <p className="p-4 text-xs text-muted">{t.supportNoTickets}</p>}
            {tickets.map((tk) => {
              const unread = isMaster ? tk.unreadForMaster : tk.unreadForTenant;
              return (
                <button key={tk.id} onClick={() => setSelected(tk.id)} className={cn('w-full border-b border-line/70 p-3.5 text-left transition-colors hover:bg-panel-2/50', selected === tk.id && 'bg-brand/5 border-l-2 border-l-brand')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className={cn('truncate text-xs', unread ? 'font-semibold text-fg' : 'font-medium text-fg')}>{tk.subject}</p>
                      <p className="truncate text-[11px] text-muted mt-0.5">{tk.createdByEmail}</p>
                    </div>
                    {unread && <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-brand" />}
                  </div>
                  <div className="mt-2 flex items-center gap-2">{statusBadge(tk.status)}<span className="text-[10px] text-subtle">{new Date(tk.lastMessageAt).toLocaleString()}</span></div>
                </button>
              );
            })}
          </div>
        </Card>

        <Card className="p-0 overflow-hidden flex flex-col min-h-[72vh]">
          {!ticket ? (
            <div className="grid flex-1 place-items-center p-8 text-center text-sm text-muted">
              <div><Icon name="activity" size={32} className="mx-auto mb-3 opacity-30" /><p>{t.supportSelect}</p></div>
            </div>
          ) : (
            <>
              <div className="border-b border-line bg-panel/30 px-4 py-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-fg truncate">{ticket.subject}</h2>
                    <p className="text-[11px] text-muted mt-0.5 truncate">{ticket.createdByEmail} · {ticket.sourcePanelUrl || ticket.context?.panelDomain || '—'}{ticket.appVersion ? ` · v${ticket.appVersion}` : ''}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {statusBadge(ticket.status)}
                    {isMaster && ticket.status !== 'CLOSED' && (
                      <>
                        <Button size="sm" onClick={() => void setStatus('IN_PROGRESS')}>В работу</Button>
                        <Button size="sm" onClick={() => void setStatus('WAITING_TENANT')}>Ждёт клиента</Button>
                        <Button size="sm" variant="primary" onClick={() => void setStatus('RESOLVED')}>Решено</Button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto p-4 bg-gradient-to-b from-transparent to-panel/10">
                {messages.map((m) => {
                  const mine = isMaster ? m.authorType === 'master' : m.authorType === 'tenant';
                  const system = m.authorType === 'system';
                  if (system) return <div key={m.id} className="flex justify-center"><span className="rounded-full bg-panel-2 px-3 py-1 text-[11px] text-subtle">{m.body}</span></div>;
                  return (
                    <div key={m.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
                      <div className={cn(
                        'max-w-[82%] rounded-2xl px-4 py-3 text-[13px] shadow-sm',
                        mine ? 'bg-brand/12 text-fg rounded-br-md' : 'bg-surface-2/90 text-fg border border-line/60 rounded-bl-md',
                        m.internal && 'border border-warning/40 bg-warning/10',
                      )}>
                        <div className="mb-1.5 flex items-center gap-2 text-[10px] text-muted">
                          <span className="font-medium text-fg/80">{m.authorLabel || m.authorType}</span>
                          {m.internal && <span className="rounded bg-warning/20 px-1.5 py-0.5 text-warning">{t.supportInternal}</span>}
                          <span className="ml-auto">{new Date(m.createdAt).toLocaleString()}</span>
                        </div>
                        {m.body && <div className="whitespace-pre-wrap leading-relaxed">{m.body}</div>}
                        <AttachmentList items={m.attachments} />
                      </div>
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>

              {ticket.status !== 'CLOSED' && (
                <div className="border-t border-line bg-panel/40 p-3">
                  {attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-2">
                      {attachments.map((a, i) => (
                        <span key={`${a.url}-${i}`} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel px-2 py-1 text-[11px] text-fg">
                          <Icon name="file" size={13} className="text-brand" />
                          <span className="max-w-[180px] truncate">{a.name}</span>
                          <button type="button" className="text-muted hover:text-danger" onClick={() => setAttachments((p) => p.filter((_, idx) => idx !== i))}>×</button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-2 rounded-xl border border-line bg-app/40 p-2">
                    <input ref={fileRef} type="file" className="hidden" multiple onChange={(e) => void uploadFiles(e.target.files)} />
                    <Button variant="ghost" size="sm" icon="plus" onClick={() => fileRef.current?.click()} loading={uploading} disabled={uploading} title="Прикрепить файл" />
                    <textarea
                      className="min-h-[44px] max-h-40 flex-1 resize-y bg-transparent px-2 py-2 text-sm text-fg outline-none placeholder:text-subtle"
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      placeholder={`${t.supportMessage}... (Ctrl+Enter)`}
                      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }}
                    />
                    {isMaster && (
                      <label className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted hover:bg-panel-2">
                        <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                        {t.supportInternal}
                      </label>
                    )}
                    <Button variant="primary" className="shrink-0 self-center" loading={busy} onClick={() => void send()} disabled={!text.trim() && attachments.length === 0}>
                      {t.supportSend}
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </Card>

        <div className="space-y-4">
          <Card className="p-4 space-y-4">
            <div>
              <h3 className="text-xs font-semibold text-fg mb-3">Контекст тикета</h3>
              {ticket ? (
                <div className="space-y-2 text-[11px]">
                  <div className="flex justify-between gap-3"><span className="text-subtle">Статус</span><span className="text-fg">{statusLabel(ticket.status)}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-subtle">Приоритет</span><span className="text-fg">{priorityLabel(ticket.priority)}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-subtle">Создан</span><span className="text-fg text-right">{new Date(ticket.createdAt).toLocaleString()}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-subtle">Домен панели</span><span className="text-fg text-right break-all">{ctx?.panelDomain || (ticket.sourcePanelUrl ? (() => { try { return new URL(ticket.sourcePanelUrl!).hostname; } catch { return ticket.sourcePanelUrl; } })() : '—')}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-subtle">URL панели</span><span className="text-fg text-right break-all">{ctx?.panelUrl || ticket.sourcePanelUrl || '—'}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-subtle">IP панели</span><span className="text-fg">{ctx?.panelIp || '—'}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-subtle">Версия</span><span className="text-fg">{ctx?.appVersion || ticket.appVersion || '—'}</span></div>
                </div>
              ) : <p className="text-[11px] text-muted">Выберите тикет</p>}
            </div>

            {ticket && ctx && (
              <div className="border-t border-line pt-4">
                <h3 className="text-xs font-semibold text-fg mb-3">Статистика панели</h3>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-line bg-panel-2/40 p-2.5">
                    <div className="text-[10px] text-subtle">Ноды online</div>
                    <div className="text-sm font-semibold text-fg">{ctx.nodes?.online ?? '—'}<span className="text-xs font-normal text-muted"> / {ctx.nodes?.total ?? '—'}</span></div>
                  </div>
                  <div className="rounded-lg border border-line bg-panel-2/40 p-2.5">
                    <div className="text-[10px] text-subtle">Пользователи</div>
                    <div className="text-sm font-semibold text-fg">{ctx.users?.total ?? '—'}</div>
                  </div>
                  <div className="rounded-lg border border-line bg-panel-2/40 p-2.5">
                    <div className="text-[10px] text-subtle">Инбаунды</div>
                    <div className="text-sm font-semibold text-fg">{ctx.inbounds ?? '—'}</div>
                  </div>
                  <div className="rounded-lg border border-line bg-panel-2/40 p-2.5">
                    <div className="text-[10px] text-subtle">Ноды offline</div>
                    <div className="text-sm font-semibold text-fg">{ctx.nodes?.offline ?? '—'}</div>
                  </div>
                </div>
                {ctx.capturedAt && <p className="mt-2 text-[10px] text-subtle">Снимок: {new Date(ctx.capturedAt).toLocaleString()}</p>}
              </div>
            )}
          </Card>

          {isMaster && ticket && (
            <Card className="p-4">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-fg">MCP-доступ агента</h3>
                <Button size="sm" onClick={() => { setShowGrant(!showGrant); setIssuedToken(''); }}>{t.supportGrantIssue}</Button>
              </div>
              <p className="text-[11px] text-muted mb-2">Агент подключается к <code className="text-[10px]">/api/mcp</code> с выданным токеном.</p>
              {showGrant && (
                <div className="space-y-2 mb-3 rounded-lg border border-line p-3 bg-panel-2/20">
                  <Field label={t.supportGrantName}><input className="field" value={grantName} onChange={(e) => setGrantName(e.target.value)} /></Field>
                  <Field label={t.supportGrantTtl}><select className="field" value={grantTtl} onChange={(e) => setGrantTtl(Number(e.target.value))}>{[1,6,24,72,168].map(h => <option key={h} value={h}>{h} ч</option>)}</select></Field>
                  <label className="flex items-center gap-2 text-[11px] text-muted"><input type="checkbox" checked={grantNodes} onChange={(e) => setGrantNodes(e.target.checked)} />{t.supportNodesScope}</label>
                  <Button size="sm" variant="primary" loading={busy} onClick={() => void createGrant()}>{t.supportCreateToken}</Button>
                  {issuedToken && <div className="rounded-lg bg-warning/10 border border-warning/30 p-2 text-[10px] break-all"><div className="font-semibold text-warning mb-1">{t.supportGrantTokenOnce}</div>{issuedToken}</div>}
                </div>
              )}
              <div className="space-y-2">
                {grants.length === 0 && <p className="text-[11px] text-muted">Грантов нет</p>}
                {grants.map(g => (
                  <div key={g.id} className="rounded-lg border border-line p-2.5 text-[11px]">
                    <div className="flex items-center justify-between"><span className="font-medium text-fg">{g.name}</span>{g.active ? <Badge tone="success" dot>active</Badge> : <Badge tone="danger">revoked/expired</Badge>}</div>
                    <div className="text-muted mt-1">до {new Date(g.expiresAt).toLocaleString()}</div>
                    {g.active && <Button size="sm" variant="danger" className="mt-2" onClick={() => void revokeGrant(g.id)}>{t.supportGrantRevoke}</Button>}
                  </div>
                ))}
              </div>
            </Card>
          )}

          {isMaster && ticket && ticket.status !== 'CLOSED' && (
            <Card className="p-4">
              <Button size="sm" variant="danger" onClick={() => void setStatus('CLOSED')}>{t.supportClose}</Button>
            </Card>
          )}
        </div>
      </div>

      {showNew && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={() => setShowNew(false)}>
          <div className="w-full max-w-lg rounded-xl border border-line bg-panel p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-sm font-semibold mb-4">{t.supportNewTicket}</h3>
            <div className="space-y-3">
              <Field label={t.supportSubject}><input className="field" value={subject} onChange={e => setSubject(e.target.value)} placeholder="Кратко опишите проблему" /></Field>
              <Field label={t.supportMessage}><textarea className="field min-h-[120px]" value={newMsg} onChange={e => setNewMsg(e.target.value)} placeholder="Что случилось, что уже пробовали..." /></Field>
              <p className="text-[11px] text-subtle">К тикету автоматически прикрепится контекст панели: домен, IP, версия, статус нод и базовая статистика.</p>
              <div className="flex justify-end gap-2 pt-1">
                <Button onClick={() => setShowNew(false)}>{t.supportCancel}</Button>
                <Button variant="primary" loading={busy} onClick={() => void createTicket()} disabled={!subject.trim() || !newMsg.trim()}>{t.supportCreate}</Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
