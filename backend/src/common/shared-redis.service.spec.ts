// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { SharedRedisService } from './shared-redis.service';

describe('SharedRedisService (no REDIS_URL)', () => {
  const original = process.env.REDIS_URL;
  let service: SharedRedisService;

  beforeEach(() => {
    delete process.env.REDIS_URL;
    service = new SharedRedisService();
  });

  afterAll(() => {
    if (original === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = original;
  });

  it('is disabled without REDIS_URL', () => {
    expect(service.isEnabled()).toBe(false);
  });

  it('degrades to null/no-op so callers can fall back to local state', async () => {
    await expect(service.claimOnce('k', 1000)).resolves.toBeNull();
    await expect(service.exists('k')).resolves.toBeNull();
    await expect(service.get('k')).resolves.toBeNull();
    await expect(service.set('k', 'v', 1000)).resolves.toBeUndefined();
    await expect(service.del('k')).resolves.toBeUndefined();
  });

  it('does not throw on destroy', () => {
    expect(() => service.onModuleDestroy()).not.toThrow();
  });
});
