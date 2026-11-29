// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ClusterService } from '../src/common/cluster.service';
import { ClusterLockService } from '../src/common/cluster-lock.service';
import { SettingsService } from '../src/modules/settings/settings.service';

describe('cluster primitives (PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let lock: ClusterLockService;
  let settings: SettingsService;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL e2e tests');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = moduleRef.get(PrismaService);
    lock = moduleRef.get(ClusterLockService);
    settings = moduleRef.get(SettingsService);
    app = moduleRef.createNestApplication();
    await app.init();
    await prisma.clusterLock.deleteMany({});
  }, 60000);

  afterAll(async () => {
    await prisma.clusterLock.deleteMany({}).catch(() => undefined);
    await app?.close();
  }, 60000);

  it('grants the lock to exactly one holder and re-acquires after expiry', async () => {
    // Two "instances" simulate two replicas racing for the same lock.
    const other = new ClusterLockService(prisma, {
      instanceId: () => 'other-instance',
    } as ClusterService);

    const first = await lock.tryAcquire('test:job', 60_000);
    const second = await other.tryAcquire('test:job', 60_000);
    expect(first).toBe(true);
    expect(second).toBe(false);

    await lock.release('test:job');
    expect(await other.tryAcquire('test:job', 60_000)).toBe(true);

    // Expired lease is re-acquirable by another owner.
    await prisma.clusterLock.update({ where: { key: 'test:job' }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await lock.tryAcquire('test:job', 60_000)).toBe(true);
  }, 30000);

  it('runs a locked job once among concurrent callers', async () => {
    let executions = 0;
    const run = () => lock.withLock('test:once', 60_000, async () => { executions += 1; });
    await Promise.all([run(), run(), run()]);
    expect(executions).toBe(1);
    await lock.release('test:once');
  }, 30000);

  it('persists panel settings in the database (cluster-wide, not a local file)', async () => {
    const updated = await settings.update({ rateLimit: 321, sessionMinutes: 17 });
    expect(updated.rateLimit).toBe(321);
    // A fresh read comes from the DB, so every replica sees the same value.
    const row = await prisma.panelSettings.findUnique({ where: { id: 'default' } });
    expect((row?.settings as any).rateLimit).toBe(321);
    const reread = await settings.get();
    expect(reread.sessionMinutes).toBe(17);
  }, 30000);
});
