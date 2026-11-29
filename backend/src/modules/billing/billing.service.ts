// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException,
  OnModuleDestroy, OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, Role, UserStatus } from '@prisma/client';
import { randomBytes } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../../common/password.service';
import { ClusterService } from '../../common/cluster.service';
import { ClusterLockService } from '../../common/cluster-lock.service';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import { PublicCheckoutDto } from './dto/billing.dto';
import { RollyPayClient } from './rollypay.client';

const TICK_MS = 15 * 60_000;
const RECHARGE_WINDOW_MS = 3 * 86_400_000;

/** Public storefront + checkout + recurring-billing orchestration on top of RollyPay. */
@Injectable()
export class BillingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BillingService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rollypay: RollyPayClient,
    private readonly payments: PaymentsService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly cluster: ClusterService,
    private readonly lock: ClusterLockService,
  ) {}

  private lockedRecurring() {
    return this.lock.withLock('billing:recurring', TICK_MS, () => this.runRecurring());
  }

  onModuleInit() {
    if (!this.cluster.runsSchedulers()) return;
    this.timer = setInterval(() => { this.lockedRecurring().catch(() => undefined); }, TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- storefront

  private planPublicShape(plan: any) {
    return {
      id: plan.id,
      name: plan.name,
      description: plan.description,
      price: plan.price.toString(),
      currency: plan.currency,
      trafficGb: plan.trafficGb,
      durationDays: plan.durationDays,
      deviceLimit: plan.deviceLimit,
      features: plan.features || [],
      highlight: plan.highlight,
      sortOrder: plan.sortOrder,
    };
  }

  /** Enabled plans for a storefront. `token` (subscription) wins over `orgSlug`. */
  async listPublicPlans(opts: { orgSlug?: string; token?: string } = {}) {
    let organizationId: string | null = null;
    if (opts.token) {
      const user = await this.prisma.user.findUnique({ where: { subscriptionToken: opts.token }, select: { organizationId: true } });
      if (!user) throw new NotFoundException('Subscription not found');
      organizationId = user.organizationId;
    } else if (opts.orgSlug) {
      const org = await this.prisma.organization.findUnique({ where: { slug: opts.orgSlug }, select: { id: true } });
      if (!org) throw new NotFoundException('Organization not found');
      organizationId = org.id;
    }
    const plans = await this.prisma.subscriptionPlan.findMany({
      where: { enabled: true, organizationId },
      orderBy: [{ highlight: 'desc' }, { sortOrder: 'asc' }, { price: 'asc' }],
    });
    return plans.map((plan) => this.planPublicShape(plan));
  }

  // ------------------------------------------------------------------ checkout

  private purposeFor(token?: string) {
    if (!token) return null;
    return this.prisma.user.findUnique({ where: { subscriptionToken: token } });
  }

  private async resolvePayer(dto: PublicCheckoutDto, plan: any) {
    const byToken = await this.purposeFor(dto.token);
    if (dto.token && !byToken) throw new NotFoundException('Subscription not found');
    if (byToken) return byToken;

    const email = dto.email?.toLowerCase();
    if (!email) throw new BadRequestException('email or token is required');
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) return existing;

    return this.prisma.user.create({
      data: {
        email,
        passwordHash: await this.passwords.hash(randomBytes(24).toString('base64url')),
        role: Role.USER,
        status: UserStatus.DISABLED,
        organizationId: plan.organizationId || null,
      },
    });
  }

  private panelBase() {
    const url = process.env.PANEL_URL || '';
    if (!url) throw new ServiceUnavailableException('PANEL_URL is not configured');
    return url.replace(/\/+$/, '');
  }

  /**
   * Public checkout. The price always comes from the plan row, never from the
   * request. Returns either a one-off pay URL or a recurring binding URL.
   */
  async checkout(dto: PublicCheckoutDto, ip?: string) {
    const plan = await this.prisma.subscriptionPlan.findUnique({ where: { id: dto.planId } });
    if (!plan || !plan.enabled) throw new NotFoundException('Plan not found');
    const user = await this.resolvePayer(dto, plan);
    const amount = plan.price.toFixed(2);
    const mode = dto.mode || 'oneoff';

    if (mode === 'recurring') {
      if (!plan.organizationId && (user.organizationId ?? null) !== null) {
        // still fine: recurring is available for global plans
      }
      return this.startRecurring(user, plan, ip);
    }

    if (!(await this.rollypay.isConfigured())) throw new ServiceUnavailableException('RollyPay is not configured');
    const payment = await this.prisma.payment.create({
      data: {
        userId: user.id,
        planId: plan.id,
        amount: plan.price,
        currency: plan.currency,
        status: 'pending',
        provider: 'rollypay',
        planSnapshot: {
          name: plan.name, price: amount, currency: plan.currency,
          trafficGb: plan.trafficGb, durationDays: plan.durationDays, deviceLimit: plan.deviceLimit,
        } as Prisma.InputJsonValue,
      },
    });
    const base = this.panelBase();
    const result = await this.rollypay.createPayment({
      amount,
      orderId: payment.id,
      description: `${plan.name} · ${plan.durationDays} дн.`,
      successUrl: `${base}/account?token=${user.subscriptionToken}&payment=success`,
      failUrl: `${base}/account?token=${user.subscriptionToken}&payment=fail`,
      metadata: { paymentId: payment.id, userId: user.id, planId: plan.id },
    });
    await this.prisma.payment.update({ where: { id: payment.id }, data: { externalId: result.payment_id } });
    await this.audit.log({ action: 'billing.checkout', entity: 'Payment', entityId: payment.id, ip: ip || null, metadata: { planId: plan.id, mode: 'oneoff' } });
    return { url: result.pay_url, paymentId: payment.id, token: user.subscriptionToken, mode: 'oneoff' };
  }

  private displayInterval(durationDays: number): 'month' | 'quarter' | 'half_year' | 'year' {
    if (durationDays >= 300) return 'year';
    if (durationDays >= 150) return 'half_year';
    if (durationDays >= 80) return 'quarter';
    return 'month';
  }

  private async startRecurring(user: any, plan: any, ip?: string) {
    if (!(await this.rollypay.isConfigured())) throw new ServiceUnavailableException('RollyPay is not configured');
    const sub = await this.prisma.billingSubscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        provider: 'rollypay',
        state: 'new',
        amount: plan.price,
        currency: plan.currency,
        periodDays: plan.durationDays,
      },
    });
    try {
      const remote = await this.rollypay.createSubscription({
        payerId: user.id,
        displayAmountRub: plan.price.toFixed(2),
        displayInterval: this.displayInterval(plan.durationDays),
        merchantRef: sub.id,
        description: plan.name,
        idempotencyKey: `xss-sub-${sub.id}`,
      });
      await this.prisma.billingSubscription.update({
        where: { id: sub.id },
        data: { externalId: remote.id, state: remote.state || 'new' },
      });
      await this.audit.log({ action: 'billing.subscribe', entity: 'BillingSubscription', entityId: sub.id, ip: ip || null, metadata: { planId: plan.id } });
      return { url: remote.pay_url, subscriptionId: sub.id, token: user.subscriptionToken, mode: 'recurring' };
    } catch (error) {
      await this.prisma.billingSubscription.update({ where: { id: sub.id }, data: { state: 'error' } }).catch(() => undefined);
      throw error;
    }
  }

  // ------------------------------------------------------------------- webhook

  /**
   * Verify and process a RollyPay callback. Price and identity come from stored
   * rows; the event body only locates them. Recurring returns/chargebacks are
   * recorded in the audit trail and never revoke access.
   */
  async handleWebhook(rawBody: Buffer | undefined, signature?: string, timestamp?: string) {
    if (!(await this.rollypay.verifyWebhook(rawBody, signature, timestamp))) {
      throw new ForbiddenException('Invalid RollyPay signature');
    }
    let payload: any;
    try { payload = JSON.parse((rawBody as Buffer).toString('utf8')); } catch { throw new BadRequestException('Invalid payload'); }
    const event = String(payload?.event_type || '');
    const paymentId = payload?.payment_id ? String(payload.payment_id) : '';
    const orderId = payload?.order_id ? String(payload.order_id) : '';

    if (payload?.test === true && process.env.ROLLYPAY_TEST !== 'true') {
      // Test callbacks are only honoured when the instance itself runs in test mode.
      return { received: true, ignored: 'test' };
    }

    if (event === 'payment.paid') {
      await this.onPaid(paymentId, orderId);
      return { received: true };
    }
    if (['payment.refunded', 'payment.chargeback'].includes(event)) {
      const payment = await this.findPayment(paymentId, orderId);
      if (payment) {
        await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'refunded', refundedAt: new Date() } });
        await this.audit.log({ action: 'billing.refunded', entity: 'Payment', entityId: payment.id, metadata: { event } });
      } else {
        await this.audit.log({ action: 'billing.refunded', entity: 'Payment', metadata: { event, paymentId, orderId } });
      }
      return { received: true };
    }
    if (['payment.canceled', 'payment.expired'].includes(event)) {
      const payment = await this.findPayment(paymentId, orderId);
      if (payment && payment.status === 'pending') {
        await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'failed' } });
      }
      return { received: true };
    }
    return { received: true };
  }

  private async findPayment(paymentId: string, orderId: string) {
    if (paymentId) {
      const byExternal = await this.prisma.payment.findFirst({ where: { externalId: paymentId } });
      if (byExternal) return byExternal;
    }
    if (orderId) {
      const byId = await this.prisma.payment.findUnique({ where: { id: orderId } });
      if (byId) return byId;
    }
    return null;
  }

  private async onPaid(paymentId: string, orderId: string) {
    const known = await this.findPayment(paymentId, orderId);
    if (known && known.status === 'paid') return; // idempotent

    if (known) {
      await this.payments.markPaid(known.id);
      return;
    }
    // No local row: this is a recurring debit created by RollyPay. Resolve the
    // subscription from the provider, then materialise our own payment record.
    const detail = await this.rollypay.getSubscriptionPayment(paymentId).catch(() => null);
    const subscriptionId = detail?.subscription_id ? String(detail.subscription_id) : '';
    if (!subscriptionId) return;
    const subscription = await this.prisma.billingSubscription.findUnique({ where: { externalId: subscriptionId } });
    if (!subscription) return;
    if (subscription.lastPaymentId) {
      // already applied this debit
      const last = await this.prisma.payment.findUnique({ where: { id: subscription.lastPaymentId } });
      if (last?.externalId === paymentId) return;
    }
    const plan = subscription.planId
      ? await this.prisma.subscriptionPlan.findUnique({ where: { id: subscription.planId } })
      : null;
    const payment = await this.prisma.payment.create({
      data: {
        userId: subscription.userId,
        planId: subscription.planId,
        amount: subscription.amount,
        currency: subscription.currency,
        status: 'paid',
        provider: 'rollypay',
        externalId: paymentId,
        paidAt: new Date(),
        planSnapshot: plan ? ({
          name: plan.name, price: plan.price.toString(), currency: plan.currency,
          trafficGb: plan.trafficGb, durationDays: plan.durationDays, deviceLimit: plan.deviceLimit,
        } as Prisma.InputJsonValue) : undefined,
      },
    });
    if (plan) await this.payments.provisionPlan(subscription.userId, plan);
    await this.prisma.billingSubscription.update({
      where: { id: subscription.id },
      data: {
        state: 'active',
        lastPaymentId: payment.id,
        nextChargeAt: new Date(Date.now() + subscription.periodDays * 86_400_000),
      },
    });
  }

  // ------------------------------------------------------------------ customer

  async myBilling(token: string) {
    const user = await this.prisma.user.findUnique({
      where: { subscriptionToken: token },
      select: { id: true, email: true, status: true, trafficLimit: true, trafficUsed: true, deviceLimit: true, expiresAt: true, subscriptionToken: true },
    });
    if (!user) throw new NotFoundException('Subscription not found');
    const [payments, subscription] = await Promise.all([
      this.prisma.payment.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, amount: true, currency: true, status: true, provider: true, createdAt: true, paidAt: true, plan: { select: { name: true } } },
      }),
      this.prisma.billingSubscription.findFirst({
        where: { userId: user.id, state: { in: ['new', 'active'] } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, state: true, amount: true, currency: true, nextChargeAt: true, plan: { select: { name: true } } },
      }),
    ]);
    return { user, payments, subscription };
  }

  async cancelRecurring(token: string) {
    const user = await this.prisma.user.findUnique({ where: { subscriptionToken: token }, select: { id: true } });
    if (!user) throw new NotFoundException('Subscription not found');
    const subscription = await this.prisma.billingSubscription.findFirst({
      where: { userId: user.id, state: { in: ['new', 'active'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (!subscription) throw new NotFoundException('No active auto-renewal');
    if (subscription.externalId && (await this.rollypay.isConfigured())) {
      await this.rollypay.stopSubscription(subscription.externalId).catch((error) => this.logger.warn(`stop failed: ${error.message}`));
    }
    await this.prisma.billingSubscription.update({ where: { id: subscription.id }, data: { state: 'stop', stoppedAt: new Date(), nextChargeAt: null } });
    return { stopped: true };
  }

  // ----------------------------------------------------------------- recurring

  /** Charge due auto-renewals and bind freshly consented subscriptions. */
  async runRecurring() {
    if (this.running || !(await this.rollypay.isConfigured())) return { processed: 0, charged: 0 };
    this.running = true;
    let charged = 0;
    try {
      const due = await this.prisma.billingSubscription.findMany({
        where: { state: { in: ['new', 'active'] } },
        orderBy: { createdAt: 'asc' },
        take: 200,
      });
      const now = Date.now();
      for (const sub of due) {
        try {
          if (!sub.externalId) continue;
          const remote = await this.rollypay.getSubscription(sub.externalId);
          const ready = remote.state === 'active' && remote.billing_status === 'enabled';
          if (!ready) {
            if (remote.state === 'stop') {
              await this.prisma.billingSubscription.update({ where: { id: sub.id }, data: { state: 'stop', stoppedAt: new Date(), nextChargeAt: null } });
            }
            continue;
          }
          // First charge right after binding, or a due renewal.
          if (sub.state === 'new' || !sub.nextChargeAt || sub.nextChargeAt.getTime() <= now) {
            const key = `xss-debit-${sub.id}-${Math.floor((sub.nextChargeAt?.getTime() || now) / 86_400_000)}`;
            const debit = await this.rollypay.debit(sub.externalId, sub.amount.toFixed(2), key);
            if (['requested', 'pending', 'succeeded'].includes(debit.status)) {
              await this.prisma.billingSubscription.update({ where: { id: sub.id }, data: { state: 'active' } });
              charged += 1;
            } else if (debit.status === 'failed') {
              await this.audit.log({ action: 'billing.debit.failed', entity: 'BillingSubscription', entityId: sub.id, metadata: { failureCode: debit.failure_code || null } });
              await this.prisma.billingSubscription.update({
                where: { id: sub.id },
                data: { nextChargeAt: new Date(now + RECHARGE_WINDOW_MS) },
              }).catch(() => undefined);
            }
          }
        } catch (error: any) {
          this.logger.warn(`recurring sub ${sub.id}: ${error.message}`);
        }
      }
    } finally {
      this.running = false;
    }
    return { processed: true, charged };
  }

  /** Admin view of all auto-renewals (panel). */
  listSubscriptions(actor: { role: string; organizationId?: string | null }) {
    const where = actor.role === Role.ADMIN
      ? {}
      : { user: { organizationId: actor.organizationId || '__none__' } };
    return this.prisma.billingSubscription.findMany({
      where: where as Prisma.BillingSubscriptionWhereInput,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { user: { select: { email: true } }, plan: { select: { name: true } } },
    });
  }
}
