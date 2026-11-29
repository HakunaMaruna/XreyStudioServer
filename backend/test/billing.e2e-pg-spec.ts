// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

const TABLES = [
  'AuditLog',
  'RefreshToken',
  'BillingSetting',
  'BillingSubscription',
  'Payment',
  'SubscriptionPlan',
  'Device',
  'InboundClient',
  'Inbound',
  'Node',
  'User',
  'Organization',
];

describe('XSS API (e2e, PostgreSQL: billing)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: string;
  const password = 'billing-e2e-pass-123';
  const secret = 'rsk_e2e_signing_secret';
  const auth = (req: request.Test, bearer: string = admin) => req.set('Authorization', `Bearer ${bearer}`);

  const reset = async () =>
    prisma.$executeRawUnsafe(
      `TRUNCATE ${TABLES.map((table) => `"${table}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );

  const sign = (timestamp: string, body: Buffer) =>
    createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');

  const setSettings = (values: Record<string, string>) =>
    auth(request(app.getHttpServer()).patch('/api/billing/settings').send(values)).expect(200);

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL e2e tests');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = moduleRef.get(PrismaService);
    await reset();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.setGlobalPrefix('api');
    await app.init();
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: process.env.ADMIN_EMAIL || 'e2e-admin@example.com', password: process.env.ADMIN_PASSWORD || 'e2e-password123' })
      .expect(201);
    admin = login.body.accessToken;
    expect(admin).toBeTruthy();
  }, 60000);

  afterAll(async () => {
    await reset();
    await app?.close();
  }, 60000);

  const createPlan = async (body: Record<string, unknown>) =>
    auth(request(app.getHttpServer()).post('/api/payments/plans').send(body)).expect(201);

  const createOperator = async (email: string, organizationId: string) => {
    await auth(
      request(app.getHttpServer())
        .post('/api/users')
        .send({ email, password, role: 'OPERATOR', organizationId }),
    ).expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return login.body.accessToken as string;
  };

  it('creates a tenant-scoped plan and exposes it on the public storefront', async () => {
    const plan = await createPlan({ name: 'Стандарт', price: 299.5, trafficGb: 100, durationDays: 30, deviceLimit: 3, highlight: true, features: ['Без логов'] });
    expect(plan.body).toMatchObject({ name: 'Стандарт', deviceLimit: 3, highlight: true });

    const publicList = await request(app.getHttpServer()).get('/api/public/plans').expect(200);
    expect(publicList.body).toHaveLength(1);
    expect(publicList.body[0]).toMatchObject({ name: 'Стандарт', price: '299.5', trafficGb: 100 });
    expect(publicList.body[0].features).toEqual(['Без логов']);
  });

  it('keeps plans tenant-scoped: an operator never sees another organization plan', async () => {
    const other = await prisma.organization.create({ data: { name: 'Other', slug: `other-${Date.now()}` } });
    await prisma.subscriptionPlan.create({ data: { name: 'Hidden', price: 999, trafficGb: 1, durationDays: 1, organizationId: other.id } });

    // Admin sees everything…
    const adminList = await auth(request(app.getHttpServer()).get('/api/payments/plans')).expect(200);
    expect((adminList.body as Array<{ name: string }>).map((p) => p.name)).toEqual(expect.arrayContaining(['Стандарт', 'Hidden']));

    // …an operator only sees their own organization's plans.
    const operator = await createOperator('billing-op@example.com', other.id);
    const opList = await auth(request(app.getHttpServer()).get('/api/payments/plans'), operator).expect(200);
    const opNames = (opList.body as Array<{ name: string }>).map((p) => p.name);
    expect(opNames).toContain('Hidden');
    expect(opNames).not.toContain('Стандарт');

    // The public storefront for an organization never leaks another org's plans.
    const publicOther = await request(app.getHttpServer()).get('/api/public/plans').query({ org: other.slug }).expect(200);
    expect((publicOther.body as Array<{ name: string }>).map((p) => p.name)).toEqual(['Hidden']);
  });

  it('creates a checkout that rejects an unknown plan and yields a pay URL when configured', async () => {
    await request(app.getHttpServer())
      .post('/api/billing/checkout')
      .send({ planId: 'missing', email: 'buyer@example.com' })
      .expect(404);

    const plan = await prisma.subscriptionPlan.findFirst({ where: { name: 'Стандарт' } });
    await setSettings({ ROLLYPAY_API_KEY: 'rpk_test', ROLLYPAY_SIGNING_SECRET: secret, ROLLYPAY_BASE_URL: 'https://rollypay.io' });
    process.env.PANEL_URL = 'https://panel.example.com';
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ payment_id: 'pay_x', order_id: 'x', status: 'created', pay_url: 'https://pay.rollypay.io/pay/tok', amount: '299.50', payment_currency: 'RUB' }),
    });
    const res = await request(app.getHttpServer())
      .post('/api/billing/checkout')
      .send({ planId: plan!.id, email: 'buyer@example.com' })
      .expect(200);
    expect(res.body.url).toBe('https://pay.rollypay.io/pay/tok');
    // The stored payment must use the plan price, never a client-supplied amount.
    const payment = await prisma.payment.findFirst({ where: { externalId: 'pay_x' } });
    expect(payment?.amount.toString()).toBe('299.5');
    expect(payment?.status).toBe('pending');
  });

  it('does not leak secrets through the settings endpoint but reports them configured', async () => {
    const res = await auth(request(app.getHttpServer()).get('/api/billing/settings')).expect(200);
    expect(res.body.configured.ROLLYPAY_API_KEY).toBe(true);
    expect(res.body.configured.ROLLYPAY_SIGNING_SECRET).toBe(true);
    expect(res.body.values.ROLLYPAY_API_KEY).toBeUndefined();
    expect(res.body.values.ROLLYPAY_SIGNING_SECRET).toBeUndefined();
    expect(res.body.values.ROLLYPAY_BASE_URL).toBe('https://rollypay.io');
  });

  it('marks a paid webhook, activates the user and ignores duplicates', async () => {
    const user = await prisma.user.create({
      data: { email: 'paid@example.com', passwordHash: 'x', role: 'USER', status: 'DISABLED' },
    });
    const plan = await prisma.subscriptionPlan.findFirst({ where: { name: 'Стандарт' } });
    const payment = await prisma.payment.create({
      data: { userId: user.id, planId: plan!.id, amount: 299.5, currency: 'RUB', status: 'pending', provider: 'rollypay', externalId: 'pay_paid' },
    });

    const body = JSON.stringify({ event_type: 'payment.paid', payment_id: 'pay_paid', order_id: payment.id, status: 'paid', amount: '299.50', currency: 'RUB', test: false });
    const ts = String(Math.floor(Date.now() / 1000));
    await request(app.getHttpServer())
      .post('/api/billing/rollypay/webhook')
      .set('X-Signature', sign(ts, Buffer.from(body)))
      .set('X-Timestamp', ts)
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(200);

    const updated = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(updated?.status).toBe('paid');
    expect(updated?.paidAt).toBeTruthy();
    const activated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(activated?.status).toBe('ACTIVE');
    expect(activated?.expiresAt).toBeTruthy();
    expect(activated?.deviceLimit).toBe(3);

    // Duplicate event must not double-provision.
    await request(app.getHttpServer())
      .post('/api/billing/rollypay/webhook')
      .set('X-Signature', sign(ts, Buffer.from(body)))
      .set('X-Timestamp', ts)
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(200);
    expect((await prisma.payment.findUnique({ where: { id: payment.id } }))?.status).toBe('paid');
  });

  it('rejects a webhook with a bad signature', async () => {
    const body = Buffer.from(JSON.stringify({ event_type: 'payment.paid', payment_id: 'nope' }));
    const ts = String(Math.floor(Date.now() / 1000));
    await request(app.getHttpServer())
      .post('/api/billing/rollypay/webhook')
      .set('X-Signature', 'deadbeef')
      .set('X-Timestamp', ts)
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(403);
  });

  it('exposes the customer account by subscription token without auth', async () => {
    const user = await prisma.user.findFirst({ where: { email: 'paid@example.com' } });
    const res = await request(app.getHttpServer()).get('/api/billing/my').query({ token: user!.subscriptionToken }).expect(200);
    expect(res.body.user.email).toBe('paid@example.com');
    expect(res.body.payments.length).toBeGreaterThanOrEqual(1);
    await request(app.getHttpServer()).get('/api/billing/my').query({ token: 'invalid' }).expect(404);
  });
});
