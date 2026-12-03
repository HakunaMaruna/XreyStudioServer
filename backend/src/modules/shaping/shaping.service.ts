// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AgentClientService } from '../config/agent-client.service';

@Injectable()
export class ShapingService {
  private readonly logger = new Logger(ShapingService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly agentClient: AgentClientService,
  ) {}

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
}
