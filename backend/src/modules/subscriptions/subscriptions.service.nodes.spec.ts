// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { SubscriptionsService } from './subscriptions.service';

describe('SubscriptionsService nodes list', () => {
  const node = { id: 'n1', name: 'Амстердам', address: '2.27.75.218' };

  const makeUser = (inboundClients: any[]) => ({
    id: 'u1',
    email: 'u@example.com',
    status: 'ACTIVE',
    expiresAt: null,
    trafficLimit: 0n,
    trafficUsed: 0n,
    organizationId: null,
    subscriptionToken: 'token',
    organization: null,
    subscriptionTemplate: null,
    squad: null,
    inbounds: [],
    inboundClients,
    devices: [],
  });

  const service = (user: any) => {
    const prisma: any = {
      user: { findUnique: jest.fn(async () => user) },
      subscriptionTemplate: { findFirst: jest.fn(async () => null) },
    };
    const chains: any = { subscriptionServers: jest.fn(async () => []) };
    return new SubscriptionsService(prisma, {} as any, chains, {} as any);
  };

  it('lists nodes from inbound bindings, not only legacy personal inbounds', async () => {
    const status = await service(makeUser([
      { inbound: { id: 'i1', tag: 'wizard', enabled: true, node, settings: {} } },
    ])).getStatus('token');
    expect(status.nodes).toEqual([{ id: 'n1', name: 'Амстердам', address: '2.27.75.218' }]);
  });

  it('deduplicates nodes bound through several inbounds and skips chain exits', async () => {
    const status = await service(makeUser([
      { inbound: { id: 'i1', enabled: true, node, settings: {} } },
      { inbound: { id: 'i2', enabled: true, node, settings: { chainId: 'chain' } } },
    ])).getStatus('token');
    expect(status.nodes).toHaveLength(1);
  });
});
