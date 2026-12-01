// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  timingSafeEqual,
} from 'crypto';

/**
 * Deterministic WireGuard/AmneziaWG key derivation.
 *
 * We derive a client key pair from (inboundId, userId) instead of storing a
 * separate key table. The same pair is always produced for the same user on
 * the same inbound, so the server peer list and the downloadable .conf file
 * stay in sync without any extra state.
 */

const PKCS8_X25519_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

function clamp(bytes: Buffer): Buffer {
  const out = Buffer.from(bytes);
  out[0] &= 248;
  out[31] &= 127;
  out[31] |= 64;
  return out;
}

function secret(): Buffer {
  const raw = process.env.PANEL_MASTER_KEY || process.env.JWT_SECRET || '';
  if (!raw) throw new Error('PANEL_MASTER_KEY or JWT_SECRET is required for WireGuard keys');
  return createHash('sha256').update(raw).digest();
}

function keyBuffer(value: string): Buffer {
  const raw = value.trim().replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = raw + '='.repeat((4 - (raw.length % 4)) % 4);
  const buf = Buffer.from(padded, 'base64');
  if (buf.length !== 32) throw new Error('Invalid WireGuard private key');
  return buf;
}

/** 32-byte clamped X25519 private key (base64). */
export function wgPrivateKey(inboundId: string, userId: string, email?: string): string {
  const seed = createHash('sha256')
    .update(secret())
    .update(Buffer.from(`${inboundId}\0${userId}\0${email || ''}`, 'utf8'))
    .digest();
  return clamp(seed).toString('base64');
}

/** Derive the public key from a base64 private key (base64). Accepts base64url input too. */
export function wgPublicKey(privateKeyBase64: string): string {
  const priv = keyBuffer(privateKeyBase64);
  const der = Buffer.concat([PKCS8_X25519_PREFIX, clamp(priv)]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(key);
  const raw = pub.export({ format: 'der', type: 'spki' }).subarray(-32);
  return raw.toString('base64');
}

/** Both keys at once. */
export function wgKeyPair(inboundId: string, userId: string, email?: string) {
  const privateKey = wgPrivateKey(inboundId, userId, email);
  return { privateKey, publicKey: wgPublicKey(privateKey) };
}

/** Stable per-user AmneziaWG tunnel IPv4 inside 10.7.0.0/24. Server is 10.7.0.1. */
export function wgPeerAddress(userIds: string[], userId: string): string {
  const sorted = [...new Set(userIds)].sort();
  const index = sorted.indexOf(userId);
  if (index < 0) return '10.7.0.2';
  return `10.7.0.${Math.min(index + 2, 254)}`;
}

/** Compare two keys in constant time. Accepts base64 or base64url. */
export function wgKeyEqual(a: string, b: string): boolean {
  try {
    const ba = keyBuffer(a);
    const bb = keyBuffer(b);
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}
