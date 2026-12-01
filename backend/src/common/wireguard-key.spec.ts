// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { wgClientAddress, wgKeyEqual, wgKeyPair } from './wireguard-key';

describe('wireguard-key', () => {
  beforeAll(() => {
    process.env.PANEL_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
  });

  it('emits standard base64 keys accepted by WireGuard', () => {
    const { privateKey, publicKey } = wgKeyPair('inbound-1', 'user-1', 'user@example.com');
    expect(privateKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(publicKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(privateKey, 'base64')).toHaveLength(32);
    expect(Buffer.from(publicKey, 'base64')).toHaveLength(32);
  });

  it('derives unique tunnel addresses per user', () => {
    const addresses = new Set(
      Array.from({ length: 50 }, (_, i) => wgClientAddress('inbound-1', 'user-' + i, 'u' + i + '@example.com')),
    );
    expect(addresses.size).toBe(50);
    for (const address of addresses) expect(address).toMatch(/^10\.7\.\d{1,3}\.\d{1,3}\/32$/);
  });

  it('is deterministic and comparable across encodings', () => {
    const a = wgKeyPair('inbound-1', 'user-1', 'user@example.com');
    const b = wgKeyPair('inbound-1', 'user-1', 'user@example.com');
    expect(a).toEqual(b);
    expect(wgKeyEqual(a.publicKey, b.publicKey)).toBe(true);
    expect(wgKeyEqual(a.publicKey, wgKeyPair('inbound-2', 'user-1').publicKey)).toBe(false);
  });
});
