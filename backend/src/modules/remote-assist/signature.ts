// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** Все поля запроса, участвующие в подписи, в стабильном порядке. */
export type RemoteAssistSignedPayload = {
  requestId: string;
  sessionId: string;
  callbackUrl: string;
  tenantPanelUrl: string;
  scope: { panel: boolean; nodes: boolean; root: boolean };
  note?: string | null;
  requestedBy: { userId: string; email: string; organizationId: string | null };
  expiresAt: string;
  nonce: string;
  timestamp: number;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function remoteAssistSignature(secret: string, payload: RemoteAssistSignedPayload): string {
  return createHmac('sha256', secret)
    .update(canonical(payload))
    .digest('hex');
}

export function verifyRemoteAssistSignature(
  secret: string,
  payload: RemoteAssistSignedPayload,
  signature: string | undefined,
): boolean {
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(remoteAssistSignature(secret, payload), 'hex');
  const actual = Buffer.from(signature, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Хэш токена сессии: в БД never хранится сам токен. */
export function hashRemoteAssistToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateRemoteAssistToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Запрос принимается только в окне ±5 минут, чтобы ограничить replay. */
export const REMOTE_ASSIST_TIMESTAMP_WINDOW_MS = 5 * 60 * 1000;

export function isRemoteAssistTimestampFresh(timestamp: number, now = Date.now()): boolean {
  return Number.isFinite(timestamp) && Math.abs(now - timestamp) <= REMOTE_ASSIST_TIMESTAMP_WINDOW_MS;
}
