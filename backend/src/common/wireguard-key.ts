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

function decodeKey(value: string): Buffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

/** 32-byte clamped X25519 private key (standard base64, as required by WireGuard). */
export function wgPrivateKey(inboundId: string, userId: string, email?: string): string {
  const seed = createHash('sha256')
    .update(secret())
    .update(Buffer.from(`${inboundId}\0${userId}\0${email || ''}`, 'utf8'))
    .digest();
  return clamp(seed).toString('base64');
}

/** Derive the public key from a WireGuard private key (standard base64). */
export function wgPublicKey(privateKey: string): string {
  const priv = decodeKey(privateKey);
  if (priv.length !== 32) throw new Error('Invalid WireGuard private key');
  const der = Buffer.concat([PKCS8_X25519_PREFIX, clamp(priv)]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(key);
  const raw = pub.export({ format: 'der', type: 'spki' }).subarray(-32);
  return raw.toString('base64');
}

/** Deterministic per-client tunnel address inside 10.7.0.0/16. */
export function wgClientAddress(inboundId: string, userId: string, email?: string): string {
  const digest = createHash('sha256')
    .update(secret())
    .update(Buffer.from(`${inboundId}\0${userId}\0${email || ''}`, 'utf8'))
    .digest();
  const third = digest[0];
  let fourth = digest[1];
  if (third === 0 && fourth <= 2) fourth = 3;
  if (fourth === 0) fourth = 1;
  if (fourth === 255) fourth = 254;
  return `10.7.${third}.${fourth}/32`;
}

/** Both keys at once. */
export function wgKeyPair(inboundId: string, userId: string, email?: string) {
  const privateKey = wgPrivateKey(inboundId, userId, email);
  return { privateKey, publicKey: wgPublicKey(privateKey) };
}

/** Compare two WireGuard keys in constant time. */
export function wgKeyEqual(a: string, b: string): boolean {
  const ba = decodeKey(a);
  const bb = decodeKey(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
