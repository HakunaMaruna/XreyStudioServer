// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { ConfigGeneratorService } from '../config/config-generator.service';
import { isSocket, nodeUsedPorts, pickFreePort } from '../../common/node-ports';
import { BulkInboundUsersDto, CreateInboundDto, UpdateInboundDto } from './dto/inbound.dto';

const SUPPORTED_INBOUND_PROTOCOLS = new Set([
  'vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'tuic', 'wireguard', 'anytls',
  'socks', 'http', 'mixed', 'dokodemo-door', 'amneziawg', 'naive',
]);

function assertSupportedProtocol(protocol?: string) {
  if (protocol && !SUPPORTED_INBOUND_PROTOCOLS.has(protocol.toLowerCase())) {
    throw new BadRequestException(`Unsupported inbound protocol: ${protocol}`);
  }
}

@Injectable()
export class InboundsService {
  constructor(private prisma: PrismaService, private configGenerator: ConfigGeneratorService) {}

  // Подключения видны только своей организации; ADMIN видит все.
  private tenantWhere(user?: AuthUser): Prisma.InboundWhereInput {
    if (!user || user.role === Role.ADMIN) return {};
    const org = user.organizationId || null;
    return { OR: [{ node: { organizationId: org } }, { user: { organizationId: org } }] };
  }

  private async assertOwner(
    dto: {
      nodeId?: string;
      userId?: string;
      clients?: Array<{ userId: string }>;
      fallbacks?: Array<{ childId: string }>;
    },
    user?: AuthUser,
  ) {
    if (!user || user.role === Role.ADMIN) return;
    const org = user.organizationId || null;
    // Клиенты и fallback-подключения тоже должны принадлежать организации оператора.
    const clientIds = [...new Set((dto.clients || []).map((c) => c.userId).filter(Boolean))];
    if (clientIds.length) {
      const count = await this.prisma.user.count({ where: { id: { in: clientIds }, organizationId: org } });
      if (count !== clientIds.length) throw new ForbiddenException('Client belongs to another organization');
    }
    const childIds = [...new Set((dto.fallbacks || []).map((f) => f.childId).filter(Boolean))];
    if (childIds.length) {
      const count = await this.prisma.inbound.count({ where: { id: { in: childIds }, ...this.tenantWhere(user) } });
      if (count !== childIds.length) throw new ForbiddenException('Fallback inbound belongs to another organization');
    }
    if (dto.nodeId) {
      const node = await this.prisma.node.findUnique({ where: { id: dto.nodeId } });
      if (!node || node.organizationId !== org) throw new ForbiddenException('Node belongs to another organization');
    }
    if (dto.userId) {
      const owner = await this.prisma.user.findUnique({ where: { id: dto.userId } });
      if (!owner || owner.organizationId !== org) throw new ForbiddenException('User belongs to another organization');
    }
  }

  /**
   * Two inbounds on one port make `xray run -test` fail, and the agent then
   * rejects the whole node config. Reject the collision up front instead.
   */
  private async assertPortFree(nodeId: string | null | undefined, port: number | undefined, listen?: string | null, excludeId?: string) {
    if (!nodeId || !port || isSocket(listen)) return;
    const owners = await nodeUsedPorts(this.prisma, nodeId, excludeId);
    const owner = owners.get(port);
    if (!owner) return;
    const free = pickFreePort(new Set(owners.keys()));
    throw new BadRequestException(
      `Port ${port} on this node is already used by "${owner}"` + (free ? `; free port: ${free}` : ''),
    );
  }

  findAll(nodeId?: string, user?: AuthUser) {
    return this.prisma.inbound.findMany({
      where: { ...this.tenantWhere(user), ...(nodeId ? { nodeId } : {}) },
      orderBy: { createdAt: 'desc' },
      include: {
        node: { select: { id: true, name: true } },
        user: { select: { id: true, email: true } },
        fallbacks: { include: { child: { select: { id: true, tag: true, protocol: true, port: true } } } },
        clients: { include: { user: { select: { id: true, email: true } } } },
      },
    });
  }

