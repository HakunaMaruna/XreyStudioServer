// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { TokenRevocationService } from './token-revocation.service';

const mockRedisInstances: any[] = [];

jest.mock('ioredis', () => {
  class FakeRedis {
    private ready = false;
    private readonly store = new Map<string, string>();
    private readonly handlers: Record<string, Array<() => void>> = {};

    constructor(_url: string, _options: unknown) {
      mockRedisInstances.push(this);
    }
    on(event: string, handler: () => void) {
      (this.handlers[event] ||= []).push(handler);
      return this;
    }
    async connect() {}
    async set(key: string, value: string) {
      this.store.set(key, value);
    }
    async exists(key: string) {
      return this.store.has(key) ? 1 : 0;
    }
    disconnect() {}
    makeReady() {
      this.ready = true;
      for (const handler of this.handlers.ready || []) handler();
    }
    has(key: string) {
      return this.store.has(key);
    }
  }
  return { __esModule: true, default: FakeRedis };
});

describe('TokenRevocationService', () => {
  beforeEach(() => {
    mockRedisInstances.length = 0;
    delete process.env.REDIS_URL;
  });

  it('marks a JTI as revoked until its expiry', async () => {
    const service = new TokenRevocationService();
    await service.revoke('jti-1', Date.now() + 60_000);
    expect(await service.isRevoked('jti-1')).toBe(true);
    expect(await service.isRevoked('jti-2')).toBe(false);
    service.onModuleDestroy();
  });

  it('fails closed instead of keeping a revocation only in local memory', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    const service = new TokenRevocationService();
    const redis = mockRedisInstances[mockRedisInstances.length - 1];

    await expect(service.revoke('jti-offline', Date.now() + 60_000))
      .rejects.toThrow(/Redis/);
    expect(redis.has('xss:revoked:jti-offline')).toBe(false);
    // Unknown status must not be treated as "not revoked" on another replica.
    expect(await service.isRevoked('jti-offline')).toBe(true);

    delete process.env.REDIS_URL;
    service.onModuleDestroy();
  });

  it('stores revocations in shared Redis once it is available', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    const service = new TokenRevocationService();
    const redis = mockRedisInstances[mockRedisInstances.length - 1];
    redis.makeReady();

    await service.revoke('jti-shared', Date.now() + 60_000);
    expect(redis.has('xss:revoked:jti-shared')).toBe(true);
    expect(await service.isRevoked('jti-shared')).toBe(true);

    delete process.env.REDIS_URL;
    service.onModuleDestroy();
  });
});
