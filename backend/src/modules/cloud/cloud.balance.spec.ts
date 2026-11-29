// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CloudService } from './cloud.service';

describe('CloudService ledger balance', () => {
  let service: CloudService;
  let state: { balance: Prisma.Decimal };
  let entries: any[];
  let tx: any;

  const prisma: any = {
    $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => fn(tx)),
  };

  beforeEach(() => {
    state = { balance: new Prisma.Decimal(100) };
    entries = [];
    tx = {
      cloudAccount: {
        findUnique: jest.fn(async () => ({ id: 'a1', balance: state.balance })),
        // Simulates the old read-compute-write: an unconditional set.
        update: jest.fn(async ({ data }: any) => {
          if (data.balance !== undefined) state.balance = new Prisma.Decimal(data.balance);
          return { id: 'a1', ...data };
        }),
        // Simulates a guarded, atomic SQL UPDATE ... WHERE balance >= amount.
        updateMany: jest.fn(async ({ where, data }: any) => {
          const min = where.balance?.gte;
          if (min !== undefined && state.balance.lt(new Prisma.Decimal(min))) return { count: 0 };
          let delta = new Prisma.Decimal(0);
          if (data.balance?.increment !== undefined) delta = delta.add(new Prisma.Decimal(data.balance.increment));
          if (data.balance?.decrement !== undefined) delta = delta.sub(new Prisma.Decimal(data.balance.decrement));
          state.balance = state.balance.add(delta);
          return { count: 1 };
        }),
      },
      cloudLedger: {
        create: jest.fn(async ({ data }: any) => {
          const entry = { id: `l${entries.length + 1}`, ...data };
          entries.push(entry);
          return entry;
        }),
        findFirst: jest.fn(async ({ where }: any) =>
          entries.find((entry) => entry.refId && entry.refId === where.refId) || null),
      },
    };
    service = new CloudService(prisma, {} as any, {} as any, {} as any, {} as any);
  });

  it('does not let two concurrent debits overspend the same balance', async () => {
    const results = await Promise.allSettled([
      (service as any).debit('a1', 100, 'first'),
      (service as any).debit('a1', 100, 'second'),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(state.balance.toString()).toBe('0');
    expect(tx.cloudLedger.create).toHaveBeenCalledTimes(1);
  });

  it('rejects a debit larger than the balance without changing it', async () => {
    await expect((service as any).debit('a1', 101, 'too-much')).rejects.toThrow(BadRequestException);
    expect(state.balance.toString()).toBe('100');
    expect(tx.cloudLedger.create).not.toHaveBeenCalled();
  });

  it('does not credit a refId twice', async () => {
    await (service as any).credit('a1', 50, 'top-up', 'payment-1');
    await (service as any).credit('a1', 50, 'top-up', 'payment-1');

    expect(tx.cloudLedger.create).toHaveBeenCalledTimes(1);
    expect(state.balance.toString()).toBe('150');
  });

  it('credits a top-up only once when the provider sends the webhook twice', async () => {
    let claimed = false;
    prisma.cloudPayment = {
      findFirst: jest.fn(async () => ({ id: 'cp1', accountId: 'a1', amount: 50, status: 'pending' })),
      updateMany: jest.fn(async () => {
        if (claimed) return { count: 0 };
        claimed = true;
        return { count: 1 };
      }),
    };
    const rollypay: any = { verifyWebhook: jest.fn(async () => true) };
    const webhookService = new CloudService(prisma, {} as any, {} as any, rollypay, {} as any);
    const body = Buffer.from(JSON.stringify({
      event_type: 'payment.paid', payment_id: 'pay-1', order_id: 'cp1',
    }));

    await Promise.all([
      webhookService.handleRollyPayWebhook(body, 'sig', '1'),
      webhookService.handleRollyPayWebhook(body, 'sig', '1'),
    ]);

    expect(tx.cloudLedger.create).toHaveBeenCalledTimes(1);
    expect(state.balance.toString()).toBe('150');
  });
});
