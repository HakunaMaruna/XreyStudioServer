// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, Injectable } from '@nestjs/common';
import { lookup } from 'dns/promises';
import { isIP } from 'net';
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
      if (key === 'ROLLYPAY_BASE_URL' && value && !(await this.safePublicUrl(value))) {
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

  // The base URL is called server-side with a global API key, so reject
  // anything that is not a public https endpoint. DNS is resolved here and
  // every returned address must be public; encoded/numeric IP forms are
  // rejected before resolution because they bypass hostname checks.
  private async safePublicUrl(value: string): Promise<boolean> {
    let url: URL;
    try { url = new URL(value); } catch { return false; }
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.local')) return false;
    if (isIP(host)) return false;
    if (/^[0-9xXa-fA-F.]+$/.test(host)) return false;

    let addresses: { address: string }[];
    try {
      addresses = await lookup(host, { all: true });
    } catch {
      return false;
    }
    return addresses.length > 0 && addresses.every((entry) => this.isPublicAddress(entry.address));
  }

  private isPublicAddress(address: string): boolean {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    const ip = mapped ? mapped[1] : address;
    if (ip.includes(':')) {
      const lower = ip.toLowerCase();
      return lower !== '::1' && !/^f[cd]|fe[89ab]/.test(lower);
    }
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    return true;
  }
}
