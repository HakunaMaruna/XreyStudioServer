// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable } from '@nestjs/common';

export type ProcessRole = 'api' | 'worker' | 'all';

/**
 * Кластерная роль процесса. Один и тот же образ backend запускается в разных
 * режимах:
 *  - `all`    — одиночная установка (по умолчанию), всё включено;
 *  - `api`    — только HTTP, фоновые планировщики выключены;
 *  - `worker` — планировщики включены, HTTP не обязателен.
 *
 * Роль задаётся `PROCESS_ROLE`. Периодические задачи дополнительно берут advisory-
 * lock, поэтому безопасны и при нескольких репликах.
 */
@Injectable()
export class ClusterService {
  role(): ProcessRole {
    const raw = (process.env.PROCESS_ROLE || 'all').toLowerCase();
    return raw === 'api' || raw === 'worker' ? raw : 'all';
  }

  /** Запускать ли фоновые периодические задачи в этом процессе. */
  runsSchedulers(): boolean {
    return this.role() !== 'api';
  }

  /** Должен ли процесс обслуживать HTTP (worker может быть без HTTP). */
  servesHttp(): boolean {
    return this.role() !== 'worker';
  }

  /** Идентификатор инстанса для логов/диагностики. */
  instanceId(): string {
    return `${process.env.HOSTNAME || 'xss'}-${process.pid}`;
  }
}
