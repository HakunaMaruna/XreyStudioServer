// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  BadRequestException, ForbiddenException, Injectable, NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { randomUUID, timingSafeEqual } from 'crypto';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { decryptSecret, encryptSecret } from '../../common/secret-crypto';
import { SharedRedisService } from '../../common/shared-redis.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ApproveRequestDto, CreateRemoteAssistSessionDto, RemoteAssistRequestDto } from './dto/remote-assist.dto';
import {
  generateRemoteAssistToken, hashRemoteAssistToken, isRemoteAssistTimestampFresh,
  remoteAssistSignature, verifyRemoteAssistSignature,
} from './signature';
import { assertPublicHttpsUrl } from './url-guard';

type Scope = { panel: boolean; nodes: boolean; root: boolean };

const MASTER_PATH = '/api/remote-assist/requests';
const MAX_REQUEST_AGE_MS = 24 * 3600000;
const REPLAY_WINDOW_MS = 10 * 60000;

@Injectable()
export class RemoteAssistService {
  // Nonces are short-lived and process-local; a restart invalidates them (safe direction).
  private readonly seenNonces = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly redis: SharedRedisService,
  ) {}

  private async config() {
    return this.settings.get();
  }

  private publicSession(session: Record<string, any>) {
    return {
      id: session.id,
      requestId: session.requestId,
      organizationId: session.organizationId,
      actorUserId: session.actorUserId,
      scope: session.scope,
      status: session.status,
      masterUrl: session.masterUrl,
      panelUrl: session.panelUrl,
      channel: session.channel,
      note: session.note,
      expiresAt: session.expiresAt,
      createdAt: session.createdAt,
      acknowledgedAt: session.acknowledgedAt,
      revokedAt: session.revokedAt,
    };
  }

  private visibleWhere(actor: AuthUser): Prisma.RemoteAssistSessionWhereInput {
    return actor.role === Role.ADMIN ? {} : { organizationId: actor.organizationId || null };
  }

  /** Платность: активная подписка ADMIN, если вклюена проверка тарифа. */
  private async assertPlan(actor: AuthUser) {
    const config = await this.config();
    if (!config.remoteAssistEnabled) throw new ForbiddenException('Remote assist is disabled');
    if (!config.remoteAssistPlanRequired) return;
    const user = await this.prisma.user.findUnique({
      where: { id: actor.userId },
      select: { status: true, expiresAt: true },
    });
    if (!user || user.status !== 'ACTIVE' || (user.expiresAt && user.expiresAt.getTime() < Date.now())) {
      throw new ForbiddenException('An active subscription is required for remote assist');
    }
  }

  async create(dto: CreateRemoteAssistSessionDto, actor: AuthUser, ip?: string) {
    await this.assertPlan(actor);
    const config = await this.config();
    const scope: Scope = {
      panel: dto.scope?.panel !== false,
      nodes: dto.scope?.nodes === true,
      root: false,
    };
    if (dto.scope?.root) throw new BadRequestException('root scope is not implemented in this version');

    const panelUrl = process.env.PANEL_URL || '';
    const masterUrl = config.remoteAssistMasterUrl;
    await assertPublicHttpsUrl(masterUrl, 'Master URL');
    await assertPublicHttpsUrl(panelUrl, 'PANEL_URL');

    const masterSecret = process.env.REMOTE_ASSIST_MASTER_TOKEN || '';
    if (!masterSecret) throw new ServiceUnavailableException('REMOTE_ASSIST_MASTER_TOKEN is not configured');

    const token = generateRemoteAssistToken();
    const sessionId = randomUUID();
    const requestId = randomUUID();
    const expiresAt = new Date(Date.now() + Math.min(24 * 3600000, Math.max(15 * 60000, dto.ttlMs ?? config.remoteAssistTtlMs)));
    const callbackUrl = `${panelUrl.replace(/\/$/, '')}/api/mcp`;

    const session = await this.prisma.remoteAssistSession.create({
      data: {
        id: sessionId,
        requestId,
        organizationId: actor.organizationId || null,
        actorUserId: actor.userId,
        actorEmail: actor.email,
        scope: scope as unknown as Prisma.InputJsonValue,
        status: 'PENDING',
        tokenHash: hashRemoteAssistToken(token),
        tokenEncrypted: encryptSecret(token),
        masterUrl,
        panelUrl,
        channel: config.remoteAssistChannel,
        note: dto.note || null,
        expiresAt,
      },
    });

    const base = {
      requestId,
      sessionId,
      callbackUrl,
      tenantPanelUrl: panelUrl,
      scope,
      note: dto.note ?? null,
      requestedBy: { userId: actor.userId, email: actor.email, organizationId: actor.organizationId || null },
      expiresAt: expiresAt.toISOString(),
      nonce: randomUUID(),
      timestamp: Date.now(),
    };
    const signature = remoteAssistSignature(masterSecret, base);
    let masterStatus = 'unreachable';
    try {
      const response = await fetch(`${masterUrl.replace(/\/$/, '')}${MASTER_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...base, signature }),
        signal: AbortSignal.timeout(10000),
      });
      masterStatus = `${response.status}`;
    } catch {
      // The session still exists and can be revoked; master may retry or be called manually.
    }

    const greeting = `Здравствуйте, я ваш удалённый помощник. Вы дали временный доступ до ${expiresAt.toISOString()}. Что случилось?`;
    let greetingSent = false;
    switch (config.remoteAssistChannel) {
      case 'telegram': {
        const result = await this.notifications.sendTelegram(greeting);
        greetingSent = result.sent;
        break;
      }
      case 'chat': {
        await this.prisma.remoteAssistMessage.create({
          data: { sessionId, authorType: 'assistant', authorLabel: 'Помощник', text: greeting },
        });
        greetingSent = true;
        break;
      }
      case 'email': {
        const to = await this.notifications.settingValue('ALERT_EMAIL_TO');
        const result = await this.notifications.sendEmail(to, 'Удалённый помощник', greeting);
        greetingSent = result.sent;
        break;
      }
      case 'webhook': {
        const result = await this.notifications.sendWebhook({ event: 'REMOTE_ASSIST_REQUEST', sessionId, text: greeting });
        greetingSent = result.sent;
        break;
      }
    }

    await this.audit.log({
      userId: actor.userId, action: 'REMOTE_ASSIST_SESSION_CREATED', entity: 'RemoteAssistSession', entityId: sessionId, ip,
      metadata: { requestId, scope, channel: config.remoteAssistChannel, masterStatus },
    });

    return {
      session: this.publicSession(session as any),
      // Raw token is shown once, like an API token; never sent to master in the request body.
      token,
      greeting,
      greetingSent,
      masterStatus,
    };
  }

  async list(actor: AuthUser) {
    await this.prisma.remoteAssistSession.updateMany({
      where: { status: 'ACTIVE', expiresAt: { lt: new Date() } },
      data: { status: 'EXPIRED' },
    });
    const sessions = await this.prisma.remoteAssistSession.findMany({
      where: this.visibleWhere(actor),
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return sessions.map((session) => this.publicSession(session));
  }

  async revoke(id: string, actor: AuthUser, ip?: string) {
    const session = await this.prisma.remoteAssistSession.findFirst({
      where: { id, ...this.visibleWhere(actor) },
    });
    if (!session) throw new NotFoundException('Remote assist session not found');
    if (session.status === 'REVOKED') return this.publicSession(session);
    const updated = await this.prisma.remoteAssistSession.update({
      where: { id },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    await this.prisma.remoteAssistRequest.updateMany({
      where: { sessionId: id, status: { in: ['QUEUED', 'APPROVED'] } },
      data: { status: 'CANCELLED' },
    });
    await this.audit.log({
      userId: actor.userId, action: 'REMOTE_ASSIST_SESSION_REVOKED', entity: 'RemoteAssistSession', entityId: id, ip,
    });
    return this.publicSession(updated);
  }

  /** Master side: accept a signed request from a tenant panel. */
  async receiveRequest(dto: RemoteAssistRequestDto, ip?: string) {
    const config = await this.config();
    if (!config.remoteAssistEnabled) throw new ForbiddenException('Remote assist is disabled');
    const secret = process.env.REMOTE_ASSIST_MASTER_TOKEN || '';
    if (!secret) throw new ServiceUnavailableException('REMOTE_ASSIST_MASTER_TOKEN is not configured');

    if (!isRemoteAssistTimestampFresh(dto.timestamp)) throw new BadRequestException('Stale request timestamp');
    const expiresAt = new Date(dto.expiresAt);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Session already expired');
    }
    if (expiresAt.getTime() - Date.now() > MAX_REQUEST_AGE_MS) throw new BadRequestException('Session TTL too long');
    if (dto.scope?.root || dto.scope?.nodes) throw new BadRequestException('nodes/root scope is not available in this version');
    if (dto.scope?.panel !== true) throw new BadRequestException('panel scope is required');

    const signaturePayload = {
      requestId: dto.requestId,
      sessionId: dto.sessionId,
      callbackUrl: dto.callbackUrl,
      tenantPanelUrl: dto.tenantPanelUrl,
      scope: dto.scope,
      note: dto.note,
      requestedBy: dto.requestedBy,
      expiresAt: dto.expiresAt,
      nonce: dto.nonce,
      timestamp: dto.timestamp,
    };
    if (!verifyRemoteAssistSignature(secret, signaturePayload, dto.signature)) {
      throw new BadRequestException('Invalid request signature');
    }

    // Idempotency first: a retry of the same signed request is not a replay attack.
    const existing = await this.prisma.remoteAssistRequest.findUnique({ where: { requestId: dto.requestId } });
    if (existing) return { status: 'queued', requestId: dto.requestId };

    const now = Date.now();
    // Replay guard: shared Redis across replicas, local map as single-node fallback.
    const claimed = (await this.redis?.claimOnce(`xss:ra:nonce:${dto.nonce}`, REPLAY_WINDOW_MS)) ?? null;
    if (claimed === false) throw new BadRequestException('Replayed request nonce');
    if (claimed === null) {
      for (const [nonce, seenAt] of this.seenNonces) {
        if (now - seenAt > REPLAY_WINDOW_MS) this.seenNonces.delete(nonce);
      }
      if (this.seenNonces.has(dto.nonce)) throw new BadRequestException('Replayed request nonce');
      this.seenNonces.set(dto.nonce, now);
    }

    await assertPublicHttpsUrl(dto.callbackUrl, 'callbackUrl');
    await assertPublicHttpsUrl(dto.tenantPanelUrl, 'tenantPanelUrl');

    if (!existing) {
      await this.prisma.remoteAssistRequest.create({
        data: {
          requestId: dto.requestId,
          sessionId: dto.sessionId,
          callbackUrl: dto.callbackUrl,
          tenantPanelUrl: dto.tenantPanelUrl,
          scope: dto.scope as unknown as Prisma.InputJsonValue,
          note: dto.note || null,
          requestedBy: dto.requestedBy as unknown as Prisma.InputJsonValue,
          expiresAt,
        },
      });
      await this.notifications.sendTelegram(
        `Запрос удалённого помощника: ${dto.requestedBy.email} (${dto.tenantPanelUrl}). ` +
        `Сессия ${dto.sessionId}, до ${expiresAt.toISOString()}.`,
      );
      await this.audit.log({
        userId: null,
        action: 'REMOTE_ASSIST_REQUEST_RECEIVED',
        entity: 'RemoteAssistRequest', entityId: dto.requestId, ip,
        metadata: { actor: `remote-assist:${dto.sessionId}` },
      });
    }
    return { status: 'queued', requestId: dto.requestId };
  }

  /** Master routes are owner-only; a tenant ADMIN must not see other tenants' requests/chats. */
  assertMasterAdmin(actor: AuthUser) {
    if (actor.role !== Role.ADMIN) throw new ForbiddenException('Admin role required');
    const owners = String(process.env.REMOTE_ASSIST_OWNER_EMAILS || '')
      .split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
    if (owners.length) {
      if (!owners.includes(String(actor.email || '').toLowerCase())) {
        throw new ForbiddenException('Remote assist master access is restricted to the panel owner');
      }
      return;
    }
    if (actor.organizationId) {
      throw new ForbiddenException('REMOTE_ASSIST_OWNER_EMAILS is not configured for the master panel');
    }
  }

  async requests(actor: AuthUser, status?: string) {
    this.assertMasterAdmin(actor);
    return this.prisma.remoteAssistRequest.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  /** Владелец master явно разрешает подключение: до этого токен не работает и агент не будится. */
  async approveRequest(requestId: string, actor: AuthUser, dto: ApproveRequestDto = {}, ip?: string) {
    this.assertMasterAdmin(actor);
    const request = await this.prisma.remoteAssistRequest.findUnique({ where: { requestId } });
    if (!request) throw new NotFoundException('Remote assist request not found');
    if (request.status === 'QUEUED') {
      const now = new Date();
      await this.prisma.$transaction([
        this.prisma.remoteAssistRequest.update({
          where: { requestId },
          data: { status: 'APPROVED', approvedAt: now, approvedBy: actor.userId },
        }),
        this.prisma.remoteAssistSession.updateMany({
          where: { id: request.sessionId, status: 'PENDING' },
          data: {
            status: 'ACTIVE', approvedAt: now, approvedBy: actor.userId,
            scope: {
              panel: dto.scope?.panel !== false,
              nodes: dto.scope?.nodes === true,
              root: false,
            } as unknown as Prisma.InputJsonValue,
          },
        }),
        this.prisma.remoteAssistMessage.create({
          data: {
            sessionId: request.sessionId,
            authorType: 'owner',
            authorId: actor.userId,
            authorLabel: 'Владелец панели',
            text: 'Запрос одобрен. Помощник может подключиться.',
          },
        }),
      ]);
      await this.audit.log({
        userId: actor.userId, action: 'REMOTE_ASSIST_REQUEST_APPROVED',
        entity: 'RemoteAssistRequest', entityId: requestId, ip,
      });
    }
    return this.prisma.remoteAssistRequest.findUnique({ where: { requestId } });
  }

  private async activeSession(sessionId: string, actor?: AuthUser) {
    const session = await this.prisma.remoteAssistSession.findUnique({ where: { id: sessionId } });
    if (!session) throw new NotFoundException('Remote assist session not found');
    if (actor && session.organizationId !== (actor.organizationId || null)) {
      throw new ForbiddenException('Session belongs to another organization');
    }
    if (session.status !== 'ACTIVE' || session.expiresAt.getTime() <= Date.now()) {
      throw new ForbiddenException('Session is not active');
    }
    return session;
  }

  private assertAssistantToken(token: string | undefined) {
    const expected = process.env.REMOTE_ASSIST_ASSISTANT_TOKEN || '';
    const actual = Buffer.from(String(token || ''));
    const wanted = Buffer.from(expected);
    if (!expected || actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) {
      throw new ForbiddenException('Invalid assistant token');
    }
  }

  async tenantMessages(sessionId: string, actor: AuthUser) {
    await this.activeSession(sessionId, actor);
    return this.prisma.remoteAssistMessage.findMany({
      where: { sessionId }, orderBy: { createdAt: 'asc' }, take: 500,
    });
  }

  async postTenantMessage(sessionId: string, actor: AuthUser, text: string) {
    await this.activeSession(sessionId, actor);
    return this.prisma.remoteAssistMessage.create({
      data: { sessionId, authorType: 'tenant', authorId: actor.userId, authorLabel: actor.email, text },
    });
  }

  async ownerMessages(requestId: string, actor: AuthUser) {
    this.assertMasterAdmin(actor);
    const request = await this.prisma.remoteAssistRequest.findUnique({ where: { requestId } });
    if (!request) throw new NotFoundException('Remote assist request not found');
    return this.prisma.remoteAssistMessage.findMany({
      where: { sessionId: request.sessionId }, orderBy: { createdAt: 'asc' }, take: 500,
    });
  }

  async postOwnerMessage(requestId: string, actor: AuthUser, text: string) {
    this.assertMasterAdmin(actor);
    const request = await this.prisma.remoteAssistRequest.findUnique({ where: { requestId } });
    if (!request) throw new NotFoundException('Remote assist request not found');
    return this.prisma.remoteAssistMessage.create({
      data: {
        sessionId: request.sessionId, authorType: 'owner', authorId: actor.userId,
        authorLabel: 'Владелец панели', text,
      },
    });
  }

  /** Список одобренных сессий и токен — только для автоматического агента помощника. */
  async assistantSessions(token: string | undefined) {
    this.assertAssistantToken(token);
    const sessions = await this.prisma.remoteAssistSession.findMany({
      where: { status: 'ACTIVE', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    return sessions.map((session) => ({
      id: session.id,
      requestId: session.requestId,
      callbackUrl: `${session.panelUrl.replace(/\/$/, '')}/api/mcp`,
      scope: session.scope,
      note: session.note,
      expiresAt: session.expiresAt,
      assistantNotifiedAt: session.assistantNotifiedAt,
      token: session.tokenEncrypted ? decryptSecret(session.tokenEncrypted) : null,
    }));
  }

  async postAssistantMessage(sessionId: string, token: string | undefined, text: string) {
    this.assertAssistantToken(token);
    await this.activeSession(sessionId);
    return this.prisma.remoteAssistMessage.create({
      data: { sessionId, authorType: 'assistant', authorLabel: 'Помощник', text },
    });
  }

  async markAssistantNotified(requestId: string, token: string | undefined) {
    this.assertAssistantToken(token);
    await this.prisma.remoteAssistRequest.update({
      where: { requestId },
      data: { assistantNotifiedAt: new Date() },
    });
    return { ok: true };
  }
}
