// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, Injectable } from '@nestjs/common';
import { decryptSecret, encryptSecret } from '../../common/secret-crypto';
import { PrismaService } from '../../prisma/prisma.service';

export const BILLING_KEYS = [
  'ROLLYPAY_API_KEY',
  'ROLLYPAY_SIGNING_SECRET',
  'ROLLYPAY_TERMINAL_ID',
  'ROLLYPAY_BASE_URL',
  'ROLLYPAY_TEST',
] as const;

export type BillingKey = (typeof BILLING_KEYS)[number];

// Non-secret values are returned to the UI so saved settings reappear on reload.
// Secrets (API key, signing secret) stay write-only.
const NON_SECRET_KEYS: ReadonlySet<string> = new Set([
  'ROLLYPAY_TERMINAL_ID',
  'ROLLYPAY_BASE_URL',
  'ROLLYPAY_TEST',
]);

@Injectable()
export class BillingSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  // БД имеет приоритет над .env; пустая строка удаляет переопределение.
  async value(key: BillingKey): Promise<string | undefined> {
    const stored = await this.prisma.billingSetting.findUnique({ where: { key } });
    if (stored) {
      try {
        return decryptSecret(stored.value);
      } catch {
        return undefined;
      }
    }
    return process.env[key] || undefined;
  }

  async configured(): Promise<Record<BillingKey, boolean>> {
    const result = {} as Record<BillingKey, boolean>;
    for (const key of BILLING_KEYS) {
      result[key] = Boolean(await this.value(key));
    }
    return result;
  }

  async readableValues(): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    for (const key of BILLING_KEYS) {
      if (!NON_SECRET_KEYS.has(key)) continue;
      const value = await this.value(key);
      if (value) result[key] = value;
    }
    return result;
  }

  async set(values: Partial<Record<BillingKey, string>>) {
    for (const [key, value] of Object.entries(values)) {
      if (!BILLING_KEYS.includes(key as BillingKey)) continue;
      if (key === 'ROLLYPAY_BASE_URL' && value && !this.safePublicUrl(value)) {
        throw new BadRequestException('Base URL must be a public https URL');
      }
      if (!value) {
        await this.prisma.billingSetting.deleteMany({ where: { key } });
      } else {
        await this.prisma.billingSetting.upsert({
          where: { key },
          create: { key, value: encryptSecret(value) },
          update: { value: encryptSecret(value) },
        });
      }
    }
    return this.configured();
  }

  // The base URL is called server-side, so reject anything that is not a public
  // https endpoint (no localhost, private ranges or embedded credentials).
  private safePublicUrl(value: string): boolean {
    let url: URL;
    try { url = new URL(value); } catch { return false; }
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return !(/^(localhost|127\.|10\.|192\.168\.|169\.254\.|100\.6[4-9]\.|0\.0\.0\.0|::1|\[::1\]|fc|fd|fe80)/.test(host) || host.endsWith('.local'));
  }
}
