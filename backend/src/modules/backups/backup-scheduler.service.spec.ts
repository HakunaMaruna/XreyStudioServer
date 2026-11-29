// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BackupSchedulerService } from './backup-scheduler.service';

describe('BackupSchedulerService', () => {
  const settings = {
    id: 'default', enabled: true, intervalHours: 1, retention: 3,
    nextRunAt: null as Date | null, lastRunAt: null as Date | null,
  };
  let prisma: any;
  let backups: any;
  let notifications: any;
  let cluster: any;
  let lock: any;
  let service: BackupSchedulerService;

  const makeService = () =>
    new BackupSchedulerService(prisma, backups, notifications, cluster, lock);

  beforeEach(() => {
    prisma = {
      backupSettings: {
        upsert: jest.fn(async () => ({ ...settings })),
        update: jest.fn(async () => ({ ...settings })),
      },
    };
    backups = {
      create: jest.fn(async () => ({})),
      prune: jest.fn(async () => ({})),
    };
    notifications = { emit: jest.fn(async () => ({})) };
    cluster = { runsSchedulers: jest.fn(() => true) };
    lock = {
      withLock: jest.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => {
        await fn();
        return { ran: true };
      }),
    };
  });

  afterEach(() => service?.onModuleDestroy());

  it('does not schedule anything on a replica that does not run schedulers', async () => {
    cluster.runsSchedulers.mockReturnValue(false);
    service = makeService();
    await service.onModuleInit();

    expect(prisma.backupSettings.upsert).not.toHaveBeenCalled();
    expect(prisma.backupSettings.update).not.toHaveBeenCalled();
  });

  it('does not run a backup when another replica holds the cluster lock', async () => {
    lock.withLock.mockResolvedValue({ ran: false });
    service = makeService();
    await (service as any).run();

    expect(backups.create).not.toHaveBeenCalled();
    expect(backups.prune).not.toHaveBeenCalled();
  });

  it('runs one locked scheduled backup and prunes old backups', async () => {
    service = makeService();
    await (service as any).run();

    expect(lock.withLock).toHaveBeenCalledWith(
      'backups:scheduled', expect.any(Number), expect.any(Function),
    );
    expect(backups.create).toHaveBeenCalledTimes(1);
    expect(backups.create).toHaveBeenCalledWith('scheduled');
    expect(backups.prune).toHaveBeenCalledWith(3);
  });
});