  async findOne(id: string, user?: AuthUser) {
    const found = await this.prisma.inbound.findFirst({
      where: { id, ...this.tenantWhere(user) },
      include: {
        node: true,
        user: { select: { id: true, email: true } },
        fallbacks: { include: { child: { select: { id: true, tag: true, protocol: true, port: true } } } },
        clients: { include: { user: { select: { id: true, email: true } } } },
      },
    });
    if (!found) throw new NotFoundException('Inbound not found');
    return found;
  }

  async create(dto: CreateInboundDto, user?: AuthUser) {
    assertSupportedProtocol(dto.protocol);
    await this.assertOwner(dto, user);
    // New connections get a random free port when the caller does not pin one
    // (3x-ui-style default port out of the agent-published relay range), so
    // many different connections can coexist on different ports on one node.
    const port = dto.port || (await this.pickFreePortFor(dto.nodeId));
    await this.assertPortFree(dto.nodeId, port, dto.listen);
    return this.prisma.inbound.create({
      data: {
        tag: dto.tag,
        nodeId: dto.nodeId || null,
        userId: dto.userId || null,
        protocol: dto.protocol,
        transport: dto.transport || 'tcp',
        security: dto.security || 'none',
        port,
        listen: dto.listen || '0.0.0.0',
        clientPort: dto.clientPort ?? null,
        flow: dto.flow || null,
        path: dto.path || null,
        sni: dto.sni || null,
        serviceName: dto.serviceName || null,
        trafficLimit: BigInt(dto.trafficLimit || 0),
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        resetSchedule: dto.resetSchedule || 'never',
        resetDay: dto.resetDay ?? null,
        speedUpMbps: dto.speedUpMbps ?? 0,
        speedDownMbps: dto.speedDownMbps ?? 0,
        settings: dto.settings as any,
        enabled: dto.enabled ?? true,
        ...(dto.fallbacks?.length
          ? { fallbacks: { create: dto.fallbacks.map((f) => ({ childId: f.childId, path: f.path, alpn: f.alpn, dest: f.dest, xver: f.xver || 0 })) } }
          : {}),
        ...(dto.clients?.length
          ? { clients: { create: dto.clients.map((c) => ({ userId: c.userId, trafficLimit: BigInt(c.trafficLimit || 0), expiresAt: c.expiresAt ? new Date(c.expiresAt) : null, enabled: c.enabled ?? true, comment: c.comment, sortIndex: c.sortIndex || 0 })) } }
          : {}),
      },
    });
  }

