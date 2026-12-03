// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AgentClientService } from '../config/agent-client.service';
import { ConfigGeneratorService } from '../config/config-generator.service';

@Injectable()
export class ShapingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ShapingService.name);
  private expiryTimer: NodeJS.Timeout | null = null;
  constructor(
    private readonly prisma: PrismaService,
    private readonly agentClient: AgentClientService,
    private readonly configGenerator: ConfigGeneratorService,
  ) {}

  onModuleInit() {
    this.expiryTimer = setInterval(() => { void this.clearExpiredLimits(); }, 60_000);
    this.expiryTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.expiryTimer) clearInterval(this.expiryTimer);
  }

  private async clearExpiredLimits() {
    try {
      const expired = await this.prisma.user.findMany({
        where: { speedLimitExpiresAt: { lte: new Date() }, OR: [{ speedLimitUpMbps: { gt: 0 } }, { speedLimitDownMbps: { gt: 0 } }] },
        select: { id: true, organizationId: true },
        take: 100,
      });
      if (expired.length === 0) return;
      const orgs = new Set(expired.map((u) => u.organizationId || null));
      await this.prisma.user.updateMany({
        where: { id: { in: expired.map((u) => u.id) } },
        data: { speedLimitUpMbps: 0, speedLimitDownMbps: 0, speedLimitExpiresAt: null },
      });
      for (const orgId of orgs) {
        await this.applyUserLimitToNodes(orgId);
      }
      this.logger.log(`Cleared expired speed limits for ${expired.length} user(s)`);
    } catch (e: any) {
      this.logger.warn(`clearExpiredLimits failed: ${e.message}`);
    }
  }

  async list() {
    return this.prisma.inbound.findMany({
      select: {
        id: true, tag: true, port: true, protocol: true, enabled: true, nodeId: true,
        speedUpMbps: true, speedDownMbps: true,
        node: { select: { id: true, name: true, address: true, status: true, agentUrl: true, agentSecret: true, jumpNodeId: true } },
      },
      orderBy: [{ node: { name: 'asc' } }, { port: 'asc' }],
    }).then((rows) => rows.map(({ node, ...r }) => ({
      ...r,
      node: node ? { id: node.id, name: node.name, address: node.address, status: node.status } : null,
    })));
  }

  async update(inboundId: string, dto: { speedUpMbps?: number; speedDownMbps?: number }) {
    const inbound = await this.prisma.inbound.findUnique({ where: { id: inboundId }, select: { id: true } });
    if (!inbound) throw new BadRequestException('Inbound not found');
    const up = dto.speedUpMbps;
    const down = dto.speedDownMbps;
    if (up !== undefined && (!Number.isInteger(up) || up < 0 || up > 100000)) throw new BadRequestException('Invalid speedUpMbps');
    if (down !== undefined && (!Number.isInteger(down) || down < 0 || down > 100000)) throw new BadRequestException('Invalid speedDownMbps');
    return this.prisma.inbound.update({
      where: { id: inboundId },
      data: {
        ...(up !== undefined ? { speedUpMbps: up } : {}),
        ...(down !== undefined ? { speedDownMbps: down } : {}),
      },
      select: { id: true, tag: true, speedUpMbps: true, speedDownMbps: true },
    });
  }

  private async getNodeForAgent(nodeId: string) {
    const node = await this.prisma.node.findUnique({
      where: { id: nodeId },
      select: { id: true, name: true, address: true, agentUrl: true, agentSecret: true, jumpNodeId: true },
    });
    if (!node) throw new BadRequestException('Node not found');
    return node;
  }

  async apply(inboundId: string) {
    const inbound = await this.prisma.inbound.findUnique({
      where: { id: inboundId },
      select: { id: true, tag: true, port: true, nodeId: true, speedUpMbps: true, speedDownMbps: true },
    });
    if (!inbound) throw new BadRequestException('Inbound not found');
    if (!inbound.nodeId) throw new BadRequestException('Inbound has no node');
    const node = await this.getNodeForAgent(inbound.nodeId);
    try {
      await this.agentClient.applyShaping(node, [{ port: inbound.port, speedUpMbps: inbound.speedUpMbps, speedDownMbps: inbound.speedDownMbps }]);
    } catch (e: any) {
      this.logger.warn(`Shaping apply failed for ${inbound.tag} on ${node.name}: ${e.message}`);
      throw new BadRequestException(`Apply failed: ${e.message}`);
    }
    return { ok: true, inboundId: inbound.id, port: inbound.port, speedUpMbps: inbound.speedUpMbps, speedDownMbps: inbound.speedDownMbps };
  }

  async applyNode(nodeId: string) {
    const node = await this.getNodeForAgent(nodeId);
    const inbounds = await this.prisma.inbound.findMany({
      where: { nodeId, enabled: true },
      select: { id: true, tag: true, port: true, speedUpMbps: true, speedDownMbps: true },
    });
    // Send all enabled inbounds so 0-limits clear previous rules.
    const rules = inbounds.map((ib) => ({ port: ib.port, speedUpMbps: ib.speedUpMbps, speedDownMbps: ib.speedDownMbps }));
    if (rules.length === 0) return { nodeId, applied: 0, failed: 0, results: [] };
    try {
      await this.agentClient.applyShaping(node, rules);
      return { nodeId, applied: rules.length, failed: 0, results: inbounds.map((ib) => ({ id: ib.id, tag: ib.tag, ok: true })) };
    } catch (e: any) {
      this.logger.warn(`Shaping applyNode failed for ${node.name}: ${e.message}`);
      throw new BadRequestException(`Apply failed: ${e.message}`);
    }
  }

  async listUsers(query: { search?: string; limit?: string }) {
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const search = (query.search || '').trim();
    const where: any = {
      OR: [
        { speedLimitUpMbps: { gt: 0 } },
        { speedLimitDownMbps: { gt: 0 } },
      ],
      ...(search ? { OR: undefined, AND: [
        { OR: [{ speedLimitUpMbps: { gt: 0 } }, { speedLimitDownMbps: { gt: 0 } }] },
        { OR: [{ email: { contains: search, mode: 'insensitive' } }, { id: { contains: search } }] },
      ] } : {}),
    };
    const users = await this.prisma.user.findMany({
      where,
      select: { id: true, email: true, status: true, telegramId: true, speedLimitUpMbps: true, speedLimitDownMbps: true, speedLimitExpiresAt: true },
      orderBy: { email: 'asc' },
      take: limit,
    });
    return users;
  }

  async setUserLimit(userId: string, dto: { speedUpMbps?: number; speedDownMbps?: number; expiresAt?: string | null }) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, organizationId: true } });
    if (!user) throw new BadRequestException('User not found');
    const up = dto.speedUpMbps;
    const down = dto.speedDownMbps;
    if (up !== undefined && (!Number.isInteger(up) || up < 0 || up > 100000)) throw new BadRequestException('Invalid speedUpMbps');
    if (down !== undefined && (!Number.isInteger(down) || down < 0 || down > 100000)) throw new BadRequestException('Invalid speedDownMbps');
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (dto.expiresAt && (!expiresAt || Number.isNaN(expiresAt.getTime()))) throw new BadRequestException('Invalid expiresAt');
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(up !== undefined ? { speedLimitUpMbps: up } : {}),
        ...(down !== undefined ? { speedLimitDownMbps: down } : {}),
        ...(dto.expiresAt !== undefined ? { speedLimitExpiresAt: expiresAt } : {}),
      },
      select: { id: true, email: true, speedLimitUpMbps: true, speedLimitDownMbps: true, speedLimitExpiresAt: true },
    });
    const applied = await this.applyUserLimitToNodes(user.organizationId);
    return { ...updated, applied };
  }

  async clearUserLimit(userId: string) {
    return this.setUserLimit(userId, { speedUpMbps: 0, speedDownMbps: 0, expiresAt: null });
  }

  private async applyUserLimitToNodes(organizationId: string | null) {
    const nodes = await this.prisma.node.findMany({
      where: { organizationId: organizationId || null },
      select: { id: true, name: true },
    });
    const results: Array<{ nodeId: string; name: string; ok: boolean; error?: string }> = [];
    for (const node of nodes) {
      try {
        await this.configGenerator.applyRevision(node.id);
        results.push({ nodeId: node.id, name: node.name, ok: true });
      } catch (e: any) {
        this.logger.warn(`User shaping apply failed on ${node.name}: ${e.message}`);
        results.push({ nodeId: node.id, name: node.name, ok: false, error: e.message });
      }
    }
    return { total: nodes.length, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  }
}
