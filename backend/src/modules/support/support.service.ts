// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateAgentGrantDto, CreateSupportMessageDto, CreateTicketDto, UpdateTicketDto } from './dto/support.dto';

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class SupportService {
  constructor(private readonly prisma: PrismaService) {}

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

  async create(actor: AuthUser, dto: CreateTicketDto) {
    const ticket = await this.prisma.supportTicket.create({
      data: {
        organizationId: actor.organizationId || null,
        createdByUserId: actor.userId,
        createdByEmail: actor.email || 'unknown',
        createdByRole: actor.role,
        subject: dto.subject.trim(),
        priority: dto.priority || 'normal',
        sourcePanelUrl: process.env.PANEL_PUBLIC_URL || process.env.PUBLIC_URL || null,
        appVersion: process.env.APP_VERSION || null,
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
    const msg = await this.prisma.supportMessage.create({
      data: {
        ticketId: id,
        authorType: master ? 'master' : 'tenant',
        authorId: actor.userId,
        authorLabel: master ? 'Поддержка' : (actor.email || actor.userId),
        body: dto.text.trim(),
        internal: Boolean(dto.internal),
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
    return this.prisma.supportTicket.update({ where: { id }, data });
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
    const grant = await this.prisma.supportAgentGrant.create({
      data: {
        ticketId,
        name: dto.name.trim(),
        tokenHash: hashToken(token),
        scope: { panel: true, nodes: false },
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
    return { grant: { ...grant, tokenHash: undefined, token }, token };
  }

  async revokeGrant(actor: AuthUser, ticketId: string, grantId: string) {
    if (!this.isMaster(actor)) throw new ForbiddenException('Only master can revoke grants');
    await this.get(actor, ticketId);
    const grant = await this.prisma.supportAgentGrant.findFirst({ where: { id: grantId, ticketId } });
    if (!grant) throw new NotFoundException('Grant not found');
    await this.prisma.supportAgentGrant.update({ where: { id: grantId }, data: { revokedAt: new Date() } });
    return { ok: true };
  }
}
