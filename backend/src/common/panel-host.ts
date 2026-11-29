// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException } from '@nestjs/common';
import { lookup } from 'dns/promises';
import { networkInterfaces } from 'os';


function unwrapMapped(host: string): string {
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (!mapped) return host;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function hostnameOf(value: string): string {
  const raw = String(value || '').trim();
  if (/^\[[0-9a-fA-F:]+\](:\d+)?$/.test(raw)) {
    try { return unwrapMapped(new URL(`http://${raw}`).hostname.toLowerCase()); } catch { /* fall through */ }
  }
  if (/^[0-9a-fA-F:]+$/.test(raw) && raw.includes(':')) return unwrapMapped(raw.toLowerCase());
  if (raw.includes('://')) {
    try { return new URL(raw).hostname.replace(/^\[|\]$/g, ''); } catch { /* fall through */ }
  }
  return unwrapMapped(raw.replace(/^\[|\]$/g, '').split(':')[0].toLowerCase());
}

async function addressesOf(host: string): Promise<string[]> {
  const result = new Set<string>([host.toLowerCase()]);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return [...result];
  try {
    for (const entry of await lookup(host, { all: true })) result.add(entry.address.toLowerCase());
  } catch { /* unresolved names are handled by the caller */ }
  return [...result];
}

function localAddresses(): string[] {
  const result = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list || []) result.add(item.address.toLowerCase());
  }
  return [...result];
}

/**
 * Refuse to install/run a node agent on the panel host itself.
 * Set ALLOW_PANEL_SELF_AGENT=true only for local development/tests.
 */
export async function isPanelHost(value: string): Promise<boolean> {
  if (process.env.ALLOW_PANEL_SELF_AGENT === 'true') return false;
  const target = hostnameOf(value);
  if (!target) return false;
  const panelHost = hostnameOf(process.env.PANEL_URL || '');
  const panelAddresses = new Set([...localAddresses(), ...(panelHost ? await addressesOf(panelHost) : [])]);
  const targetAddresses = await addressesOf(target);
  return targetAddresses.some((address) => panelAddresses.has(address));
}

export async function assertNotPanelHost(value: string, field = 'host'): Promise<void> {
  if (await isPanelHost(value)) {
    throw new BadRequestException(
      `A node agent cannot be installed on the panel server itself (${field}: ${value}). Use a separate node.`,
    );
  }
}
