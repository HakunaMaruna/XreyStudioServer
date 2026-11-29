// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException } from '@nestjs/common';
import { lookup } from 'dns/promises';


function unwrapMapped(host: string): string {
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (!mapped) return host;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function isPrivateAddress(address: string): boolean {
  const host = unwrapMapped(address.toLowerCase().replace(/^\[|\]$/g, ''));
  if (/^(localhost|0\.0\.0\.0|::|::1|metadata\.google\.internal)$/.test(host)) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  const second = Number(host.split('.')[1]);
  if (/^172\./.test(host) && second >= 16 && second <= 31) return true;
  if (/^(fe80|fc|fd)/.test(host)) return true;
  return false;
}

/** Только публичный HTTPS без userinfo — и по имени, и по адресам из DNS. */
export async function assertPublicHttpsUrl(raw: string, label: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(String(raw || ''));
  } catch {
    throw new BadRequestException(`${label} must be a valid URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new BadRequestException(`${label} must be a plain https URL`);
  }
  if (isPrivateAddress(url.hostname)) {
    throw new BadRequestException(`${label} must not point to a private address`);
  }
  try {
    const addresses = await lookup(url.hostname, { all: true });
    if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
      throw new BadRequestException(`${label} must resolve to a public address`);
    }
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException(`${label} could not be resolved`);
  }
  return url;
}
