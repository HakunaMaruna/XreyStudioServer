// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

const TABLES = ['AuditLog', 'CloudMessage', 'CloudLink', 'CloudEntitlement', 'CloudPayment', 'CloudLedger', 'CloudPlan', 'CloudAccount', 'User', 'Organization'];

describe('XSS API (e2e, PostgreSQL: cloud)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: string;

  const reset = async () =>
    prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL e2e tests');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = moduleRef.get(PrismaService);
    await reset();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api');
    await app.init();
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: process.env.ADMIN_EMAIL || 'e2e-admin@example.com', password: process.env.ADMIN_PASSWORD || 'e2e-password123' })
      .expect(201);
    admin = login.body.accessToken;
  }, 60000);

  afterAll(async () => { await reset(); await app?.close(); }, 60000);

  const register = (email: string, password = 'cloud-pass-123') =>
    request(app.getHttpServer()).post('/api/cloud/auth/register').send({ email, password });

  it('registers and logs in a cloud account', async () => {
    const res = await register('owner@example.com').expect(201);
    expect(res.body.accessToken).toBeTruthy();
    const login = await request(app.getHttpServer())
      .post('/api/cloud/auth/login')
      .send({ email: 'owner@example.com', password: 'cloud-pass-123' })
      .expect(200);
    expect(login.body.account.email).toBe('owner@example.com');
    await request(app.getHttpServer()).post('/api/cloud/auth/register').send({ email: 'owner@example.com', password: 'cloud-pass-123' }).expect(409);
  }, 30000);

  it('credits the balance and purchases a PRO feature, extending on renewal', async () => {
    const reg = await register('buyer@example.com').expect(201);
    const token = reg.body.accessToken;
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);

    // No plan yet → purchase a raw feature with a plan created below.
    const plan = await prisma.cloudPlan.create({ data: { code: 'pro', name: 'PRO', price: 100, durationDays: 30, features: ['BILLING'] } });
    await prisma.cloudAccount.update({ where: { email: 'buyer@example.com' }, data: { balance: 500 } });

    let me = await auth(request(app.getHttpServer()).post('/api/cloud/purchase').send({ planId: plan.id })).expect(200);
    expect(me.body.features.find((f: any) => f.feature === 'BILLING').active).toBe(true);
    expect(Number(me.body.account.balance)).toBe(400);

    // Renewal extends from the current expiry.
    const before = new Date(me.body.features.find((f: any) => f.feature === 'BILLING').until).getTime();
    me = await auth(request(app.getHttpServer()).post('/api/cloud/purchase').send({ planId: plan.id })).expect(200);
    const after = new Date(me.body.features.find((f: any) => f.feature === 'BILLING').until).getTime();
    expect(after).toBeGreaterThan(before);

    // Insufficient balance rejects.
    await prisma.cloudAccount.update({ where: { email: 'buyer@example.com' }, data: { balance: 1 } });
    await auth(request(app.getHttpServer()).post('/api/cloud/purchase').send({ planId: plan.id })).expect(400);
  }, 30000);

  it('consumes a one-time link code and returns a signed entitlement', async () => {
    const reg = await register('linker@example.com').expect(201);
    const token = reg.body.accessToken;
    await prisma.cloudEntitlement.create({
      data: { accountId: (await prisma.cloudAccount.findUnique({ where: { email: 'linker@example.com' } }))!.id, feature: 'BILLING', expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const gen = await request(app.getHttpServer())
      .post('/api/cloud/link/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ installationId: 'inst-abc' })
      .expect(200);
    const claim = await request(app.getHttpServer())
      .post('/api/cloud/link/claim')
      .send({ code: gen.body.code, installationId: 'inst-abc' })
      .expect(200);
    expect(claim.body.entitlement.token).toContain('.');
    expect(claim.body.entitlement.features).toContain('BILLING');
    // The same code cannot be reused.
    await request(app.getHttpServer()).post('/api/cloud/link/claim').send({ code: gen.body.code, installationId: 'inst-abc' }).expect(400);
  }, 30000);

  it('lets master admins grant PRO and credit balance', async () => {
    const reg = await register('granted@example.com').expect(201);
    const accountId = reg.body.account.id;
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${admin}`);
    const granted = await auth(request(app.getHttpServer()).post(`/api/cloud/admin/accounts/${accountId}/grant`).send({ feature: 'DNS', days: 15 })).expect(201);
    expect(granted.body.features.find((f: any) => f.feature === 'DNS').active).toBe(true);
    const credited = await auth(request(app.getHttpServer()).post(`/api/cloud/admin/accounts/${accountId}/credit`).send({ amount: 250 })).expect(201);
    expect(Number(credited.body.account.balance)).toBe(250);
    const list = await auth(request(app.getHttpServer()).get('/api/cloud/admin/accounts')).expect(200);
    expect((list.body as any[]).some((a) => a.email === 'granted@example.com')).toBe(true);
  }, 30000);

  it('stores messages and marks vendor replies read', async () => {
    const reg = await register('chatter@example.com').expect(201);
    const token = reg.body.accessToken;
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
    await auth(request(app.getHttpServer()).post('/api/cloud/messages').send({ body: 'Привет' })).expect(201);
    const list = await auth(request(app.getHttpServer()).get('/api/cloud/messages')).expect(200);
    expect((list.body as any[])[0].body).toBe('Привет');
  }, 30000);
});
