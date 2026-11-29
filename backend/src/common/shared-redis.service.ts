// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Global, Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

/**
 * Общий Redis-клиент для кластерного состояния (эфемерные ключи: nonce,
 * одноразовые коды). При отсутствии REDIS_URL методы деградируют в no-op, а
 * вызывающий код использует локальный fallback — одиночная установка работает
 * без Redis, как раньше.
 */
@Injectable()
export class SharedRedisService implements OnModuleDestroy {
  private readonly logger = new Logger(SharedRedisService.name);
  private readonly redis: Redis | null = null;
  private ready = false;

  constructor() {
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.redis = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2000,
    });
    this.redis.on('ready', () => { this.ready = true; });
    this.redis.on('error', () => { this.ready = false; });
    this.redis.on('close', () => { this.ready = false; });
    this.redis.connect().catch(() => { this.ready = false; });
  }

  /** Доступен ли Redis (иначе работаем только в памяти процесса). */
  isEnabled(): boolean {
    return Boolean(this.redis && this.ready);
  }

  /**
   * Атомарно пометить ключ как использованный: true — ключ был свободен и мы его
   * заняли; false — уже занят (повтор). Без Redis возвращает `null`, и вызывающий
   * использует локальную проверку.
   */
  async claimOnce(key: string, ttlMs: number): Promise<boolean | null> {
    if (!this.redis || !this.ready) return null;
    try {
      const result = await this.redis.set(key, '1', 'PX', Math.max(1000, ttlMs), 'NX');
      return result === 'OK';
    } catch {
      this.ready = false;
      return null;
    }
  }

  /** Проверить наличие ключа. Без Redis — null. */
  async exists(key: string): Promise<boolean | null> {
    if (!this.redis || !this.ready) return null;
    try {
      return Boolean(await this.redis.exists(key));
    } catch {
      this.ready = false;
      return null;
    }
  }

  /** Записать значение с TTL. Без Redis — no-op. */
  async set(key: string, value: string, ttlMs: number): Promise<void> {
    if (!this.redis || !this.ready) return;
    try {
      await this.redis.set(key, value, 'PX', Math.max(1000, ttlMs));
    } catch {
      this.ready = false;
    }
  }

  /** Прочитать значение. Без Redis — null. */
  async get(key: string): Promise<string | null> {
    if (!this.redis || !this.ready) return null;
    try {
      return await this.redis.get(key);
    } catch {
      this.ready = false;
      return null;
    }
  }

  /** Удалить ключ. Без Redis — no-op. */
  async del(key: string): Promise<void> {
    if (!this.redis || !this.ready) return;
    try {
      await this.redis.del(key);
    } catch {
      this.ready = false;
    }
  }

  onModuleDestroy() {
    this.redis?.disconnect();
  }
}

@Global()
@Module({
  providers: [SharedRedisService],
  exports: [SharedRedisService],
})
export class SharedRedisModule {}
