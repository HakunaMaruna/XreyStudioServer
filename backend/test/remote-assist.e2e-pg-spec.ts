// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { SettingsService } from '../src/modules/settings/settings.service';
import { remoteAssistSignature } from '../src/modules/remote-assist/signature';

const TABLES = [
  'AuditLog', 'RefreshToken', 'Payment', 'SubscriptionPlan', 'InboundFallback', 'InboundClient',
  'Inbound', 'ConfigRevision', 'NodeMetric', 'Node', 'Host', 'Rule', 'HealthCheck', 'UserTraffic',
  'Device', 'SubscriptionTemplate', 'ConfigProfile', 'Squad', 'GeodataCategory', 'User',
  'Organization', 'RemoteAssistRequest', 'RemoteAssistSession', 'RemoteAssistMessage',
];

const MASTER_SECRET = 'e2e-remote-assist-secret-123';
const PANEL = 'https://msc.h2onetwork.pro';

describe('XSS API (e2e, PostgreSQL: remote assist)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let fetchSpy: jest.SpyInstance;
  const password = 'assist-e2e-pass-123';
  const auth = (req: request.Test, bearer: string = token) => req.set('Authorization', `Bearer ${bearer}`);

  const reset = async () => {
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${TABLES.map((table) => `"${table}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );
  };

  const login = async (email: string) => {
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password: process.env.ADMIN_PASSWORD || 'e2e-password123' })
      .expect(201);
    return response.body.accessToken as string;
  };

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL e2e tests');
    process.env.REMOTE_ASSIST_MASTER_TOKEN = MASTER_SECRET;
    process.env.REMOTE_ASSIST_ASSISTANT_TOKEN = 'e2e-assistant-secret-123';
    process.env.PANEL_URL = PANEL;
    process.env.REMOTE_ASSIST_OWNER_EMAILS = 'e2e-admin@example.com';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = moduleRef.get(PrismaService);
    await reset();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api');
    await app.init();

    const settings = moduleRef.get(SettingsService);
    await settings.update({
      remoteAssistEnabled: true,
      remoteAssistPlanRequired: false,
      remoteAssistChannel: 'chat',
      remoteAssistMasterUrl: PANEL,
    });
    token = await login(process.env.ADMIN_EMAIL || 'e2e-admin@example.com');
    expect(token).toBeTruthy();
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 202 } as Response);
  }, 60000);

  afterAll(async () => {
    fetchSpy?.mockRestore();
    await reset();
    await app?.close();
  }, 60000);

  const masterBody = (sessionId: string) => {
    const requestId = randomUUID();
    const base = {
      requestId,
      sessionId,
      callbackUrl: `${PANEL}/api/mcp`,
      tenantPanelUrl: PANEL,
      scope: { panel: true, nodes: false, root: false },
      note: null,
      requestedBy: { userId: randomUUID(), email: 'admin@example.com', organizationId: null },
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      nonce: randomUUID(),
      timestamp: Date.now(),
    };
    return { ...base, signature: remoteAssistSignature(MASTER_SECRET, base) };
  };

  const createRequestFor = async (sessionId: string) => {
    const body = masterBody(sessionId);
    await request(app.getHttpServer()).post('/api/remote-assist/requests').send(body).expect(202);
    return prisma.remoteAssistRequest.findUnique({ where: { requestId: body.requestId } });
  };

  it('creates a session, returns the raw token once and stores only its hash', async () => {
    const response = await auth(request(app.getHttpServer()).post('/api/remote-assist/sessions'))
      .send({ scope: { panel: true, nodes: false }, note: 'help' })
      .expect(201);
    expect(response.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(response.body.session).toMatchObject({ status: 'PENDING', channel: 'chat' });
    expect(response.body.session.scope).toEqual({ panel: true, nodes: false, root: false });
    const stored = await prisma.remoteAssistSession.findUnique({ where: { id: response.body.session.id } });
    expect(stored?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(response.body.token);
  });

  it('accepts a signed master request, rejects duplicates, bad signatures and replays', async () => {
    const session = await prisma.remoteAssistSession.findFirst();
    expect(session).not.toBeNull();
    const body = masterBody(session!.id);
    await request(app.getHttpServer()).post('/api/remote-assist/requests').send(body).expect(202, { status: 'queued', requestId: body.requestId });
    await request(app.getHttpServer()).post('/api/remote-assist/requests').send(body).expect(202);
    expect(await prisma.remoteAssistRequest.count()).toBe(1);

    await request(app.getHttpServer()).post('/api/remote-assist/requests')
      .send({ ...body, requestId: randomUUID(), signature: '00'.repeat(32) }).expect(400);
    await request(app.getHttpServer()).post('/api/remote-assist/requests')
      .send({ ...masterBody(session!.id), timestamp: Date.now() - 600000 }).expect(400);

    const replay = masterBody(session!.id);
    await request(app.getHttpServer()).post('/api/remote-assist/requests').send(replay).expect(202);
    const { signature: _oldSignature, ...reusedBase } = replay;
    const reusedBase2 = { ...reusedBase, requestId: randomUUID() };
    const reusedNonce = { ...reusedBase2, signature: remoteAssistSignature(MASTER_SECRET, reusedBase2 as any) };
    await request(app.getHttpServer()).post('/api/remote-assist/requests').send(reusedNonce).expect(400);
    const requests = await auth(request(app.getHttpServer()).get('/api/remote-assist/requests')).expect(200);
    expect(requests.body).toHaveLength(2);
  });

  it('does not allow MCP access until the owner approves, then revokes immediately', async () => {
    const created = await auth(request(app.getHttpServer()).post('/api/remote-assist/sessions'))
      .send({ note: 'second' }).expect(201);
    const bearer = created.body.token as string;
    const requestRow = await createRequestFor(created.body.session.id);
    expect(requestRow).not.toBeNull();

    const before = await request(app.getHttpServer()).post('/api/mcp')
      .set('Authorization', `Bearer ${bearer}`)
      .set('Content-Type', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(before.status).toBe(401);

    await auth(request(app.getHttpServer()).post(`/api/remote-assist/requests/${requestRow!.requestId}/approve`))
      .send({ scope: { panel: true, nodes: false } }).expect(201);
    const after = await request(app.getHttpServer()).post('/api/mcp')
      .set('Authorization', `Bearer ${bearer}`)
      .set('Content-Type', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(after.status).not.toBe(401);

    await auth(request(app.getHttpServer()).post(`/api/remote-assist/sessions/${created.body.session.id}/revoke`)).expect(201);
    await request(app.getHttpServer()).post('/api/mcp')
      .set('Authorization', `Bearer ${bearer}`)
      .set('Content-Type', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);

    const sessions = await auth(request(app.getHttpServer()).get('/api/remote-assist/sessions')).expect(200);
    expect(sessions.body.find((item: any) => item.id === created.body.session.id)).toMatchObject({ status: 'REVOKED' });
  });

  it('keeps one chat visible to tenant, owner and assistant', async () => {
    const created = await auth(request(app.getHttpServer()).post('/api/remote-assist/sessions'))
      .send({ note: 'chat-test' }).expect(201);
    const sessionId = created.body.session.id as string;
    const requestRow = await createRequestFor(sessionId);
    await auth(request(app.getHttpServer()).post(`/api/remote-assist/requests/${requestRow!.requestId}/approve`))
      .send({ scope: { panel: true, nodes: false } }).expect(201);

    await auth(request(app.getHttpServer()).post(`/api/remote-assist/sessions/${sessionId}/messages`))
      .send({ text: 'Не работает подключение' }).expect(201);
    await request(app.getHttpServer()).post('/api/remote-assist/assistant/messages')
      .set('x-assistant-token', 'e2e-assistant-secret-123')
      .send({ sessionId, text: 'Проверяю конфиг' }).expect(201);

    const tenantChat = await auth(request(app.getHttpServer()).get(`/api/remote-assist/sessions/${sessionId}/messages`)).expect(200);
    expect(tenantChat.body.map((m: any) => m.authorType)).toEqual(expect.arrayContaining(['tenant', 'assistant']));
    const ownerChat = await auth(request(app.getHttpServer()).get(`/api/remote-assist/requests/${requestRow!.requestId}/messages`)).expect(200);
    expect(ownerChat.body).toHaveLength(tenantChat.body.length);

    const assistantSessions = await request(app.getHttpServer()).get('/api/remote-assist/assistant/sessions')
      .set('x-assistant-token', 'e2e-assistant-secret-123').expect(200);
    const mine = assistantSessions.body.find((s: any) => s.id === sessionId);
    expect(mine.token).toBe(created.body.token);
    expect(mine.callbackUrl).toMatch(/^https:\/\//);
  });
});
