// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import { Alert, Badge, Button, Card, Field, PageHeader, cn } from '../../components/ui';
import { Icon } from '../../components/icons';

type Ticket = {
  id: string; subject: string; status: string; priority: string;
  createdByEmail: string; organizationId: string | null; sourcePanelUrl: string | null;
  appVersion: string | null; lastMessageAt: string; unreadForMaster: boolean; unreadForTenant: boolean;
  createdAt: string; assignedToEmail: string | null;
};
type Msg = { id: string; authorType: string; authorLabel: string | null; body: string; internal: boolean; createdAt: string };
type Grant = { id: string; name: string; expiresAt: string; revokedAt: string | null; lastUsedAt: string | null; active: boolean; token?: string };

const STATUS_TONE: Record<string, 'neutral' | 'success' | 'warning' | 'danger'> = {
  OPEN: 'warning', IN_PROGRESS: 'neutral', WAITING_TENANT: 'warning', RESOLVED: 'success', CLOSED: 'danger',
};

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
  const bottomRef = useRef<HTMLDivElement>(null);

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
    if (!selected || !text.trim()) return;
    setBusy(true); setError('');
    try {
      await api.post(`/api/support/tickets/${selected}/messages`, { text: text.trim(), internal: isMaster ? internal : false });
      setText('');
      setInternal(false);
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

  return (
    <>
      <PageHeader
        title={isMaster ? 'Поддержка' : 'Поддержка'}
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
                <button key={v} onClick={() => setFilter(v)} className={cn('rounded px-2 py-1 text-[11px]', filter === v ? 'bg-brand/15 text-brand' : 'text-muted hover:bg-panel-2')}>{l}</button>
              ))}
            </div>
          </div>
          <div className="max-h-[70vh] overflow-y-auto">
            {tickets.length === 0 && <p className="p-4 text-xs text-muted">{t.supportNoTickets}</p>}
            {tickets.map((tk) => {
              const unread = isMaster ? tk.unreadForMaster : tk.unreadForTenant;
              return (
                <button key={tk.id} onClick={() => setSelected(tk.id)} className={cn('w-full border-b border-line p-3 text-left hover:bg-panel-2/50', selected === tk.id && 'bg-brand/5')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className={cn('truncate text-xs', unread ? 'font-semibold text-fg' : 'font-medium text-fg')}>{tk.subject}</p>
                      <p className="truncate text-[11px] text-muted">{tk.createdByEmail}{tk.organizationId ? '' : ' · master'}</p>
                    </div>
                    {unread && <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-brand" />}
                  </div>
                  <div className="mt-2 flex items-center gap-2">{statusBadge(tk.status)}<span className="text-[10px] text-subtle">{new Date(tk.lastMessageAt).toLocaleString()}</span></div>
                </button>
              );
            })}
          </div>
        </Card>

        <Card className="p-0 overflow-hidden flex flex-col min-h-[70vh]">
          {!ticket ? (
            <div className="grid flex-1 place-items-center p-8 text-center text-sm text-muted">
              <div><Icon name="activity" size={28} className="mx-auto mb-3 opacity-40" /><p>{t.supportSelect}</p></div>
            </div>
          ) : (
            <>
              <div className="border-b border-line p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-fg">{ticket.subject}</h2>
                    <p className="text-[11px] text-muted">{ticket.createdByEmail} · {ticket.sourcePanelUrl || '—'} · {ticket.appVersion || ''}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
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
              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {messages.map((m) => {
                  const mine = isMaster ? m.authorType === 'master' : m.authorType === 'tenant';
                  const system = m.authorType === 'system';
                  if (system) return <div key={m.id} className="text-center text-[11px] text-subtle">{m.body}</div>;
                  return (
                    <div key={m.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
                      <div className={cn('max-w-[85%] rounded-lg px-3 py-2 text-xs', mine ? 'bg-brand/15 text-fg' : 'bg-panel-2 text-fg', m.internal && 'border border-warning/40 bg-warning/10')}>
                        <div className="mb-1 flex items-center gap-2 text-[10px] text-muted">
                          <span className="font-medium">{m.authorLabel || m.authorType}</span>
                          {m.internal && <span className="text-warning">{t.supportInternal}</span>}
                          <span>{new Date(m.createdAt).toLocaleString()}</span>
                        </div>
                        <div className="whitespace-pre-wrap">{m.body}</div>
                      </div>
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>
              {ticket.status !== 'CLOSED' && (
                <div className="border-t border-line p-3">
                  <div className="flex items-end gap-2">
                    <textarea className="field min-h-[72px] flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder={`${t.supportMessage}... (Ctrl+Enter)`} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
                    <div className="flex flex-col gap-2">
                      {isMaster && <label className="flex items-center gap-1 text-[11px] text-muted"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />{t.supportInternal}</label>}
                      <Button variant="primary" loading={busy} onClick={() => void send()} disabled={!text.trim()}>{t.supportSend}</Button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </Card>

        <Card className="p-4 space-y-4">
          <div>
            <h3 className="text-xs font-semibold text-fg mb-2">Контекст</h3>
            {ticket ? (
              <div className="space-y-1 text-[11px] text-muted">
                <div><span className="text-subtle">Статус:</span> {statusLabel(ticket.status)}</div>
                <div><span className="text-subtle">Приоритет:</span> {priorityLabel(ticket.priority)}</div>
                <div><span className="text-subtle">Создан:</span> {new Date(ticket.createdAt).toLocaleString()}</div>
                <div><span className="text-subtle">Панель:</span> {ticket.sourcePanelUrl || '—'}</div>
                <div><span className="text-subtle">Версия:</span> {ticket.appVersion || '—'}</div>
              </div>
            ) : <p className="text-[11px] text-muted">Выберите тикет</p>}
          </div>

          {isMaster && ticket && (
            <div className="border-t border-line pt-4">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-fg">MCP-доступ агента</h3>
                <Button size="sm" onClick={() => { setShowGrant(!showGrant); setIssuedToken(''); }}>{t.supportGrantIssue}</Button>
              </div>
              <p className="text-[11px] text-muted mb-2">Агент подключается к <code className="text-[10px]">/api/mcp</code> с выданным токеном. Токен привязан к тикету, имеет срок и отзыв.</p>
              {showGrant && (
                <div className="space-y-2 mb-3 rounded border border-line p-2">
                  <Field label={t.supportGrantName}><input className="field" value={grantName} onChange={(e) => setGrantName(e.target.value)} /></Field>
                  <Field label={t.supportGrantTtl}><select className="field" value={grantTtl} onChange={(e) => setGrantTtl(Number(e.target.value))}>{[1,6,24,72,168].map(h => <option key={h} value={h}>{h} ч</option>)}</select></Field>
                  <label className="flex items-center gap-2 text-[11px] text-muted"><input type="checkbox" checked={grantNodes} onChange={(e) => setGrantNodes(e.target.checked)} />{t.supportNodesScope}</label>
                  <Button size="sm" variant="primary" loading={busy} onClick={() => void createGrant()}>{t.supportCreateToken}</Button>
                  {issuedToken && <div className="rounded bg-warning/10 border border-warning/30 p-2 text-[10px] break-all"><div className="font-semibold text-warning mb-1">{t.supportGrantTokenOnce}</div>{issuedToken}</div>}
                </div>
              )}
              <div className="space-y-2">
                {grants.length === 0 && <p className="text-[11px] text-muted">Грантов нет</p>}
                {grants.map(g => (
                  <div key={g.id} className="rounded border border-line p-2 text-[11px]">
                    <div className="flex items-center justify-between"><span className="font-medium text-fg">{g.name}</span>{g.active ? <Badge tone="success" dot>active</Badge> : <Badge tone="danger">revoked/expired</Badge>}</div>
                    <div className="text-muted">до {new Date(g.expiresAt).toLocaleString()}</div>
                    {g.active && <Button size="sm" variant="danger" className="mt-1" onClick={() => void revokeGrant(g.id)}>{t.supportGrantRevoke}</Button>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {isMaster && ticket && ticket.status !== 'CLOSED' && (
            <div className="border-t border-line pt-4">
              <Button size="sm" variant="danger" onClick={() => void setStatus('CLOSED')}>{t.supportClose}</Button>
            </div>
          )}
        </Card>
      </div>

      {showNew && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onClick={() => setShowNew(false)}>
          <div className="w-full max-w-lg rounded-xl border border-line bg-panel p-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-sm font-semibold mb-3">{t.supportNewTicket}</h3>
            <div className="space-y-3">
              <Field label={t.supportSubject}><input className="field" value={subject} onChange={e => setSubject(e.target.value)} placeholder="Кратко опишите проблему" /></Field>
              <Field label={t.supportMessage}><textarea className="field min-h-[120px]" value={newMsg} onChange={e => setNewMsg(e.target.value)} placeholder="Что случилось, что уже пробовали..." /></Field>
              <div className="flex justify-end gap-2">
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
