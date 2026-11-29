// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { createHmac, randomUUID } from 'crypto';
import { RollyPayClient } from './rollypay.client';

describe('RollyPayClient', () => {
  const secret = 'rsk_test_secret';
  const client = new RollyPayClient();
  const body = Buffer.from(JSON.stringify({ event_type: 'payment.paid', payment_id: 'pay_1' }));

  const sign = (timestamp: string, payload: Buffer) =>
    createHmac('sha256', secret).update(`${timestamp}.`).update(payload).digest('hex');

  beforeEach(() => {
    process.env.ROLLYPAY_SIGNING_SECRET = secret;
  });

  it('accepts a correctly signed, fresh callback', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    expect(client.verifyWebhook(body, sign(ts, body), ts)).toBe(true);
  });

  it('rejects a tampered body', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = sign(ts, body);
    const tampered = Buffer.from(body.toString().replace('pay_1', 'pay_2'));
    expect(client.verifyWebhook(tampered, signature, ts)).toBe(false);
  });

  it('rejects a stale timestamp', () => {
    const ts = String(Math.floor(Date.now() / 1000) - 600);
    expect(client.verifyWebhook(body, sign(ts, body), ts)).toBe(false);
  });

  it('rejects a missing signature', () => {
    expect(client.verifyWebhook(body, undefined, String(Math.floor(Date.now() / 1000)))).toBe(false);
  });

  it('requires a configured signing secret', () => {
    delete process.env.ROLLYPAY_SIGNING_SECRET;
    expect(() => client.verifyWebhook(body, 'deadbeef', '1')).toThrow(InternalServerErrorException);
  });

  it('reports configuration from env', () => {
    process.env.ROLLYPAY_API_KEY = 'rpk_live_x';
    expect(client.isConfigured()).toBe(true);
    delete process.env.ROLLYPAY_API_KEY;
    expect(client.isConfigured()).toBe(false);
  });

  it('surfaces provider errors from the API', async () => {
    process.env.ROLLYPAY_API_KEY = 'rpk_live_x';
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: 'amount must be positive' }),
    });
    await expect(client.createPayment({ amount: '0.00', orderId: randomUUID() })).rejects.toBeInstanceOf(BadRequestException);
    delete process.env.ROLLYPAY_API_KEY;
  });
});
