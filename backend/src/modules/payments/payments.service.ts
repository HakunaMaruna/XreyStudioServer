// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { NotificationEvent, Role, UserStatus } from '@prisma/client';
import { toCsv } from '../../common/csv';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class PaymentsService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  private tenantWhere(actor?: AuthUser) {
    if (!actor || actor.role === Role.ADMIN) return {};
    return { user: { organizationId: actor.organizationId || '__none__' } };
  }

  list(actor?: AuthUser) {
    return this.prisma.payment.findMany({
      where: this.tenantWhere(actor),
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { plan: true },
    });
  }

  async exportCsv(params: { from?: string; to?: string }, actor?: AuthUser) {
    const where: any = { ...this.tenantWhere(actor) };
    const from = params.from ? new Date(params.from) : null;
    const to = params.to ? new Date(params.to) : null;
    if (from && !Number.isNaN(from.getTime())) where.createdAt = { ...(where.createdAt || {}), gte: from };
    if (to && !Number.isNaN(to.getTime())) where.createdAt = { ...(where.createdAt || {}), lte: to };
    const rows = await this.prisma.payment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 10_000,
      include: { plan: true, user: true },
    });
    return toCsv(
      ['createdAt', 'userId', 'email', 'amount', 'currency', 'status', 'provider', 'plan', 'externalId'],
      rows.map((row) => [
        new Date(row.createdAt).toISOString(),
        row.userId,
        row.user?.email || '',
        row.amount.toString(),
        row.currency,
        row.status,
        row.provider,
        row.plan?.name || '',
        row.externalId || '',
      ]),
    );
  }

  plans(actor?: AuthUser) {
    if (!actor || actor.role === Role.ADMIN) {
      return this.prisma.subscriptionPlan.findMany({ orderBy: { createdAt: 'desc' } });
    }
    return this.prisma.subscriptionPlan.findMany({
      where: { organizationId: actor.organizationId || '__none__' },
      orderBy: { createdAt: 'desc' },
    });
  }

  createPlan(
    data: { name: string; price: number; trafficGb: number; durationDays: number; description?: string; features?: unknown; deviceLimit?: number; highlight?: boolean; sortOrder?: number },
    actor?: AuthUser,
  ) {
    const organizationId = actor && actor.role !== Role.ADMIN ? (actor.organizationId || null) : null;
    return this.prisma.subscriptionPlan.create({
      data: {
        name: data.name,
        price: data.price,
        trafficGb: data.trafficGb,
        durationDays: data.durationDays,
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.features !== undefined ? { features: data.features as any } : {}),
        ...(data.deviceLimit !== undefined ? { deviceLimit: data.deviceLimit } : {}),
        ...(data.highlight !== undefined ? { highlight: data.highlight } : {}),
        ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
        organizationId,
      },
    });
  }

  private async ownedPlan(id: string, actor?: AuthUser) {
    const plan = await this.prisma.subscriptionPlan.findUnique({ where: { id } });
    if (!plan) throw new NotFoundException('Plan not found');
    if (actor && actor.role !== Role.ADMIN && (plan.organizationId || null) !== (actor.organizationId || null)) {
      throw new NotFoundException('Plan not found');
    }
    return plan;
  }

  async updatePlan(
    id: string,
    data: Partial<{ name: string; price: number; trafficGb: number; durationDays: number; enabled: boolean; description: string | null; features: unknown; deviceLimit: number; highlight: boolean; sortOrder: number }>,
    actor?: AuthUser,
  ) {
    await this.ownedPlan(id, actor);
    return this.prisma.subscriptionPlan.update({
      where: { id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.price !== undefined ? { price: data.price } : {}),
        ...(data.trafficGb !== undefined ? { trafficGb: data.trafficGb } : {}),
        ...(data.durationDays !== undefined ? { durationDays: data.durationDays } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.features !== undefined ? { features: data.features as any } : {}),
        ...(data.deviceLimit !== undefined ? { deviceLimit: data.deviceLimit } : {}),
        ...(data.highlight !== undefined ? { highlight: data.highlight } : {}),
        ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
      },
    });
  }

  async create(
    userId: string,
    amount: number,
    currency = 'USD',
    provider = 'manual',
    planId?: string,
  ) {
    const payment = await this.prisma.payment.create({
      data: { userId, amount, currency, status: 'pending', provider, planId: planId || null },
    });
    let checkoutUrl: string | null = null;
    if (provider === 'stripe' && process.env.STRIPE_SECRET_KEY) {
      const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          mode: 'payment',
          'line_items[0][price_data][currency]': currency.toLowerCase(),
          'line_items[0][price_data][product_data][name]': 'XSS subscription',
          'line_items[0][price_data][unit_amount]': String(Math.round(amount * 100)),
          'line_items[0][quantity]': '1',
          success_url: `${process.env.PANEL_URL || 'http://localhost:3000'}/dashboard?payment=success`,
          cancel_url: `${process.env.PANEL_URL || 'http://localhost:3000'}/dashboard?payment=cancel`,
          client_reference_id: payment.id,
        }),
      });
      const data: any = await res.json();
      if (data.url) {
        checkoutUrl = data.url;
        await this.prisma.payment.update({
          where: { id: payment.id },
          data: { externalId: data.id },
        });
      }
    }
    return { ...payment, checkoutUrl };
  }

  async markPaid(id: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id } });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status === 'paid') return payment;

    // Claim the transition with a conditional update: only the caller that
    // flips pending -> paid may provision the plan or emit the notification.
    // A retried/concurrent webhook sees count 0 and becomes a no-op.
    const paidAt = new Date();
    const claimed = await this.prisma.payment.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'paid', paidAt },
    });
    if (claimed.count !== 1) {
      return (await this.prisma.payment.findUnique({ where: { id } })) ?? payment;
    }
    const updated = { ...payment, status: 'paid', paidAt };

    if (payment.planId) {
      const plan = await this.prisma.subscriptionPlan.findUnique({ where: { id: payment.planId } });
      if (plan) await this.provisionPlan(payment.userId, plan);
    }

    const amount = updated.amount.toString();
    await this.notifications.emit(NotificationEvent.PAYMENT_RECEIVED, {
      text: `💳 Payment <b>${updated.id}</b>: ${amount} ${updated.currency} — ${updated.status}`,
      plainText: `Payment ${updated.id}: ${amount} ${updated.currency} — ${updated.status}`,
      subject: `XSS: payment ${updated.id}`,
      webhook: {
        event: NotificationEvent.PAYMENT_RECEIVED,
        payment: { id: updated.id, amount, currency: updated.currency, status: updated.status },
      },
    }, updated.userId);
    return updated;
  }

  /**
   * Apply a plan's limits to a user. Renewals extend the existing expiry from
   * whichever is later (now or the current expiry) so buying early never loses
   * days; traffic is reset to the plan quota and the account is activated.
   */
  async provisionPlan(userId: string, plan: { trafficGb: number; durationDays: number; deviceLimit: number }) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { expiresAt: true } });
    const base = user?.expiresAt && user.expiresAt.getTime() > Date.now() ? user.expiresAt.getTime() : Date.now();
    const expiresAt = new Date(base + plan.durationDays * 86_400_000);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        status: UserStatus.ACTIVE,
        trafficLimit: BigInt(plan.trafficGb) * 1024n ** 3n,
        trafficUsed: 0n,
        expiresAt,
        ...(plan.deviceLimit >= 0 ? { deviceLimit: plan.deviceLimit } : {}),
      },
    });
  }

  private verifyStripeSignature(payload: Buffer | undefined, header: string | undefined) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) {
      throw new InternalServerErrorException('STRIPE_WEBHOOK_SECRET is not configured');
    }
    if (!payload || !header) {
      throw new BadRequestException('Missing Stripe signature');
    }

    const parts = header.split(',').map((part) => part.split('='));
    const timestamp = Number(parts.find(([key]) => key === 't')?.[1]);
    const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
    if (!Number.isSafeInteger(timestamp) || signatures.length === 0) {
      throw new BadRequestException('Invalid Stripe signature header');
    }
    if (Math.abs(Date.now() / 1000 - timestamp) > 300) {
      throw new BadRequestException('Stripe timestamp outside tolerance');
    }

    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.`)
      .update(payload)
      .digest();
    const valid = signatures.some((signature) => {
      const provided = Buffer.from(signature, 'hex');
      return provided.length === expected.length && timingSafeEqual(provided, expected);
    });
    if (!valid) {
      throw new BadRequestException('Invalid Stripe signature');
    }
  }

  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
    this.verifyStripeSignature(rawBody, signature);
    let payload: any;
    try {
      payload = JSON.parse(rawBody!.toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid payload');
    }
    return this.webhook(payload);
  }

  async webhook(payload: any) {
    const event = payload?.type;
    const session = payload?.data?.object;
    if (!session) throw new BadRequestException('Invalid payload');
    if (event === 'checkout.session.completed' && session.client_reference_id) {
      await this.markPaid(session.client_reference_id);
    }
    return { received: true };
  }
}
