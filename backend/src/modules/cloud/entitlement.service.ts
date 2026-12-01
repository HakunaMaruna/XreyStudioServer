// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { getJwtSecret } from '../../common/env';

export type CloudFeature = 'BILLING' | 'DNS' | 'DOMAINS' | 'ASSIST' | 'CLUSTER';

type Entitlement = {
  installationId: string;
  accountId: string;
  features: CloudFeature[];
  until: number;
  graceUntil: number;
  issuedAt: number;
};

const REFRESH_MS = 6 * 3600_000;

/**
 * Tenant-сторона PRO. Читает подписанный master'ом entitlement (хранится в
 * BillingSetting под ключом CLOUD_ENTITLEMENT) и решает, доступна ли фича.
 *
 * Пока `CLOUD_URL` не задан, все фичи включены — обновление панели не должно
 * ломать существующие self-hosted установки.
 */
@Injectable()
export class EntitlementService {
  private readonly logger = new Logger(EntitlementService.name);
  private cached: { value: Entitlement | null; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Облако настроено только если задан URL master'а. */
  enabled(): boolean {
    return Boolean(process.env.CLOUD_URL);
  }

  /** Демо-режим: UI показывает PRO как выключенный, но гейтинг не применяется. */
  demo(): boolean {
    return process.env.CLOUD_DEMO === 'true';
  }

  private secret() {
    return process.env.CLOUD_JWT_SECRET || getJwtSecret();
  }

  private async storedToken(): Promise<string | null> {
    const row = await this.prisma.billingSetting.findUnique({ where: { key: 'CLOUD_ENTITLEMENT' } });
    return row?.value || null;
  }

  private verify(token: string): Entitlement | null {
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expected = createHmac('sha256', this.secret()).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Entitlement; } catch { return null; }
  }

  /** Текущий разобранный entitlement (с кэшем на 6 часов). */
  async current(): Promise<Entitlement | null> {
    if (this.cached && Date.now() - this.cached.at < REFRESH_MS) return this.cached.value;
    const token = await this.storedToken();
    const value = token ? this.verify(token) : null;
    this.cached = { value, at: Date.now() };
    return value;
  }

  /** Сохранить свежий entitlement (после обмена link-кода или обновления). */
  async store(token: string) {
    await this.prisma.billingSetting.upsert({
      where: { key: 'CLOUD_ENTITLEMENT' },
      create: { key: 'CLOUD_ENTITLEMENT', value: token },
      update: { value: token },
    });
    this.cached = null;
  }

  /** Доступна ли фича: подписанный набор фич + срок действия подписи. */
  async hasFeature(feature: CloudFeature): Promise<boolean> {
    if (!this.enabled()) return true;
    const ent = await this.current();
    if (!ent) return false;
    if (Date.now() > ent.graceUntil) return false;
    return ent.features?.includes(feature) || false;
  }

  /** Бросает 402, если фича недоступна. В демо-режиме гейтинг не применяется. */
  async assertFeature(feature: CloudFeature): Promise<void> {
    if (!this.enabled() || this.demo()) return;
    if (!(await this.hasFeature(feature))) {
      throw new ForbiddenException({
        statusCode: 402,
        error: 'PRO required',
        message: `Feature ${feature} requires an active PRO subscription`,
        feature,
      });
    }
  }

  /** Отображаемое состояние PRO (для UI). В демо-режиме всё «выключено». */
  async displayState() {
    if (this.demo()) {
      return { configured: true, features: ['BILLING', 'DNS', 'DOMAINS', 'ASSIST', 'CLUSTER'].map((feature) => ({ feature, active: false, until: null })) };
    }
    const ent = await this.current();
    const active = this.enabled() ? (ent?.features || []) : null;
    return {
      configured: this.enabled(),
      features: ['BILLING', 'DNS', 'DOMAINS', 'ASSIST', 'CLUSTER'].map((feature) => ({
        feature,
        active: active === null ? true : active.includes(feature as CloudFeature),
        until: ent && active?.includes(feature as CloudFeature) ? new Date(ent.until).toISOString() : null,
      })),
    };
  }

  /** Связан ли tenant с облачным аккаунтом (есть сохранённый entitlement). */
  async isLinked(): Promise<boolean> {
    if (!this.enabled()) return true;
    return Boolean(await this.storedToken());
  }

  /** Публикация плагинов бесплатна, но требует облачного аккаунта. */
  async assertAccountForPublish(): Promise<void> {
    if (!this.enabled() || this.demo()) return;
    if (!(await this.isLinked())) {
      throw new ForbiddenException({
        statusCode: 402,
        error: 'Cloud account required',
        message: 'Register a cloud account to publish plugins to the catalog',
      });
    }
  }

  /** Обновить entitlement с master'а (tenant вызывает при старте/по кнопке). */
  async refresh(): Promise<Entitlement | null> {
    const base = (process.env.CLOUD_URL || '').replace(/\/+$/, '');
    const installationId = process.env.INSTALLATION_ID;
    if (!base || !installationId) return this.current();
    try {
      const res = await fetch(`${base}/api/cloud/link/snapshot?installationId=${encodeURIComponent(installationId)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return this.current();
      const data: any = await res.json();
      if (data?.token) {
        await this.store(data.token);
        return this.current();
      }
    } catch (error: any) {
      this.logger.warn(`Cloud entitlement refresh failed: ${error.message}`);
    }
    return this.current();
  }
}
