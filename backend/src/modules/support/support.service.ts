// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateAgentGrantDto, CreateSupportMessageDto, CreateTicketDto, UpdateTicketDto } from './dto/support.dto';

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private isMaster(actor: AuthUser) {
    return actor.role === 'ADMIN' && !actor.organizationId;
  }

  private ticketWhere(actor: AuthUser) {
    if (this.isMaster(actor)) return {};
    return { organizationId: actor.organizationId || '__none__' };
  }

  async list(actor: AuthUser, status?: string) {
    return this.prisma.supportTicket.findMany({
      where: { ...this.ticketWhere(actor), ...(status ? { status } : {}) },
      orderBy: { lastMessageAt: 'desc' },
      take: 200,
    });
  }

  private async collectContext() {
    const [nodes, users, inbounds] = await Promise.all([
      this.prisma.node.findMany({ select: { status: true, lastSeenAt: true } }).catch(() => []),
      this.prisma.user.aggregate({ _count: { _all: true } }).catch(() => ({ _count: { _all: 0 } })),
      this.prisma.inbound.count().catch(() => 0),
    ]).catch(() => [[], { _count: { _all: 0 } }, 0]) as any;
    const nodeList = Array.isArray(nodes) ? nodes : [];
    const now = Date.now();
    const online = nodeList.filter((n: any) => n.status === 'ONLINE' && n.lastSeenAt && now - new Date(n.lastSeenAt).getTime() < 90_000).length;
    const panelUrl = process.env.PANEL_PUBLIC_URL || process.env.PUBLIC_URL || process.env.PANEL_URL || null;
    let panelDomain: string | null = null;
    try { panelDomain = panelUrl ? new URL(panelUrl).hostname : null; } catch { panelDomain = null; }
    const panelIp = process.env.PANEL_IP || process.env.SERVER_IP || null;
    return {
      panelUrl,
      panelDomain,
      panelIp,
      appVersion: process.env.APP_VERSION || null,
      nodes: { total: nodeList.length, online, offline: Math.max(0, nodeList.length - online) },
      users: { total: (users as any)?._count?._all ?? 0 },
      inbounds: typeof inbounds === 'number' ? inbounds : 0,
      capturedAt: new Date().toISOString(),
    };
  }

  async create(actor: AuthUser, dto: CreateTicketDto) {
    const recent = await this.prisma.supportTicket.count({
      where: { createdByUserId: actor.userId, createdAt: { gte: new Date(Date.now() - 3600_000) } },
    });
    if (recent >= 10) throw new ForbiddenException('Too many tickets created recently. Try again later.');
    const context = await this.collectContext().catch(() => null);
    const ticket = await this.prisma.supportTicket.create({
      data: {
        organizationId: actor.organizationId || null,
        createdByUserId: actor.userId,
        createdByEmail: actor.email || 'unknown',
        createdByRole: actor.role,
        subject: dto.subject.trim(),
        priority: dto.priority || 'normal',
        sourcePanelUrl: context?.panelUrl || process.env.PANEL_PUBLIC_URL || process.env.PUBLIC_URL || null,
        appVersion: context?.appVersion || process.env.APP_VERSION || null,
        context: context as any,
        lastMessageAt: new Date(),
        unreadForMaster: true,
        unreadForTenant: false,
      },
    });
    await this.prisma.supportMessage.create({
      data: {
        ticketId: ticket.id,
        authorType: 'tenant',
        authorId: actor.userId,
        authorLabel: actor.email || actor.userId,
        body: dto.message.trim(),
      },
    });
    void this.audit.log({
      userId: actor.userId,
      action: 'CREATE',
      entity: 'SupportTicket',
      entityId: ticket.id,
      metadata: { subject: ticket.subject, priority: ticket.priority, organizationId: ticket.organizationId },
    });
    void this.notifications.sendTelegram(
      `🎫 Новое обращение поддержки\nТема: ${ticket.subject}\nОт: ${ticket.createdByEmail}\nПриоритет: ${ticket.priority}${context?.panelDomain ? `\nПанель: ${context.panelDomain}` : ''}${context?.panelIp ? `\nIP: ${context.panelIp}` : ''}${context ? `\nНоды: ${context.nodes.online}/${context.nodes.total} online` : ''}`,
    ).catch((e) => this.logger.warn(`Support ticket notify failed: ${e?.message || e}`));
    return ticket;
  }

  async get(actor: AuthUser, id: string) {
    const ticket = await this.prisma.supportTicket.findFirst({ where: { id, ...this.ticketWhere(actor) } });
    if (!ticket) throw new NotFoundException('Ticket not found');
    // mark read
    if (this.isMaster(actor) && ticket.unreadForMaster) {
      await this.prisma.supportTicket.update({ where: { id }, data: { unreadForMaster: false } }).catch(() => undefined);
    }
    if (!this.isMaster(actor) && ticket.unreadForTenant) {
      await this.prisma.supportTicket.update({ where: { id }, data: { unreadForTenant: false } }).catch(() => undefined);
    }
    return ticket;
  }

  async messages(actor: AuthUser, id: string) {
    await this.get(actor, id);
    const where: any = { ticketId: id };
    if (!this.isMaster(actor)) where.internal = false;
    return this.prisma.supportMessage.findMany({ where, orderBy: { createdAt: 'asc' }, take: 1000 });
  }

  async postMessage(actor: AuthUser, id: string, dto: CreateSupportMessageDto) {
    const ticket = await this.get(actor, id);
    if (ticket.status === 'CLOSED') throw new ForbiddenException('Ticket is closed');
    const master = this.isMaster(actor);
    if (dto.internal && !master) throw new ForbiddenException('Internal notes are only for master');
    const text = (dto.text || '').trim();
    const attachments = Array.isArray(dto.attachments) ? dto.attachments.slice(0, 5) : [];
    if (!text && attachments.length === 0) throw new ForbiddenException('Message text or attachment required');
    const msg = await this.prisma.supportMessage.create({
      data: {
        ticketId: id,
        authorType: master ? 'master' : 'tenant',
        authorId: actor.userId,
        authorLabel: master ? 'Поддержка' : (actor.email || actor.userId),
        body: text,
        internal: Boolean(dto.internal),
        attachments: attachments.length ? (attachments as any) : undefined,
      },
    });
    await this.prisma.supportTicket.update({
      where: { id },
      data: {
        lastMessageAt: new Date(),
        unreadForMaster: master ? ticket.unreadForMaster : true,
        unreadForTenant: master ? true : ticket.unreadForTenant,
        ...(master && ticket.status === 'OPEN' ? { status: 'IN_PROGRESS' } : {}),
      },
    });
    void this.audit.log({
      userId: actor.userId,
      action: 'CREATE',
      entity: 'SupportMessage',
      entityId: msg.id,
      metadata: { ticketId: id, authorType: msg.authorType, internal: msg.internal, attachments: attachments.length },
    });
    if (!master && !dto.internal) {
      void this.notifications.sendTelegram(
        `💬 Новое сообщение в тикете\n${ticket.subject}\nОт: ${actor.email || actor.userId}\n${text.slice(0, 300)}${attachments.length ? `\n📎 Вложений: ${attachments.length}` : ''}`,
      ).catch((e) => this.logger.warn(`Support message notify failed: ${e?.message || e}`));
    }
    return msg;
  }

  async update(actor: AuthUser, id: string, dto: UpdateTicketDto) {
    if (!this.isMaster(actor)) throw new ForbiddenException('Only master can update ticket state');
    await this.get(actor, id);
    const data: any = {};
    if (dto.status !== undefined) {
      data.status = dto.status;
      data.closedAt = dto.status === 'CLOSED' ? new Date() : null;
    }
    if (dto.priority !== undefined) data.priority = dto.priority;
    if (dto.assignedToUserId !== undefined) {
      data.assignedToUserId = dto.assignedToUserId || null;
      data.assignedToEmail = null;
      if (dto.assignedToUserId) {
        const u = await this.prisma.user.findUnique({ where: { id: dto.assignedToUserId }, select: { email: true } });
        data.assignedToEmail = u?.email || null;
      }
    }
    const updated = await this.prisma.supportTicket.update({ where: { id }, data });
    void this.audit.log({
      userId: actor.userId,
      action: 'UPDATE',
      entity: 'SupportTicket',
      entityId: id,
      metadata: { changes: data },
    });
    return updated;
  }

  async listGrants(actor: AuthUser, ticketId: string) {
    await this.get(actor, ticketId);
    if (!this.isMaster(actor)) throw new ForbiddenException('Only master can view grants');
    const grants = await this.prisma.supportAgentGrant.findMany({
      where: { ticketId }, orderBy: { createdAt: 'desc' },
    });
    return grants.map(({ tokenHash: _, ...g }) => ({ ...g, active: !g.revokedAt && g.expiresAt.getTime() > Date.now() }));
  }

  async createGrant(actor: AuthUser, ticketId: string, dto: CreateAgentGrantDto) {
    if (!this.isMaster(actor)) throw new ForbiddenException('Only master can create grants');
    await this.get(actor, ticketId);
    const token = `xssg_${randomBytes(32).toString('hex')}`;
    const ttlHours = dto.ttlHours || 24;
    const scope = { panel: true, nodes: Boolean(dto.nodes) };
    const grant = await this.prisma.supportAgentGrant.create({
      data: {
        ticketId,
        name: dto.name.trim(),
        tokenHash: hashToken(token),
        scope,
        expiresAt: new Date(Date.now() + ttlHours * 3600_000),
        createdBy: actor.userId,
      },
    });
    await this.prisma.supportMessage.create({
      data: {
        ticketId,
        authorType: 'system',
        authorLabel: 'Система',
        body: `Выдан доступ MCP-агенту "${dto.name.trim()}" на ${ttlHours} ч.`,
      },
    });
    void this.audit.log({
      userId: actor.userId,
      action: 'CREATE',
      entity: 'SupportAgentGrant',
      entityId: grant.id,
      metadata: { ticketId, name: dto.name.trim(), ttlHours, expiresAt: grant.expiresAt.toISOString() },
    });
    const { tokenHash: _th, ...grantSafe } = grant as any;
    return { grant: { ...grantSafe, token }, token };
  }

  async revokeGrant(actor: AuthUser, ticketId: string, grantId: string) {
    if (!this.isMaster(actor)) throw new ForbiddenException('Only master can revoke grants');
    await this.get(actor, ticketId);
    const grant = await this.prisma.supportAgentGrant.findFirst({ where: { id: grantId, ticketId } });
    if (!grant) throw new NotFoundException('Grant not found');
    await this.prisma.supportAgentGrant.update({ where: { id: grantId }, data: { revokedAt: new Date() } });
    void this.audit.log({
      userId: actor.userId,
      action: 'REVOKE',
      entity: 'SupportAgentGrant',
      entityId: grantId,
      metadata: { ticketId },
    });
    await this.prisma.supportMessage.create({
      data: { ticketId, authorType: 'system', authorLabel: 'Система', body: `Доступ MCP-агента "${grant.name}" отозван.` },
    }).catch(() => undefined);
    return { ok: true };
  }
}
