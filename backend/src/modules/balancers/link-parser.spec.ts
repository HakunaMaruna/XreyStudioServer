// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { parseProxyLinks } from './link-parser';

const b64 = (value: string) => Buffer.from(value).toString('base64url');

describe('balancer link parser', () => {
  it('parses VLESS with REALITY parameters', () => {
    const uuid = '754e5d4f-cc39-46e2-8212-80eea3b7008a';
    const link = `vless://${uuid}@exit.example.com:443?security=reality&sni=example.com&pbk=AbCdEf1234567890AbCdEf1234567890&sid=a1b2&fp=chrome&flow=xtls-rprx-vision#My%20exit`;
    const [member] = parseProxyLinks(link);
    expect(member).toMatchObject({
      name: 'My exit', protocol: 'vless', address: 'exit.example.com', port: 443,
      uuid, security: 'reality', sni: 'example.com', shortId: 'a1b2', flow: 'xtls-rprx-vision',
    });
    expect(member.publicKey).toBe('AbCdEf1234567890AbCdEf1234567890');
  });

  it('parses VMess, Trojan and Shadowsocks links', () => {
    const vmess = {
      v: '2', ps: 'VMess node', add: 'vm.example.com', port: '80',
      id: '0823d217-48d1-475a-9a90-32bd6a9b68fe', tls: 'tls', sni: 'vm.example.com', net: 'ws', path: '/ws',
    };
    const ss = b64('aes-256-gcm:secret-password');
    const links = [
      `vmess://${b64(JSON.stringify(vmess))}`,
      'trojan://topsecret@tr.example.com:443?sni=tr.example.com#Trojan',
      `ss://${ss}@ss.example.com:8388#Shadowsocks`,
    ].join('\n');
    const members = parseProxyLinks(links);
    expect(members).toHaveLength(3);
    expect(members[0]).toMatchObject({ protocol: 'vmess', address: 'vm.example.com', port: 80, security: 'tls', transport: 'ws', path: '/ws' });
    expect(members[1]).toMatchObject({ protocol: 'trojan', password: 'topsecret', port: 443, sni: 'tr.example.com' });
    expect(members[2]).toMatchObject({ protocol: 'shadowsocks', method: 'aes-256-gcm', password: 'secret-password', port: 8388 });
  });

  it('accepts a base64-encoded subscription body', () => {
    const link = `vless://754e5d4f-cc39-46e2-8212-80eea3b7008a@sub.example.com:443#Sub`;
    const encoded = Buffer.from(link).toString('base64');
    expect(parseProxyLinks(encoded)[0]).toMatchObject({ protocol: 'vless', address: 'sub.example.com' });
  });
});
