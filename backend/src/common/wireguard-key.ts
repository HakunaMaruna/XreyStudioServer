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

/** 32-byte clamped X25519 private key (base64url). */
export function wgPrivateKey(inboundId: string, userId: string, email?: string): string {
  const seed = createHash('sha256')
    .update(secret())
    .update(Buffer.from(`${inboundId}\0${userId}\0${email || ''}`, 'utf8'))
    .digest();
  return clamp(seed).toString('base64url');
}

/** Derive the public key from a base64url private key (base64url). */
export function wgPublicKey(privateKeyBase64url: string): string {
  const priv = Buffer.from(privateKeyBase64url, 'base64url');
  if (priv.length !== 32) throw new Error('Invalid WireGuard private key');
  const der = Buffer.concat([PKCS8_X25519_PREFIX, clamp(priv)]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(key);
  const raw = pub.export({ format: 'der', type: 'spki' }).subarray(-32);
  return raw.toString('base64url');
}

/** Both keys at once. */
export function wgKeyPair(inboundId: string, userId: string, email?: string) {
  const privateKey = wgPrivateKey(inboundId, userId, email);
  return { privateKey, publicKey: wgPublicKey(privateKey) };
}

/** Compare two base64url keys in constant time. */
export function wgKeyEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'base64url');
  const bb = Buffer.from(b, 'base64url');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
