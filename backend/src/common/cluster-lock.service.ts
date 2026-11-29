// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ClusterService } from './cluster.service';

/**
 * Распределённая аренда для периодических задач. Гарантирует, что в кластере
 * задача выполняется не более чем одним процессом одновременно.
 *
 * Почему не session advisory lock: Prisma использует пул соединений, поэтому
 * парные lock/unlock не гарантированно попадают в одно соединение. Вместо этого
 * — таблица `ClusterLock` с атомарным условным обновлением (compare-and-set):
 * владельцем становится тот, кто перевёл строку из «свободна/просрочена» в свою.
 */
@Injectable()
export class ClusterLockService {
  private readonly logger = new Logger(ClusterLockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cluster: ClusterService,
  ) {}

  /** Захватить аренду. true — мы владелец и должны выполнить работу. */
  async tryAcquire(key: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(Date.now() + ttlMs);
    const ownerId = this.cluster.instanceId();
    // Ensure the row exists (first ever run). Ignore the unique race.
    await this.prisma.clusterLock
      .create({ data: { key } })
      .catch(() => undefined);
    const updated = await this.prisma.clusterLock.updateMany({
      where: { key, OR: [{ expiresAt: null }, { expiresAt: { lt: now } }] },
      data: { ownerId, expiresAt },
    });
    return updated.count === 1;
  }

  /** Освободить аренду, если мы владелец. */
  async release(key: string): Promise<void> {
    await this.prisma.clusterLock.updateMany({
      where: { key, ownerId: this.cluster.instanceId() },
      data: { expiresAt: new Date() },
    }).catch(() => undefined);
  }

  /**
   * Выполнить задачу под арендой. Если аренду взять не удалось — пропустить тик.
   * Ошибку внутри задачи логируем и проглатываем, чтобы не сломать таймер.
   */
  async withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<{ ran: boolean; result?: T }> {
    if (!(await this.tryAcquire(key, ttlMs))) return { ran: false };
    try {
      const result = await fn();
      return { ran: true, result };
    } catch (error: any) {
      this.logger.warn(`Locked job ${key} failed: ${error?.message || error}`);
      return { ran: true };
    } finally {
      await this.release(key);
    }
  }
}
