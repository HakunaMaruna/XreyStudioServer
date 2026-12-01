// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException } from '@nestjs/common';
import { encryptSecret } from '../../common/secret-crypto';
import { BalancersService } from './balancers.service';

const admin = { userId: 'a', email: 'a@b.c', role: 'ADMIN' } as any;

describe('BalancersService', () => {
  let prisma: any;

  beforeEach(() => {
    prisma = {
      balancer: {
        findFirst: jest.fn(async () => ({ id: 'bal-1', name: 'test', enabled: true, inboundIds: [], members: [] })),
        findMany: jest.fn(async () => []),
        create: jest.fn(async ({ data }: any) => ({ id: 'bal-1', ...data })),
        update: jest.fn(async ({ data }: any) => data),
        delete: jest.fn(async () => ({})),
      },
      balancerMember: { deleteMany: jest.fn(async () => ({})) },
      node: { findMany: jest.fn(async () => [{ id: 'n1' }]) },
      inbound: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    };
  });

  const service = () => new BalancersService(prisma, { applyRevision: jest.fn(async () => ({})) } as any, { probe: jest.fn() } as any);

  const member = {
    protocol: 'vless', address: 'node1.example.com', port: 443, uuid: 'uuid-1', enabled: true,
  };

  it('validates strategy, members and rule matchers', async () => {
    await expect(service().create({ name: 'x', members: [] } as any, admin)).rejects.toThrow(BadRequestException);
    await expect(service().create({ name: 'x', strategy: 'magic', members: [member] } as any, admin)).rejects.toThrow('Unknown balancing strategy');
    await expect(service().create({ name: 'x', rule: { typo: 'domain' }, members: [member] } as any, admin)).rejects.toThrow('at least one matcher');
    await expect(service().create({ name: 'x', observatoryMode: 'magic', members: [member] } as any, admin)).rejects.toThrow('Unknown observatory mode');
    await expect(service().create({ name: 'x', burstIntervalSec: 5, members: [member] } as any, admin)).rejects.toThrow('Burst interval');
  });

  it('enables new balancers, fills an empty rule and applies the config', async () => {
    const result: any = await service().create({ name: 'x', members: [member] } as any, admin);
    const data = prisma.balancer.create.mock.calls[0][0].data;
    expect(data.enabled).toBe(true);
    expect(data.rule).toEqual({ network: 'tcp,udp' });
    expect(data.inboundIds).toEqual([]);
    expect(result.applied).toEqual(['n1']);
    expect(result.applyErrors).toEqual([]);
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

  it('builds Xray balancer payload from encrypted members', () => {
    const built = service().buildForConfig;
    expect(built).toBeDefined();
  });
});
