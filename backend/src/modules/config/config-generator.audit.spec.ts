// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ConfigGeneratorService } from './config-generator.service';

describe('ConfigGeneratorService audit/protectEntryIp', () => {
  const basePrisma = (node: any) => ({
    node: { findUnique: jest.fn(async () => node) },
    user: { findMany: jest.fn(async () => []) },
    rule: { findMany: jest.fn(async () => []) },
    routingProfile: { findMany: jest.fn(async () => []) },
    reverseTunnel: { findMany: jest.fn(async () => []) },
    proxyChainHop: { findMany: jest.fn(async () => []) },
    configProfile: { findMany: jest.fn(async () => []) },
  });
  const balancers = { buildForConfig: jest.fn(async () => ({ outbounds: [], balancers: [], rules: [], observerSelectors: [] })) };
  const dnsProfiles = { buildForConfig: jest.fn(async () => ({ servers: [] })) };
  const mk = (node: any) => new ConfigGeneratorService(basePrisma(node) as any, {} as any, { emit: jest.fn() } as any, balancers as any, dnsProfiles as any);

  beforeEach(() => { jest.clearAllMocks(); process.env.XRAY_STATS_ENABLED = 'false'; });
  afterEach(() => { delete process.env.XRAY_STATS_ENABLED; });

  it('uses IPOnDemand domainStrategy and warns on catch-all direct', async () => {
    const service = mk({ id: 'n1', inbounds: [], organizationId: null, protectEntryIp: false, clientIpv6Enabled: true });
    const { config }: any = await service.generateConfig('n1');
    expect(config.routing.domainStrategy).toBe('IPOnDemand');
    const audit = service.auditConfig(config);
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'routing.catchall.direct' })]));
  });

  it('uses blocked catch-all when protectEntryIp is enabled', async () => {
    const service = mk({ id: 'n1', inbounds: [], organizationId: null, protectEntryIp: true, clientIpv6Enabled: true });
    const { config }: any = await service.generateConfig('n1');
    expect(config.routing.rules).toContainEqual({ type: 'field', network: 'tcp,udp', outboundTag: 'blocked' });
    const audit = service.auditConfig(config);
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'routing.catchall.blocked.no_egress', level: 'warn' })]));
    expect(audit.find((w: any) => w.code === 'routing.catchall.direct')).toBeUndefined();
  });

  it('flags direct balancer fallback as critical', () => {
    const service = mk({ id: 'n1', inbounds: [], organizationId: null });
    const audit = service.auditConfig({
      routing: { domainStrategy: 'IPOnDemand', balancers: [{ tag: 'b1', fallbackTag: 'direct' }], rules: [{ type: 'field', network: 'tcp,udp', outboundTag: 'blocked' }] },
      inbounds: [{ sniffing: { enabled: true } }],
      outbounds: [{ tag: 'direct', protocol: 'freedom' }, { tag: 'blocked', protocol: 'blackhole' }],
    });
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'balancer.fallback.direct', level: 'critical' })]));
  });

  it('warns on VLESS+REALITY over raw TCP', () => {
    const service = mk({ id: 'n1', inbounds: [], organizationId: null });
    const audit = service.auditConfig({
      routing: { domainStrategy: 'IPOnDemand', rules: [{ type: 'field', network: 'tcp,udp', outboundTag: 'blocked' }] },
      inbounds: [{ protocol: 'vless', sniffing: { enabled: true }, streamSettings: { security: 'reality', network: 'tcp' } }],
      outbounds: [{ tag: 'direct', protocol: 'freedom' }, { tag: 'blocked', protocol: 'blackhole' }],
    });
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'transport.reality.tcp', level: 'warn' })]));
  });

  it('warns when sniffing is disabled on inbounds', () => {
    const service = mk({ id: 'n1', inbounds: [], organizationId: null });
    const audit = service.auditConfig({
      routing: { domainStrategy: 'IPOnDemand', rules: [{ type: 'field', network: 'tcp,udp', outboundTag: 'blocked' }] },
      inbounds: [{ protocol: 'vless', sniffing: { enabled: false } }, { protocol: 'vmess' }],
      outbounds: [{ tag: 'direct', protocol: 'freedom' }, { tag: 'blocked', protocol: 'blackhole' }],
    });
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'sniffing.disabled', level: 'warn' })]));
  });

  it('warns when entry role node is unprotected', () => {
    const service = mk({ id: 'n1', inbounds: [], organizationId: null });
    const audit = service.auditConfig({
      routing: { domainStrategy: 'IPOnDemand', rules: [{ type: 'field', network: 'tcp,udp', outboundTag: 'direct' }] },
      inbounds: [{ protocol: 'vless', sniffing: { enabled: true } }],
      outbounds: [{ tag: 'direct', protocol: 'freedom' }, { tag: 'blocked', protocol: 'blackhole' }],
    }, { trafficRole: 'entry', protectEntryIp: false });
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'entry.role.unprotected', level: 'warn' })]));
  });

  it('warns when node role is mixed', () => {
    const service = mk({ id: 'n1', inbounds: [], organizationId: null });
    const audit = service.auditConfig({
      routing: { domainStrategy: 'IPOnDemand', rules: [{ type: 'field', network: 'tcp,udp', outboundTag: 'blocked' }] },
      inbounds: [{ protocol: 'vless', sniffing: { enabled: true } }],
      outbounds: [{ tag: 'direct', protocol: 'freedom' }, { tag: 'blocked', protocol: 'blackhole' }],
    }, { trafficRole: 'mixed' });
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'node.role.mixed', level: 'warn' })]));
  });
});
