// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  generateRemoteAssistToken, hashRemoteAssistToken, isRemoteAssistTimestampFresh,
  remoteAssistSignature, verifyRemoteAssistSignature,
} from './signature';

const payload = {
  requestId: 'req-1',
  sessionId: 'sess-1',
  callbackUrl: 'https://panel.example/api/mcp',
  tenantPanelUrl: 'https://panel.example',
  scope: { panel: true, nodes: false, root: false },
  note: 'hi',
  requestedBy: { userId: 'u-1', email: 'admin@example.com', organizationId: null },
  expiresAt: '2030-01-01T00:00:00.000Z',
  nonce: 'nonce-1',
  timestamp: 1730000000,
};

describe('remote-assist signature', () => {
  it('is stable regardless of key order and verifies with the same secret', () => {
    const signature = remoteAssistSignature('secret', payload);
    const reordered = { ...payload, requestedBy: { organizationId: null, email: payload.requestedBy.email, userId: payload.requestedBy.userId } };
    expect(remoteAssistSignature('secret', reordered as typeof payload)).toBe(signature);
    expect(verifyRemoteAssistSignature('secret', payload, signature)).toBe(true);
  });

  it('rejects a wrong secret, a tampered payload and malformed signatures', () => {
    const signature = remoteAssistSignature('secret', payload);
    expect(verifyRemoteAssistSignature('other', payload, signature)).toBe(false);
    expect(verifyRemoteAssistSignature('secret', { ...payload, note: 'tampered' }, signature)).toBe(false);
    expect(verifyRemoteAssistSignature('secret', payload, 'not-hex')).toBe(false);
    expect(verifyRemoteAssistSignature('', payload, signature)).toBe(false);
  });

  it('hashes tokens and keeps them out of the hash', () => {
    const token = generateRemoteAssistToken();
    expect(token).toHaveLength(43);
    expect(hashRemoteAssistToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRemoteAssistToken(token)).not.toContain(token);
  });

  it('accepts fresh timestamps only', () => {
    const now = 1_795_889_000_000;
    expect(isRemoteAssistTimestampFresh(now, now)).toBe(true);
    expect(isRemoteAssistTimestampFresh(now - (5 * 60 * 1000 + 1), now)).toBe(false);
    expect(isRemoteAssistTimestampFresh(Number.NaN, now)).toBe(false);
  });
});