  /**
   * Picks a free port for a new inbound when the caller does not pin one:
   * 3x-ui-style random port out of the agent-published relay range (10000-60000),
   * avoiding ports already owned by inbounds/hops on the node, with a scan
   * fallback for dense nodes.
   */
  private async pickFreePortFor(nodeId?: string | null): Promise<number> {
    const used = new Set<number>();
    if (nodeId) {
      const owners = await nodeUsedPorts(this.prisma, nodeId);
      for (const port of owners.keys()) used.add(port);
    }
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const candidate = 10000 + Math.floor(Math.random() * 5001);
      if (!used.has(candidate)) return candidate;
    }
    for (let candidate = 10000; candidate <= 65000; candidate += 1) {
      if (!used.has(candidate)) return candidate;
    }
    throw new BadRequestException('No free port on the node');
  }

  async update(id: string, dto: UpdateInboundDto, user?: AuthUser) {
    assertSupportedProtocol(dto.protocol);
    const current = await this.findOne(id, user);
    if ((current.settings as any)?.chainId) {
      throw new BadRequestException('This inbound is managed by a chain. Edit it in the Chains section.');
    }
    await this.assertOwner(dto, user);
    const nextNodeId = dto.nodeId !== undefined ? dto.nodeId : current.nodeId;
    const nextPort = dto.port ?? current.port;
    const nextListen = dto.listen !== undefined ? dto.listen : current.listen;
    // A chain inbound shares its port with the proxy-chain hop on the same node.
    // Editing only the name must not re-check that port — the hop is not the
    // inbound itself, so it would be reported as a false collision.
    if (nextNodeId !== current.nodeId || nextPort !== current.port || nextListen !== current.listen) {
      await this.assertPortFree(nextNodeId, nextPort, nextListen, id);
    }
    const ops: any[] = [];
    // Client bindings are only rewritten when the effective set actually changes.
    // A name-only edit must not trigger deleteMany/createMany + full node config
    // regeneration + apply, which made "save" of a simple rename very slow.
    let clientsChanged = false;
    if (dto.clients !== undefined) {
      const clientSig = (c: any) => [
        String(c.userId),
        Number(c.trafficLimit || 0),
        Boolean(c.enabled ?? true),
        c.comment === null || c.comment === undefined ? '' : String(c.comment),
        Number(c.sortIndex || 0),
        c.expiresAt ? new Date(c.expiresAt).toISOString() : null,
      ].join('|');
      const desiredClients = (dto.clients || [])
        .filter((c) => c.userId)
        .map((c) => ({
          userId: c.userId,
          trafficLimit: BigInt(c.trafficLimit || 0),
          enabled: c.enabled ?? true,
          comment: c.comment ?? null,
          sortIndex: c.sortIndex || 0,
          expiresAt: c.expiresAt ? new Date(c.expiresAt) : null,
        }));
      const desiredSig = JSON.stringify(desiredClients.map(clientSig).sort());
      const existingRows = await this.prisma.inboundClient.findMany({
        where: { inboundId: id },
        select: { userId: true, trafficLimit: true, enabled: true, comment: true, sortIndex: true, expiresAt: true },
      });
      const existingSig = JSON.stringify(existingRows.map((r) => clientSig(r)).sort());
      clientsChanged = desiredSig !== existingSig;
      if (clientsChanged) {
        ops.push(this.prisma.inboundClient.deleteMany({ where: { inboundId: id } }));
        if (desiredClients.length) {
          ops.push(this.prisma.inboundClient.createMany({
            data: desiredClients.map((c) => ({
              inboundId: id,
              userId: c.userId,
              trafficLimit: c.trafficLimit,
              expiresAt: c.expiresAt,
              enabled: c.enabled,
              comment: c.comment,
              sortIndex: c.sortIndex,
            })),
            skipDuplicates: true,
          }));
        }
      }
    }
    if (dto.fallbacks !== undefined) {
      ops.push(this.prisma.inboundFallback.deleteMany({ where: { masterId: id } }));
      if (dto.fallbacks.length) {
        ops.push(this.prisma.inboundFallback.createMany({
          data: dto.fallbacks.map((f) => ({
            masterId: id, childId: f.childId, path: f.path || '',
            alpn: f.alpn || '', dest: f.dest || '', xver: f.xver || 0,
          })),
          skipDuplicates: true,
        }));
      }
    }
    ops.push(this.prisma.inbound.update({
      where: { id },
      data: {
        ...(dto.tag !== undefined ? { tag: dto.tag } : {}),
        ...(dto.nodeId !== undefined ? { nodeId: dto.nodeId || null } : {}),
        ...(dto.userId !== undefined ? { userId: dto.userId || null } : {}),
        ...(dto.protocol !== undefined ? { protocol: dto.protocol } : {}),
        ...(dto.transport !== undefined ? { transport: dto.transport } : {}),
        ...(dto.security !== undefined ? { security: dto.security } : {}),
        ...(dto.port !== undefined ? { port: dto.port } : {}),
        ...(dto.listen !== undefined ? { listen: dto.listen } : {}),
        ...(dto.clientPort !== undefined ? { clientPort: dto.clientPort } : {}),
        ...(dto.flow !== undefined ? { flow: dto.flow || null } : {}),
        ...(dto.path !== undefined ? { path: dto.path || null } : {}),
        ...(dto.sni !== undefined ? { sni: dto.sni || null } : {}),
        ...(dto.serviceName !== undefined ? { serviceName: dto.serviceName || null } : {}),
        ...(dto.trafficLimit !== undefined ? { trafficLimit: BigInt(dto.trafficLimit) } : {}),
        ...(dto.expiresAt !== undefined ? { expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null } : {}),
        ...(dto.resetSchedule !== undefined ? { resetSchedule: dto.resetSchedule } : {}),
        ...(dto.resetDay !== undefined ? { resetDay: dto.resetDay } : {}),
        ...(dto.speedUpMbps !== undefined ? { speedUpMbps: dto.speedUpMbps } : {}),
        ...(dto.speedDownMbps !== undefined ? { speedDownMbps: dto.speedDownMbps } : {}),
        ...(dto.settings !== undefined ? { settings: dto.settings as any } : {}),
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      },
    }));
    await this.prisma.$transaction(ops);
    if (clientsChanged) await this.configGenerator.refreshNodesForInbounds([id]);
    return this.findOne(id, user);
  }


  async bulkUsers(inboundId: string, dto: BulkInboundUsersDto, user?: AuthUser) {
    const inbound = await this.findOne(inboundId, user);
    if (dto.scope === 'selected' && (!dto.userIds?.length || dto.userIds.length > 5000)) {
      throw new BadRequestException('Provide between 1 and 5000 userIds for selected scope');
    }
    if (dto.scope === 'squad' && !dto.squadId) {
      throw new BadRequestException('squadId is required for squad scope');
    }
    const org = user?.role === Role.ADMIN ? null : user?.organizationId ?? null;
    const tenant = org ? { OR: [{ organizationId: org }, { organizationId: null }] } : {};
    if (dto.scope === 'squad') {
      const squad = await this.prisma.squad.findFirst({ where: { id: dto.squadId!, ...tenant }, select: { id: true } });
      if (!squad) throw new BadRequestException('Squad not found in this organization');
    }
    const where: Prisma.UserWhereInput = {
      ...tenant,
      ...(dto.scope === 'selected' ? { id: { in: dto.userIds! } } : {}),
      ...(dto.scope === 'squad' ? { squadId: dto.squadId! } : {}),
    };
    const found = await this.prisma.user.findMany({ where, select: { id: true } });
    if (dto.scope === 'selected' && found.length !== new Set(dto.userIds!).size) {
      throw new BadRequestException('Some users were not found in this organization');
    }
    const ids = found.map((row) => row.id);
    if (!ids.length) {
      return { inboundId, mode: dto.mode, scope: dto.scope, targetCount: 0, affected: 0, skipped: 0 };
    }
    if (dto.mode === 'add') {
      const result = await this.prisma.inboundClient.createMany({
        data: ids.map((userId) => ({ inboundId, userId })),
        skipDuplicates: true,
      });
      const refreshed = await this.configGenerator.refreshNodesForInbounds([inboundId]);
      return { inboundId, mode: dto.mode, scope: dto.scope, targetCount: ids.length, affected: result.count, skipped: ids.length - result.count, refreshed: refreshed.applied, refreshFailed: refreshed.failed };
    }
    const result = await this.prisma.inboundClient.deleteMany({ where: { inboundId, userId: { in: ids } } });
    const refreshed = await this.configGenerator.refreshNodesForInbounds([inboundId]);
    return { inboundId, mode: dto.mode, scope: dto.scope, targetCount: ids.length, affected: result.count, skipped: ids.length - result.count, refreshed: refreshed.applied, refreshFailed: refreshed.failed };
  }

  async remove(id: string, user?: AuthUser) {
    const current = await this.findOne(id, user);
    if ((current.settings as any)?.chainId) {
      throw new BadRequestException('This inbound is managed by a chain. Edit or delete it in the Chains section.');
    }
    await this.prisma.inbound.delete({ where: { id } });
    return { success: true };
  }
}
