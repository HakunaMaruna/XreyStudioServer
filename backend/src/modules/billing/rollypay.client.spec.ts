// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { createHmac, randomUUID } from 'crypto';
import { RollyPayClient } from './rollypay.client';

const store: Record<string, string> = {};
const settings: any = {
  value: jest.fn(async (key: string) => store[key]),
};

describe('RollyPayClient', () => {
  const secret = 'rsk_test_secret';
  const client = new RollyPayClient(settings);
  const body = Buffer.from(JSON.stringify({ event_type: 'payment.paid', payment_id: 'pay_1' }));

  const sign = (timestamp: string, payload: Buffer) =>
    createHmac('sha256', secret).update(`${timestamp}.`).update(payload).digest('hex');

  beforeEach(() => {
    for (const key of Object.keys(store)) delete store[key];
    store.ROLLYPAY_SIGNING_SECRET = secret;
    jest.clearAllMocks();
  });

  it('accepts a correctly signed, fresh callback', async () => {
    const ts = String(Math.floor(Date.now() / 1000));
    await expect(client.verifyWebhook(body, sign(ts, body), ts)).resolves.toBe(true);
  });

  it('rejects a tampered body', async () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = sign(ts, body);
    const tampered = Buffer.from(body.toString().replace('pay_1', 'pay_2'));
    await expect(client.verifyWebhook(tampered, signature, ts)).resolves.toBe(false);
  });

  it('rejects a stale timestamp', async () => {
    const ts = String(Math.floor(Date.now() / 1000) - 600);
    await expect(client.verifyWebhook(body, sign(ts, body), ts)).resolves.toBe(false);
  });

  it('rejects a missing signature', async () => {
    await expect(client.verifyWebhook(body, undefined, String(Math.floor(Date.now() / 1000)))).resolves.toBe(false);
  });

  it('requires a configured signing secret', async () => {
    delete store.ROLLYPAY_SIGNING_SECRET;
    await expect(client.verifyWebhook(body, 'deadbeef', '1')).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('reports configuration from the settings store', async () => {
    store.ROLLYPAY_API_KEY = 'rpk_live_x';
    await expect(client.isConfigured()).resolves.toBe(true);
    delete store.ROLLYPAY_API_KEY;
    await expect(client.isConfigured()).resolves.toBe(false);
  });

  it('surfaces provider errors from the API', async () => {
    store.ROLLYPAY_API_KEY = 'rpk_live_x';
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: 'amount must be positive' }),
    });
    await expect(client.createPayment({ amount: '0.00', orderId: randomUUID() })).rejects.toBeInstanceOf(BadRequestException);
  });
});
