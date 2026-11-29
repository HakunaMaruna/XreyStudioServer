// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ClusterController } from './cluster.controller';

describe('ClusterController', () => {
  const now = Date.now();
  const prisma: any = {
    $queryRaw: jest.fn(async () => [{ '?column?': 1 }]),
    clusterLock: {
      findMany: jest.fn(async () => [
        { key: 'health-checks:run', ownerId: 'node-a-1', expiresAt: new Date(now + 60_000) },
        { key: 'reports:digest', ownerId: null, expiresAt: new Date(now - 1000) },
      ]),
    },
  };
  const cluster: any = {
    role: () => 'worker',
    instanceId: () => 'node-a-1',
    runsSchedulers: () => true,
  };
  const redis: any = { isEnabled: () => true };

  let controller: ClusterController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new ClusterController(prisma, cluster, redis);
  });

  it('reports role, instance and data-node health', async () => {
    const status = await controller.status();
    expect(status).toMatchObject({ role: 'worker', instanceId: 'node-a-1', runsSchedulers: true, db: 'ok', redis: 'ok' });
  });

  it('marks each lock held or free by expiry', async () => {
    const status = await controller.status();
    const held = status.locks.find((l) => l.key === 'health-checks:run');
    const free = status.locks.find((l) => l.key === 'reports:digest');
    expect(held?.active).toBe(true);
    expect(free?.active).toBe(false);
  });

  it('degrades gracefully when the database is unreachable', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('down'));
    const status = await controller.status();
    expect(status.db).toBe('error');
    expect(status.locks).toEqual([]);
  });

  it('reports redis as disabled when not configured', async () => {
    redis.isEnabled = () => false;
    const status = await controller.status();
    expect(status.redis).toBe('disabled');
  });
});
