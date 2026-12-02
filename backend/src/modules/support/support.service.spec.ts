// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ForbiddenException } from '@nestjs/common';
import { SupportService } from './support.service';

const master = { userId: 'u-master', email: 'master@xss', role: 'ADMIN', organizationId: null } as any;
const tenant = { userId: 'u-tenant', email: 'tenant@org', role: 'ADMIN', organizationId: 'org-1' } as any;

describe('SupportService', () => {
  let prisma: any;
  let audit: any;
  let notifications: any;

  beforeEach(() => {
    prisma = {
      supportTicket: {
        count: jest.fn(async () => 0),
        create: jest.fn(async ({ data }: any) => ({ id: 't1', ...data, createdAt: new Date(), updatedAt: new Date() })),
        findMany: jest.fn(async () => []),
        findFirst: jest.fn(async () => ({ id: 't1', organizationId: 'org-1', status: 'OPEN', subject: 'Subj', createdByEmail: 'tenant@org', unreadForMaster: true, unreadForTenant: false })),
        update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
      },
      supportMessage: {
        create: jest.fn(async ({ data }: any) => ({ id: 'm1', ...data, createdAt: new Date() })),
        findMany: jest.fn(async () => []),
      },
      supportAgentGrant: {
        findMany: jest.fn(async () => []),
        create: jest.fn(async ({ data }: any) => ({ id: 'g1', ...data, createdAt: new Date() })),
        findFirst: jest.fn(async () => ({ id: 'g1', ticketId: 't1', name: 'Agent', revokedAt: null })),
        update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
      },
      user: { findUnique: jest.fn(async () => null) },
    };
    audit = { log: jest.fn(async () => undefined) };
    notifications = { sendTelegram: jest.fn(async () => ({ ok: true })) };
  });

  const service = () => new SupportService(prisma, audit, notifications);

  it('creates ticket, first message, audit and telegram notify', async () => {
    const ticket = await service().create(tenant, { subject: 'Help', message: 'Broken', priority: 'high' } as any);
    expect(ticket.id).toBe('t1');
    expect(prisma.supportTicket.create).toHaveBeenCalled();
    expect(prisma.supportMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ticketId: 't1', authorType: 'tenant', body: 'Broken' }),
    }));
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'CREATE', entity: 'SupportTicket' }));
    expect(notifications.sendTelegram).toHaveBeenCalled();
  });

  it('rate limits ticket creation', async () => {
    prisma.supportTicket.count.mockResolvedValueOnce(10);
    await expect(service().create(tenant, { subject: 'Help', message: 'Broken' } as any)).rejects.toThrow(ForbiddenException);
  });

  it('rejects internal notes from tenant', async () => {
    await expect(service().postMessage(tenant, 't1', { text: 'secret', internal: true } as any)).rejects.toThrow(ForbiddenException);
  });

  it('allows master to post internal note', async () => {
    prisma.supportTicket.findFirst.mockResolvedValueOnce({ id: 't1', organizationId: 'org-1', status: 'OPEN', subject: 'Subj', createdByEmail: 'tenant@org', unreadForMaster: false, unreadForTenant: false });
    const msg = await service().postMessage(master, 't1', { text: 'internal', internal: true } as any);
    expect(msg.internal).toBe(true);
    expect(prisma.supportMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ authorType: 'master', internal: true }),
    }));
  });

  it('creates and revokes MCP grant with audit', async () => {
    const created = await service().createGrant(master, 't1', { name: 'Agent', ttlHours: 24 } as any);
    expect(created.token).toMatch(/^xssg_/);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'CREATE', entity: 'SupportAgentGrant' }));

    audit.log.mockClear();
    const revoked = await service().revokeGrant(master, 't1', 'g1');
    expect(revoked).toEqual({ ok: true });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'REVOKE', entity: 'SupportAgentGrant' }));
  });
});
