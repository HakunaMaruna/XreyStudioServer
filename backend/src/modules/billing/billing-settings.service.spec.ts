// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { lookup } from 'dns/promises';
import { BadRequestException } from '@nestjs/common';
import { BillingSettingsService } from './billing-settings.service';

jest.mock('dns/promises', () => ({ lookup: jest.fn() }));

describe('BillingSettingsService base URL validation', () => {
  const prisma: any = {
    billingSetting: {
      findUnique: jest.fn(async () => null),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      upsert: jest.fn(async () => ({})),
    },
  };
  const service = new BillingSettingsService(prisma);
  const lookupMock = lookup as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    prisma.billingSetting.findUnique.mockResolvedValue(null);
  });

  it.each([
    'https://172.17.0.1',
    'https://2130706433',
    'https://0x7f000001',
    'https://[::ffff:127.0.0.1]',
    'https://100.64.0.1',
    'http://api.example.com',
    'https://user:pass@api.example.com',
  ])('rejects the internal or non-https base URL %s', async (value) => {
    await expect(service.set({ ROLLYPAY_BASE_URL: value })).rejects.toThrow(BadRequestException);
    expect(prisma.billingSetting.upsert).not.toHaveBeenCalled();
  });

  it('accepts a public https base URL that resolves to a public address', async () => {
    await expect(service.set({ ROLLYPAY_BASE_URL: 'https://api.example.com/v1' })).resolves.toBeDefined();
    expect(prisma.billingSetting.upsert).toHaveBeenCalled();
  });

  it('rejects a public-looking hostname that resolves to a private address', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
    await expect(service.set({ ROLLYPAY_BASE_URL: 'https://internal.example.com' }))
      .rejects.toThrow(BadRequestException);
    expect(prisma.billingSetting.upsert).not.toHaveBeenCalled();
  });
});
