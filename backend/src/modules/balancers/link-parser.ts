// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException } from '@nestjs/common';

export type ParsedMember = {
  name: string;
  protocol: string;
  address: string;
  port: number;
  uuid?: string;
  password?: string;
  method?: string;
  security?: string;
  sni?: string;
  publicKey?: string;
  shortId?: string;
  flow?: string;
  transport?: string;
  path?: string;
};

function decodeBase64(value: string): string {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function decodeMaybeBase64(value: string): string {
  const trimmed = value.trim();
  if (/^[A-Za-z0-9+/=_-]{16,}$/.test(trimmed) && !trimmed.includes('://')) {
    try {
      const decoded = decodeBase64(trimmed);
      if (/:\/\//.test(decoded)) return decoded;
    } catch { /* not base64 */ }
  }
  return trimmed;
}

function parseVmess(decoded: string, raw: string): ParsedMember[] {
  const parsed = JSON.parse(decoded);
  const port = Number(parsed.port || 443);
  if (!parsed.add || !port) return [];
  return [{
    name: String(parsed.ps || raw.split('#')[1] || `${parsed.add}:${port}`),
    protocol: 'vmess',
    address: String(parsed.add),
    port,
    uuid: String(parsed.id || ''),
    security: parsed.tls === 'tls' ? 'tls' : 'none',
    ...(parsed.sni ? { sni: String(parsed.sni) } : {}),
    ...(parsed.net && !['tcp', 'raw'].includes(parsed.net) ? { transport: String(parsed.net) } : {}),
    ...(parsed.path ? { path: String(parsed.path) } : {}),
  }];
}

function parseSsWhole(decoded: string, raw: string): ParsedMember[] {
  const at = decoded.lastIndexOf('@');
  const credentials = at >= 0 ? decoded.slice(0, at) : decoded;
  const hostPart = at >= 0 ? decoded.slice(at + 1) : '';
  const [host, portRaw] = hostPart.split(':');
  const port = Number(portRaw || 443);
  if (!host || !port) return [];
  const [method, password] = credentials.split(':');
  return [{
    name: decodeURIComponent(raw.split('#')[1] || '') || `${host}:${port}`,
    protocol: 'shadowsocks',
    address: host,
    port,
    method: method || 'aes-256-gcm',
    password: password || '',
  }];
}

/** Parse vless://, vmess://, trojan:// and ss:// links into balancer member drafts. */
export function parseProxyLinks(text: string): ParsedMember[] {
  const source = decodeMaybeBase64(text);
  const links = source.split(/[\s\n\r]+/).filter((item) => item.includes('://'));
  const members: ParsedMember[] = [];

  for (const raw of links) {
    let url: URL;
    try {
      // URL lowercases hostname, which corrupts base64-only vmess/ss payloads.
      if (raw.startsWith('vmess://') || (raw.startsWith('ss://') && !raw.slice(6).includes('@'))) {
        const decoded = decodeBase64(raw.slice(raw.indexOf('://') + 3).split('#')[0]);
        members.push(...(raw.startsWith('vmess://')
          ? parseVmess(decoded, raw)
          : parseSsWhole(decoded, raw)));
        continue;
      }
      url = new URL(raw);
    } catch { continue; }
    let name: string;
    try {
      name = decodeURIComponent(url.hash?.slice(1) || '') || `${url.hostname}:${url.port || 443}`;
    } catch {
      name = `${url.hostname}:${url.port || 443}`;
    }
    const q = url.searchParams;

    try {
      if (url.protocol === 'ss:') {
        const credentials = decodeBase64(decodeURIComponent(url.username));
        const [method, password] = credentials.split(':');
        const port = Number(url.port || 443);
        if (!url.hostname || !port) continue;
        members.push({
          name, protocol: 'shadowsocks', address: url.hostname, port,
          method: method || 'aes-256-gcm', password: password || '',
        });
        continue;
      }

      if (url.protocol === 'vless:' || url.protocol === 'trojan:') {
        const isVless = url.protocol === 'vless:';
        const credential = decodeURIComponent(url.username);
        const port = Number(url.port || 443);
        if (!url.hostname || !port || port < 1 || port > 65535) continue;
        const security = ['tls', 'reality'].includes(q.get('security') || '') ? q.get('security')! : 'none';
        members.push({
          name,
          protocol: isVless ? 'vless' : 'trojan',
          address: url.hostname,
          port,
          ...(isVless ? { uuid: credential } : { password: credential }),
          security,
          ...(q.get('sni') ? { sni: q.get('sni')! } : {}),
          ...(q.get('pbk') ? { publicKey: q.get('pbk')! } : {}),
          ...(q.get('sid') ? { shortId: q.get('sid')! } : {}),
          ...(q.get('flow') ? { flow: q.get('flow')! } : {}),
          ...(q.get('type') && !['tcp', 'raw'].includes(q.get('type')!) ? { transport: q.get('type')! } : {}),
          ...(q.get('path') ? { path: q.get('path')! } : {}),
        });
        continue;
      }

    } catch {
      // A malformed link is skipped instead of breaking the whole import.
    }
  }

  if (!members.length) throw new BadRequestException('No supported proxy links found (vless, vmess, trojan, ss)');
  return members;
}
