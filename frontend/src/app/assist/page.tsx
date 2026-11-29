// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, isLoggedIn } from '../../lib/api';
import { useLang } from '../../lib/i18n';
import { Alert, Badge, Button, Field, Modal, PageHeader, Toggle } from '../../components/ui';
import { ProGate } from '../../components/pro-gate';

type Session = {
  id: string; requestId: string; status: string; scope: { panel: boolean; nodes: boolean; root: boolean };
  note: string | null; expiresAt: string; createdAt: string; approvedAt?: string | null;
};
type RequestRow = {
  id: string; requestId: string; sessionId: string; status: string; tenantPanelUrl: string;
  note: string | null; expiresAt: string; createdAt: string;
  requestedBy: { email: string };
};
type Message = { id: string; authorType: string; authorLabel: string | null; text: string; createdAt: string };
type PlanRow = {
  id: string; kind: string; preview: Record<string, unknown>; expiresAt: string; status: string;
  actor: { userId: string; role: string };
};
type Selection = { id: string; kind: 'request' | 'session'; requestId?: string };

function AssistPageInner() {
  const { t } = useLang();
  const [me, setMe] = useState<{ role: string } | null>(null);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [scopeNodes, setScopeNodes] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [approvalToken, setApprovalToken] = useState('');

  const load = useCallback(async () => {
    try {
      const [who, sess] = await Promise.all([
        api.get('/api/auth/me').catch(() => null),
        api.get('/api/remote-assist/sessions'),
      ]);
      setMe(who);
      setSessions(Array.isArray(sess) ? sess : (sess as any).items || []);
      if (who?.role === 'ADMIN') {
        const [reqs, pendingPlans] = await Promise.all([
          api.get('/api/remote-assist/requests').catch(() => []),
          api.get('/api/remote-assist/plans').catch(() => []),
        ]);
        setRequests(Array.isArray(reqs) ? reqs : (reqs as any).items || []);
        setPlans(Array.isArray(pendingPlans) ? pendingPlans : []);
      }
    } catch (e: any) { setError(e.message || String(e)); }
  }, []);

  const loadMessages = useCallback(async () => {
    if (!selected) { setMessages([]); return; }
    try {
      const path = selected.kind === 'request'
        ? `/api/remote-assist/requests/${selected.requestId}/messages`
        : `/api/remote-assist/sessions/${selected.id}/messages`;
      const rows = await api.get(path);
      setMessages(Array.isArray(rows) ? rows : []);
    } catch { setMessages([]); }
  }, [selected]);

  useEffect(() => {
    if (!isLoggedIn()) { window.location.href = '/login'; return; }
    void load();
  }, [load]);

  useEffect(() => {
    void loadMessages();
    const timer = setInterval(() => void loadMessages(), 4000);
    return () => clearInterval(timer);
  }, [loadMessages]);

  const call = async () => {
    setBusy(true); setError('');
    try {
      const result = await api.post('/api/remote-assist/sessions', { scope: { panel: true, nodes: scopeNodes }, note });
      setNotice(result.token ? 'Токен выдан однократно — передайте его владельцу панели.' : '');
      setOpen(false); setNote(''); await load();
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const approve = async (row: RequestRow, nodes: boolean) => {
    setBusy(true); setError('');
    try {
      await api.post(`/api/remote-assist/requests/${row.requestId}/approve`, { scope: { panel: true, nodes } });
      setSelected({ id: row.sessionId, kind: 'request', requestId: row.requestId });
      await load();
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const revoke = async (session: Session) => {
    setBusy(true); setError('');
    try {
      await api.post(`/api/remote-assist/sessions/${session.id}/revoke`);
      await load();
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const approvePlan = async (plan: PlanRow) => {
    if (!approvalToken.trim()) { setError(t.assistApprovalTokenRequired); return; }
    setBusy(true); setError('');
    try {
      await api.post(`/api/remote-assist/plans/${plan.id}/approve`, { approvalToken: approvalToken.trim() });
      setApprovalToken('');
      setNotice(t.assistPlanApproved);
      await load();
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const send = async () => {
    if (!selected || !text.trim()) return;
    setBusy(true); setError('');
    try {
      const path = selected.kind === 'request'
        ? `/api/remote-assist/requests/${selected.requestId}/messages`
        : `/api/remote-assist/sessions/${selected.id}/messages`;
      await api.post(path, { text: text.trim() });
      setText(''); await loadMessages();
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const tone = (status: string) => status === 'ACTIVE' ? 'success' : status === 'REVOKED' || status === 'CANCELLED' ? 'danger' : 'warning' as const;

  return (
    <>
      <PageHeader title={t.assist} subtitle={t.assistSubtitle} actions={
        <Button icon="plus" variant="primary" onClick={() => { setOpen(true); setError(''); }}>{t.assistCall}</Button>
      } />
      {error && <Alert tone="danger">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      <p className="mb-4 text-xs text-muted">{me?.role === 'ADMIN' ? t.assistOwnerNote : t.assistTenantNote}</p>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4">
          <div className="rounded-lg border border-line bg-panel p-3">
            <h2 className="mb-2 text-sm font-semibold">{t.assistRequests}</h2>
            {requests.length === 0 && <p className="text-xs text-muted">{t.assistNoRequests}</p>}
            {requests.map((row) => (
              <div key={row.id} className="mb-2 rounded border border-line p-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <button className="truncate text-left font-medium" onClick={() => setSelected({ id: row.sessionId, kind: 'request', requestId: row.requestId })}>
                    {row.requestedBy?.email || row.tenantPanelUrl}
                  </button>
                  <Badge tone={tone(row.status)} dot>{row.status}</Badge>
                </div>
                {row.note && <p className="mt-1 opacity-80">{row.note}</p>}
                {row.status === 'QUEUED' && (
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="primary" loading={busy} onClick={() => void approve(row, false)}>{t.assistApprove}</Button>
                    <Button size="sm" onClick={() => void approve(row, true)}>{t.assistScopeNodes}</Button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-line bg-panel p-3">
            <h2 className="mb-2 text-sm font-semibold">{t.assistSessions}</h2>
            {sessions.length === 0 && <p className="text-xs text-muted">{t.assistNoSessions}</p>}
            {sessions.map((row) => (
              <div key={row.id} className="mb-2 flex items-center justify-between gap-2 rounded border border-line p-2 text-xs">
                <button className="truncate text-left" onClick={() => setSelected({ id: row.id, kind: 'session' })}>
                  {row.note || row.id.slice(0, 8)}
                </button>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge tone={tone(row.status)} dot>{row.status === 'PENDING' ? t.assistPending : row.status === 'ACTIVE' ? t.assistActive : row.status === 'REVOKED' ? t.assistRevoked : row.status}</Badge>
                  {row.status === 'ACTIVE' && <Button size="sm" variant="danger" loading={busy} onClick={() => void revoke(row)}>{t.assistRevoke}</Button>}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-line bg-panel p-3 lg:col-span-3">
          <h2 className="mb-2 text-sm font-semibold">{t.assistPlans}</h2>
          {plans.length === 0 && <p className="text-xs text-subtle">{t.assistNoPlans}</p>}
          {plans.map((plan) => (
            <div key={plan.id} className="mb-2 rounded border border-line p-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-fg">{plan.kind}</span>
                <span className="text-[10px] text-subtle">{new Date(plan.expiresAt).toLocaleString()}</span>
              </div>
              <pre className="mono mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-[10px] text-muted">{JSON.stringify(plan.preview, null, 2)}</pre>
              <div className="mt-2 flex items-center gap-2">
                <input type="password" aria-label={t.assistApprovalToken} className="field flex-1" placeholder={t.assistApprovalToken} value={approvalToken} onChange={(e) => setApprovalToken(e.target.value)} />
                <Button size="sm" variant="primary" loading={busy} onClick={() => void approvePlan(plan)}>{t.assistApprovePlan}</Button>
              </div>
            </div>
          ))}
        </div>
        <div className="rounded-lg border border-line bg-panel p-3 lg:col-span-2">
          <h2 className="mb-2 text-sm font-semibold">{t.assistChat}</h2>
          {!selected && <p className="text-xs text-muted">{t.assistNoSessions}</p>}
          <div className="mb-3 max-h-[420px] space-y-2 overflow-y-auto">
            {messages.length === 0 && <p className="text-xs text-muted">{t.assistEmptyChat}</p>}
            {messages.map((m) => (
              <div key={m.id} className={`rounded p-2 text-xs ${m.authorType === 'assistant' ? 'ml-6 bg-brand/10' : m.authorType === 'owner' ? 'mr-6 bg-warning/10' : 'mr-6 bg-panel-2'}`}>
                <div className="mb-1 font-semibold">{m.authorLabel || m.authorType}</div>
                <div className="whitespace-pre-wrap">{m.text}</div>
              </div>
            ))}
          </div>
          {selected && (
            <div className="flex items-end gap-2">
              <textarea className="field min-h-[64px] flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder={t.assistNote} />
              <Button icon="check" variant="primary" loading={busy} onClick={() => void send()}>{t.assistSend}</Button>
            </div>
          )}
        </div>
      </div>

      <Modal open={open} title={t.assistCall} onClose={() => setOpen(false)}>
        <div className="space-y-3">
          <Field label={t.assistNote}>
            <textarea className="field min-h-[96px]" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Toggle checked={scopeNodes} onChange={setScopeNodes} label={t.assistScopeNodes} />
          <p className="text-xs text-muted">{t.assistTenantNote}</p>
          <Button icon="plus" variant="primary" loading={busy} onClick={() => void call()}>{t.assistCall}</Button>
        </div>
      </Modal>
    </>
  );
}

export default function AssistPage() {
  const { t } = useLang();
  return (
    <ProGate feature="ASSIST" title={t.assist}>
      <AssistPageInner />
    </ProGate>
  );
}
