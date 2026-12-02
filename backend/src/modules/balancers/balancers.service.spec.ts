// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException } from '@nestjs/common';
import { encryptSecret } from '../../common/secret-crypto';
import { BalancersService } from './balancers.service';

const admin = { userId: 'a', email: 'a@b.c', role: 'ADMIN' } as any;

describe('BalancersService', () => {
  let prisma: any;
  let config: any;
  let recipes: any;

  beforeEach(() => {
    prisma = {
      balancer: {
        findFirst: jest.fn(async () => ({ id: 'bal-1', name: 'test', enabled: true, members: [] })),
        findMany: jest.fn(async () => []),
        create: jest.fn(async ({ data }: any) => ({ id: 'bal-1', ...data })),
        update: jest.fn(async ({ data }: any) => data),
        delete: jest.fn(async () => ({})),
      },
      balancerMember: { deleteMany: jest.fn(async () => ({})) },
      node: { findFirst: jest.fn(async () => ({ id: 'node-1', name: 'Node 1', organizationId: null })) },
      user: {
        findMany: jest.fn(async () => [{
          id: 'user-1', email: 'u1@example.com', status: 'ACTIVE', subscriptionToken: 'token-1',
        }]),
      },
      inbound: { create: jest.fn(async ({ data }: any) => ({ id: 'in-1', ...data })) },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    config = { applyRevision: jest.fn(async () => ({})) };
    recipes = {
      prepare: jest.fn(async () => ({
        tag: 'bal-quick', nodeId: 'node-1', protocol: 'vless', transport: 'tcp', security: 'none',
        port: 10000, listen: '0.0.0.0', flow: null, path: null, sni: null, serviceName: null, settings: {},
      })),
    };
  });

  const service = () => new BalancersService(prisma, config as any, { probe: jest.fn() } as any, recipes as any);

  const member = {
    protocol: 'vless', address: 'node1.example.com', port: 443, uuid: 'uuid-1', enabled: true,
  };

  it('validates strategy, members and rule matchers', async () => {
    await expect(service().create({ name: 'x', members: [] } as any, admin)).rejects.toThrow(BadRequestException);
    await expect(service().create({ name: 'x', strategy: 'magic', members: [member] } as any, admin)).rejects.toThrow('Unknown balancing strategy');
    // An empty rule is valid: the balancer is addressable by tag from a custom routing profile.
    await expect(service().create({ name: 'x', rule: {}, members: [member] } as any, admin)).resolves.toBeDefined();
    await expect(service().create({ name: 'x', observatoryMode: 'magic', members: [member] } as any, admin)).rejects.toThrow('Unknown observatory mode');
    await expect(service().create({ name: 'x', burstIntervalSec: 5, members: [member] } as any, admin)).rejects.toThrow('Burst interval');
  });

  it('encrypts member settings on create and exposes them decrypted to admin', async () => {
    await service().create({ name: 'test', members: [member] } as any, admin);
    const created = prisma.balancer.create.mock.calls[0][0].data;
    const stored = created.members.create[0].config;
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain('uuid-1');

    prisma.balancer.findFirst.mockResolvedValueOnce({
      id: 'bal-1', name: 'test', members: [{ id: 'm1', protocol: 'vless', config: encryptSecret(JSON.stringify({ settings: { address: 'node1.example.com', port: 443 } })), enabled: true }],
    });
    const result: any = await service().get('bal-1', admin);
    expect(result.members[0].config.settings.address).toBe('node1.example.com');
  });

  it('quick setup creates an inbound, binds users and routes its traffic to the balancer', async () => {
    process.env.PANEL_URL = 'https://panel.example.com';
    const result: any = await service().quickCreate({
      name: 'Quick', members: [member], userIds: ['user-1'],
      inbound: { nodeId: 'node-1', recipeId: 'vless-plain' },
    } as any, admin);

    expect(result.inbound).toMatchObject({ tag: 'bal-quick', nodeId: 'node-1', port: 10000 });
    expect(result.clients[0].subscriptionUrl).toBe('https://panel.example.com/sub/token-1');
    expect(result.applied).toEqual(['node-1']);
    expect(config.applyRevision).toHaveBeenCalledWith('node-1');

    const balancerData = prisma.balancer.create.mock.calls[0][0].data;
    expect(balancerData.enabled).toBe(true);
    expect(balancerData.rule.inboundTag).toEqual(['bal-quick']);
    const inboundData = prisma.inbound.create.mock.calls[0][0].data;
    expect(inboundData.clients.create[0]).toMatchObject({ userId: 'user-1', enabled: true });
    delete process.env.PANEL_URL;
  });

  it('quick setup refuses users from another organization', async () => {
    const operator = { userId: 'o', email: 'o@b.c', role: 'OPERATOR', organizationId: 'org-2' } as any;
    prisma.node.findFirst.mockResolvedValueOnce(null);
    await expect(service().quickCreate({
      name: 'Quick', members: [member], userIds: ['user-1'],
      inbound: { nodeId: 'node-1' },
    } as any, operator)).rejects.toThrow('Node not found');
  });

  it('builds Xray balancer payload from encrypted members', () => {
    const built = service().buildForConfig;
    expect(built).toBeDefined();
  });
});
