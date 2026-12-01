// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CloudFeature, Prisma } from '@prisma/client';
import { createHmac, randomBytes, randomUUID } from 'crypto';
import { PasswordService } from '../../common/password.service';
import { SharedRedisService } from '../../common/shared-redis.service';
import { PrismaService } from '../../prisma/prisma.service';
import { getJwtSecret } from '../../common/env';
import { RollyPayClient } from '../billing/rollypay.client';

export const CLOUD_FEATURES: CloudFeature[] = ['BILLING', 'DNS', 'DOMAINS', 'ASSIST', 'CLUSTER'];
const LINK_TTL_MS = 10 * 60_000;
const DEFAULT_GRACE_DAYS = 7;

type LinkCode = { code: string; accountId: string; installationId: string; expiresAt: number };

/**
 * Облачный слой (master): аккаунты владельцев панелей, баланс-леджер, PRO-фичи,
 * привязка установок и переписка. Живёт на CONTROL-панели; tenant лишь
 * обменивает одноразовый код на подписанный entitlement.
 */
@Injectable()
export class CloudService {
  private readonly logger = new Logger(CloudService.name);
  private readonly linkCodes = new Map<string, LinkCode>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly jwt: JwtService,
    private readonly rollypay: RollyPayClient,
    private readonly redis: SharedRedisService,
  ) {}

  isEnabled() {
    return process.env.CLOUD_ENFORCE !== 'false';
  }

  private secret() {
    return process.env.CLOUD_JWT_SECRET || getJwtSecret();
  }

  // --------------------------------------------------------------------- auth

  private async issue(account: { id: string; email: string }) {
    const accessToken = await this.jwt.signAsync(
      { sub: account.id, email: account.email, typ: 'cloud' },
      { audience: 'xrey-cloud', expiresIn: '12h' },
    );
    return { accessToken, account: { id: account.id, email: account.email } };
  }

  async register(dto: { email: string; password: string; name?: string }) {
    const email = dto.email.toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Invalid email');
    const exists = await this.prisma.cloudAccount.findUnique({ where: { email } });
    if (exists) throw new ConflictException('Email already registered');
    const account = await this.prisma.cloudAccount.create({
      data: { email, passwordHash: await this.passwords.hash(dto.password), name: dto.name || null },
    });
    return this.issue(account);
  }

  async login(dto: { email: string; password: string }) {
    const account = await this.prisma.cloudAccount.findUnique({ where: { email: dto.email.toLowerCase().trim() } });
    if (!account || !(await this.passwords.verify(dto.password, account.passwordHash))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    if (account.status !== 'ACTIVE') throw new ForbiddenException('Account suspended');
    return this.issue(account);
  }

  private async account(id: string) {
    const account = await this.prisma.cloudAccount.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }

  // ------------------------------------------------------------------ ledger

  private async credit(accountId: string, amount: Prisma.Decimal.Value, reason: string, refId?: string) {
    return this.prisma.$transaction(async (tx) => {
      if (refId) {
        const existing = await tx.cloudLedger.findFirst({ where: { refId } });
        if (existing) return existing;
      }
      const delta = new Prisma.Decimal(amount);
      // Atomic increment: the UPDATE takes a row lock, so concurrent credits
      // cannot overwrite each other with a stale balance computed in Node.
      const claimed = await tx.cloudAccount.updateMany({
        where: { id: accountId },
        data: { balance: { increment: delta } },
      });
      if (claimed.count !== 1) throw new NotFoundException('Account not found');
      const account = await tx.cloudAccount.findUnique({
        where: { id: accountId }, select: { balance: true },
      });
      if (!account) throw new NotFoundException('Account not found');
      return tx.cloudLedger.create({
        data: { accountId, delta, currency: 'RUB', reason, refId: refId || null, balanceAfter: account.balance },
      });
    });
  }

  /** Списать с баланса; отрицательный баланс не допускается. */
  private async debit(accountId: string, amount: Prisma.Decimal.Value, reason: string, refId?: string) {
    return this.prisma.$transaction(async (tx) => {
      if (refId) {
        const existing = await tx.cloudLedger.findFirst({ where: { refId } });
        if (existing) return existing;
      }
      const delta = new Prisma.Decimal(amount).negated();
      const required = delta.negated();
      // Guard the UPDATE itself: the database checks the balance while holding
      // the row lock, so two concurrent debits cannot both spend the same funds.
      const claimed = await tx.cloudAccount.updateMany({
        where: { id: accountId, balance: { gte: required } },
        data: { balance: { decrement: required } },
      });
      if (claimed.count !== 1) throw new BadRequestException('Insufficient balance');
      const account = await tx.cloudAccount.findUnique({
        where: { id: accountId }, select: { balance: true },
      });
      if (!account) throw new NotFoundException('Account not found');
      return tx.cloudLedger.create({
        data: { accountId, delta, currency: 'RUB', reason, refId: refId || null, balanceAfter: account.balance },
      });
    });
  }

  // ------------------------------------------------------------------- state

  private async entitlements(accountId: string) {
    const rows = await this.prisma.cloudEntitlement.findMany({
      where: { accountId, expiresAt: { gt: new Date() } },
      orderBy: { expiresAt: 'desc' },
    });
    const active: Record<string, string> = {};
    for (const row of rows) {
      // Keep the furthest expiry per feature.
      if (!active[row.feature] || new Date(active[row.feature]) < row.expiresAt) {
        active[row.feature] = row.expiresAt.toISOString();
      }
    }
    return active;
  }

  private hasFeature(active: Record<string, string>, feature: CloudFeature) {
    return Boolean(active[feature] && new Date(active[feature]).getTime() > Date.now());
  }

  async me(accountId: string) {
    const account = await this.account(accountId);
    const [active, links, payments] = await Promise.all([
      this.entitlements(accountId),
      this.prisma.cloudLink.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.cloudPayment.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    ]);
    return {
      account: { id: account.id, email: account.email, name: account.name, status: account.status, balance: account.balance.toString() },
      entitlements: active,
      features: CLOUD_FEATURES.map((feature) => ({ feature, active: this.hasFeature(active, feature), until: active[feature] || null })),
      links,
      payments,
      enforce: this.isEnabled(),
    };
  }

  async ledger(accountId: string) {
    return this.prisma.cloudLedger.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  plans() {
    return this.prisma.cloudPlan.findMany({ where: { enabled: true }, orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }] });
  }

  // ---------------------------------------------------------------- payments

  /** Пополнить баланс через RollyPay; сумма приходит из тела, но платёж проверяется колбэком. */
  async checkout(accountId: string, amount: number) {
    const rollypay = this.rollypay;
    if (!(await rollypay.isConfigured())) throw new ServiceUnavailableException('RollyPay is not configured');
    const account = await this.account(accountId);
    const payment = await this.prisma.cloudPayment.create({
      data: { accountId, amount, currency: 'RUB', provider: 'rollypay', status: 'pending' },
    });
    const base = (process.env.CLOUD_URL || process.env.PANEL_URL || '').replace(/\/+$/, '');
    if (!base) throw new ServiceUnavailableException('CLOUD_URL is not configured');
    const result = await rollypay.createPayment({
      amount: amount.toFixed(2),
      orderId: payment.id,
      description: `Пополнение баланса ${account.email}`,
      successUrl: `${base}/cloud/account?payment=success`,
      failUrl: `${base}/cloud/account?payment=fail`,
      metadata: { cloudPaymentId: payment.id, accountId },
    });
    await this.prisma.cloudPayment.update({ where: { id: payment.id }, data: { externalId: result.payment_id } });
    return { url: result.pay_url, paymentId: payment.id };
  }

  async handleRollyPayWebhook(rawBody: Buffer | undefined, signature?: string, timestamp?: string) {
    const rollypay = this.rollypay;
    if (!(await rollypay.verifyWebhook(rawBody, signature, timestamp))) {
      throw new ForbiddenException('Invalid RollyPay signature');
    }
    let payload: any;
    try { payload = JSON.parse((rawBody as Buffer).toString('utf8')); } catch { throw new BadRequestException('Invalid payload'); }
    if (String(payload?.event_type || '') !== 'payment.paid') return { received: true };

    const paymentId = String(payload?.payment_id || '');
    const orderId = String(payload?.order_id || '');
    const known = await this.prisma.cloudPayment.findFirst({
      where: { OR: [{ externalId: paymentId }, { id: orderId }] },
    });
    if (!known || known.status === 'paid') return { received: true };
    // Only the webhook that claims pending -> paid credits the balance.
    const claimed = await this.prisma.cloudPayment.updateMany({
      where: { id: known.id, status: 'pending' },
      data: { status: 'paid', paidAt: new Date() },
    });
    if (claimed.count === 1) {
      await this.credit(known.accountId, known.amount, 'top-up', known.id);
    }
    return { received: true };
  }

  // ---------------------------------------------------------------- purchase

  /** Купить PRO с баланса: { feature, days } или { planId }. */
  async purchase(accountId: string, dto: { feature?: CloudFeature; days?: number; planId?: string }) {
    let feature = dto.feature;
    let days = dto.days;
    let price: Prisma.Decimal | null = null;

    if (dto.planId) {
      const plan = await this.prisma.cloudPlan.findUnique({ where: { id: dto.planId } });
      if (!plan || !plan.enabled) throw new NotFoundException('Plan not found');
      price = plan.price;
      days = plan.durationDays;
      if (!feature) {
        const features = Array.isArray(plan.features) ? (plan.features as string[]) : [];
        feature = (features[0] as CloudFeature) || undefined;
      }
    }
    if (!feature || !CLOUD_FEATURES.includes(feature)) throw new BadRequestException('Unknown feature');
    if (!days || days < 1 || days > 3650) throw new BadRequestException('Invalid duration');
    if (!price) throw new BadRequestException('price is required');

    // refId is unique in the ledger and reserved for provider webhooks;
    // repeated purchases of the same plan are separate debits, not retries.
    await this.debit(accountId, price, `PRO ${feature}`);

    const current = await this.prisma.cloudEntitlement.findFirst({
      where: { accountId, feature, expiresAt: { gt: new Date() } },
      orderBy: { expiresAt: 'desc' },
    });
    const base = current ? current.expiresAt.getTime() : Date.now();
    const expiresAt = new Date(base + days * 86_400_000);
    await this.prisma.cloudEntitlement.create({ data: { accountId, feature, expiresAt, planId: dto.planId || null } });
    return this.me(accountId);
  }

  // ---------------------------------------------------------------- rollout

  /** Выдать PRO-фичу на N дней вручную (master admin). */
  async grant(accountId: string, feature: CloudFeature, days: number) {
    if (!CLOUD_FEATURES.includes(feature)) throw new BadRequestException('Unknown feature');
    if (!days || days < 1 || days > 3650) throw new BadRequestException('Invalid duration');
    const current = await this.prisma.cloudEntitlement.findFirst({
      where: { accountId, feature, expiresAt: { gt: new Date() } },
      orderBy: { expiresAt: 'desc' },
    });
    const base = current ? current.expiresAt.getTime() : Date.now();
    await this.prisma.cloudEntitlement.create({
      data: { accountId, feature, expiresAt: new Date(base + days * 86_400_000) },
    });
    return this.me(accountId);
  }

  async creditManual(accountId: string, amount: number) {
    if (!(amount > 0)) throw new BadRequestException('Amount must be positive');
    await this.credit(accountId, amount, 'manual top-up');
    return this.me(accountId);
  }

  async setStatus(accountId: string, status: 'ACTIVE' | 'SUSPENDED') {
    await this.prisma.cloudAccount.update({ where: { id: accountId }, data: { status } });
    return this.me(accountId);
  }

  async adminAccounts() {
    const rows = await this.prisma.cloudAccount.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { _count: { select: { links: true, entitlements: true } } },
    });
    const now = Date.now();
    const result = [];
    for (const row of rows) {
      const active = await this.entitlements(row.id);
      result.push({
        id: row.id,
        email: row.email,
        name: row.name,
        status: row.status,
        balance: row.balance.toString(),
        links: row._count.links,
        features: CLOUD_FEATURES.map((feature) => ({ feature, active: Boolean(active[feature] && new Date(active[feature]).getTime() > now), until: active[feature] || null })),
        createdAt: row.createdAt,
      });
    }
    return result;
  }

  // ------------------------------------------------------------------ linking

  /** Одноразовый код для привязки установки к аккаунту. */
  async createLinkCode(accountId: string, installationId: string) {
    const code = randomBytes(24).toString('base64url');
    const payload = JSON.stringify({ accountId, installationId });
    // Shared Redis survives across replicas; local map is the single-node fallback.
    await this.redis.set(`xss:cloud:link:${code}`, payload, LINK_TTL_MS);
    this.linkCodes.set(code, { code, accountId, installationId, expiresAt: Date.now() + LINK_TTL_MS });
    for (const [key, value] of this.linkCodes) if (value.expiresAt < Date.now()) this.linkCodes.delete(key);
    return { code, expiresIn: Math.floor(LINK_TTL_MS / 1000), accountId };
  }

  /** Обмен кода на привязку + подписанный entitlement (вызывает tenant). */
  async claimLink(code: string, installationId: string, panelUrl?: string) {
    // Prefer Redis: the code may have been issued by another replica.
    let accountId: string | null = null;
    const shared = await this.redis.get(`xss:cloud:link:${code}`);
    if (shared) {
      try {
        const parsed = JSON.parse(shared) as { accountId: string; installationId: string };
        if (parsed.installationId === installationId) accountId = parsed.accountId;
      } catch { accountId = null; }
      // One-time: delete regardless so a replay cannot succeed twice.
      await this.redis.del(`xss:cloud:link:${code}`);
    }
    if (!accountId) {
      const entry = this.linkCodes.get(code);
      if (!entry || entry.expiresAt < Date.now() || entry.installationId !== installationId) {
        throw new BadRequestException('Invalid or expired link code');
      }
      accountId = entry.accountId;
      this.linkCodes.delete(code);
    }
    await this.prisma.cloudLink.upsert({
      where: { accountId_installationId: { accountId, installationId } },
      create: { accountId, installationId, panelUrl: panelUrl || null, lastSeenAt: new Date() },
      update: { panelUrl: panelUrl || null, lastSeenAt: new Date() },
    });
    return { linked: true, entitlement: await this.signedEntitlement(installationId) };
  }

  /** Подписанный набор активных фич для установки; проверяется на tenant. */
  async signedEntitlement(installationId: string) {
    const link = await this.prisma.cloudLink.findFirst({ where: { installationId }, orderBy: { createdAt: 'desc' } });
    if (!link) throw new NotFoundException('Installation is not linked');
    const now = Date.now();
    const graceUntil = now + DEFAULT_GRACE_DAYS * 86_400_000;
    // Include features that are active now or expired within the grace window.
    const rows = await this.prisma.cloudEntitlement.findMany({ where: { accountId: link.accountId } });
    const latest = new Map<string, number>();
    for (const row of rows) {
      const at = row.expiresAt.getTime();
      if (at + DEFAULT_GRACE_DAYS * 86_400_000 > now && (latest.get(row.feature) || 0) < at) {
        latest.set(row.feature, at);
      }
    }
    const features = CLOUD_FEATURES.filter((feature) => latest.has(feature));
    const until = Math.max(now, ...latest.values());
    const payload = {
      installationId,
      accountId: link.accountId,
      features,
      until,
      graceUntil,
      issuedAt: now,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.secret()).update(body).digest('base64url');
    return { token: `${body}.${sig}`, ...payload };
  }

  /** Локальная (tenant) проверка подписи entitlement. */
  verifyEntitlement(token: string): any | null {
    const [body, sig] = String(token || '').split('.');
    if (!body || !sig) return null;
    const expected = createHmac('sha256', this.secret()).update(body).digest('base64url');
    if (!this.timingSafeEqual(sig, expected)) return null;
    try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  }

  private timingSafeEqual(a: string, b: string) {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    let diff = 0;
    for (let i = 0; i < bufA.length; i++) diff |= bufA[i] ^ bufB[i];
    return diff === 0;
  }

  // ----------------------------------------------------------------- messages

  listMessages(accountId: string) {
    return this.prisma.cloudMessage.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' }, take: 500 });
  }

  async postMessage(accountId: string, body: string, authorType: 'user' | 'vendor' = 'user') {
    if (!body.trim() || body.length > 4000) throw new BadRequestException('Invalid message');
    const message = await this.prisma.cloudMessage.create({ data: { accountId, authorType, body: body.trim() } });
    return message;
  }

  async markMessagesRead(accountId: string) {
    await this.prisma.cloudMessage.updateMany({
      where: { accountId, authorType: 'vendor', readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }
}
