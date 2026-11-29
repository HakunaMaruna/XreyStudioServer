// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ForbiddenException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { EntitlementService } from './entitlement.service';

const SECRET = 'test-cloud-secret';
const sign = (payload: object) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
};

describe('EntitlementService', () => {
  const store: Record<string, string> = {};
  const prisma: any = {
    billingSetting: {
      findUnique: jest.fn(async ({ where }: any) => (store[where.key] ? { key: where.key, value: store[where.key] } : null)),
      upsert: jest.fn(async ({ where, create }: any) => { store[where.key] = create.value; return create; }),
    },
  };
  let service: EntitlementService;

  beforeEach(() => {
    for (const key of Object.keys(store)) delete store[key];
    process.env.CLOUD_JWT_SECRET = SECRET;
    delete process.env.CLOUD_URL;
    service = new EntitlementService(prisma);
    jest.clearAllMocks();
  });

  it('treats all features as enabled when the cloud is not configured', async () => {
    await expect(service.hasFeature('BILLING')).resolves.toBe(true);
    await expect(service.assertFeature('DNS')).resolves.toBeUndefined();
  });

  it('verifies a signed entitlement and gates missing features', async () => {
    process.env.CLOUD_URL = 'https://cloud.example.com';
    const token = sign({ installationId: 'i', accountId: 'a', features: ['BILLING'], until: Date.now() + 86_400_000, graceUntil: Date.now() + 86_400_000, issuedAt: Date.now() });
    store.CLOUD_ENTITLEMENT = token;
    await expect(service.hasFeature('BILLING')).resolves.toBe(true);
    await expect(service.hasFeature('DNS')).resolves.toBe(false);
    await expect(service.assertFeature('DNS')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('still allows a feature past its expiry within the grace window', async () => {
    process.env.CLOUD_URL = 'https://cloud.example.com';
    const token = sign({ installationId: 'i', accountId: 'a', features: ['BILLING'], until: Date.now() - 1000, graceUntil: Date.now() + 86_400_000, issuedAt: Date.now() });
    store.CLOUD_ENTITLEMENT = token;
    await expect(service.hasFeature('BILLING')).resolves.toBe(true);
    await expect(service.hasFeature('DNS')).resolves.toBe(false);
  });

  it('denies everything once the grace window has passed', async () => {
    process.env.CLOUD_URL = 'https://cloud.example.com';
    const token = sign({ installationId: 'i', accountId: 'a', features: ['BILLING'], until: Date.now() - 1000, graceUntil: Date.now() - 1000, issuedAt: Date.now() });
    store.CLOUD_ENTITLEMENT = token;
    await expect(service.hasFeature('BILLING')).resolves.toBe(false);
  });

  it('rejects a tampered entitlement', async () => {
    process.env.CLOUD_URL = 'https://cloud.example.com';
    const token = sign({ installationId: 'i', accountId: 'a', features: ['BILLING'], until: Date.now() + 1000, graceUntil: Date.now() + 1000, issuedAt: Date.now() });
    const [body] = token.split('.');
    store.CLOUD_ENTITLEMENT = `${body}.deadbeef`;
    await expect(service.hasFeature('BILLING')).resolves.toBe(false);
  });
});
