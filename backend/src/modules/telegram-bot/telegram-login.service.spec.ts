// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { TelegramLoginService } from './telegram-login.service';

// Ephemeral fixtures: never reuse real credentials in tests.
const SECRET = randomBytes(32).toString('hex');
const TELEGRAM_ID = 123456789;

describe('TelegramLoginService', () => {
  const originalSecret = process.env.JWT_SECRET;
  let service: TelegramLoginService;

  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
    // No Redis in unit tests: exercises the in-memory fallback.
    service = new TelegramLoginService();
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });

  it('issues an HMAC-SHA256 token bound to the telegram id', async () => {
    const token = service.createLoginToken(TELEGRAM_ID);
    const { validateLoginToken } = new TelegramLoginService();
    await expect(validateLoginToken.call(service, token)).resolves.toEqual({ telegramId: TELEGRAM_ID });
  });

  it('rejects a token with a forged signature', async () => {
    const token = service.createLoginToken(TELEGRAM_ID);
    const [payload, signature] = token.split('.');
    const forged = signature[0] === 'A' ? `B${signature.slice(1)}` : `A${signature.slice(1)}`;
    await expect(service.validateLoginToken(`${payload}.${forged}`)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token signed with another secret', async () => {
    const token = service.createLoginToken(TELEGRAM_ID);
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    await expect(service.validateLoginToken(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a tampered payload', async () => {
    const token = service.createLoginToken(TELEGRAM_ID);
    const [payload, signature] = token.split('.');
    const changed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    changed.tg = TELEGRAM_ID + 1;
    const changedPart = Buffer.from(JSON.stringify(changed)).toString('base64url');
    await expect(service.validateLoginToken(`${changedPart}.${signature}`)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('allows a token to be redeemed only once', async () => {
    const token = service.createLoginToken(TELEGRAM_ID);
    await expect(service.validateLoginToken(token)).resolves.toEqual({ telegramId: TELEGRAM_ID });
    await expect(service.validateLoginToken(token)).rejects.toThrow(/already used/);
  });

  it('rejects an expired token', async () => {
    const now = 1_700_000_000_000;
    const token = service.createLoginToken(TELEGRAM_ID, now);
    await expect(service.validateLoginToken(token)).rejects.toThrow(/expired/);
  });

  it('rejects a token from the future', async () => {
    const token = service.createLoginToken(TELEGRAM_ID, Date.now() + 60 * 60 * 1000);
    await expect(service.validateLoginToken(token)).rejects.toThrow(/expired/);
  });

  it('binds only a freshly validated telegram id to the session user', async () => {
    const token = service.createLoginToken(TELEGRAM_ID);
    await expect(service.bindTelegram(TELEGRAM_ID, 'user-1')).rejects.toThrow(/not validated/);
    await service.validateLoginToken(token);
    await expect(service.bindTelegram(TELEGRAM_ID, 'user-1')).resolves.toEqual({ linked: true, telegramId: TELEGRAM_ID });
    await expect(service.isLinked(TELEGRAM_ID)).resolves.toBe(true);
    await expect(service.bindTelegram(TELEGRAM_ID, 'user-2')).rejects.toThrow(/another account/);
  });

  it('rejects malformed input', async () => {
    expect(() => service.createLoginToken(-1)).toThrow();
    await expect(service.validateLoginToken(123)).rejects.toThrow();
    await expect(service.validateLoginToken('')).rejects.toThrow();
    await expect(service.validateLoginToken('x'.repeat(2000))).rejects.toThrow();
    await expect(service.bindTelegram('123', 'user-1')).rejects.toThrow();
    await expect(service.bindTelegram(TELEGRAM_ID, '')).rejects.toThrow();
    await expect(service.isLinked(0)).resolves.toBe(false);
  });
});
