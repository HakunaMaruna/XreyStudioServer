// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { NodeStatus, Prisma, Role } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import * as net from 'net';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { assertNotPanelHost } from '../../common/panel-host';
import { PrismaService } from '../../prisma/prisma.service';
import { encryptSecret } from '../../common/secret-crypto';
import { APP_VERSION, isAgentOutdated, isAgentUpdateAvailable } from '../../version';
import { ConfigGeneratorService } from '../config/config-generator.service';
import { AgentClientService } from '../config/agent-client.service';
import { CreateNodeDto, NodeMetricsDto, RegisterNodeDto, UpdateNodeDto } from './dto/node.dto';
import { NodeGeoDto } from './dto/geo.dto';

const OFFLINE_AFTER_MS = Number(process.env.NODE_OFFLINE_AFTER_MS || 120_000);

@Injectable()
export class NodesService {
  constructor(
    private prisma: PrismaService,
    private configGenerator: ConfigGeneratorService,
    private agentClient: AgentClientService,
  ) {}

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private tenantWhere(actor: AuthUser): Prisma.NodeWhereInput {
    if (actor.role === Role.ADMIN) return {};
    return { organizationId: actor.organizationId || '__none__' };
  }

  private displayStatus(node: { status: NodeStatus; lastSeenAt: Date | null }): NodeStatus {
    const stale = !node.lastSeenAt || Date.now() - node.lastSeenAt.getTime() > OFFLINE_AFTER_MS;
    return node.status !== NodeStatus.OFFLINE && stale ? NodeStatus.OFFLINE : node.status;
  }

  private isOnline(node: { lastSeenAt: Date | null }) {
    return Boolean(node.lastSeenAt && Date.now() - node.lastSeenAt.getTime() <= OFFLINE_AFTER_MS);
  }

  async findAll(actor: AuthUser) {
    const nodes = await this.prisma.node.findMany({
      where: this.tenantWhere(actor),
      orderBy: { createdAt: 'desc' },
      include: {
        metrics: { orderBy: { createdAt: 'desc' }, take: 1 },
        geo: true,
        _count: { select: { inbounds: true, revisions: true } },
      },
    });
    const domains = await this.prisma.nodeDomain.findMany({
      where: { nodeId: { in: nodes.map((node) => node.id) }, releasedAt: null },
      select: { nodeId: true, fqdn: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    const domainByNode = new Map<string, string>();
    for (const domain of domains) {
      if (domain.nodeId && !domainByNode.has(domain.nodeId)) domainByNode.set(domain.nodeId, domain.fqdn);
    }
    return nodes.map((n) => ({
      ...n,
      tokenHash: undefined,
      agentSecret: undefined,
      status: this.displayStatus(n),
      online: this.isOnline(n),
      reachability: n.jumpNodeId ? 'jump' : 'direct',
      agentOutdated: isAgentOutdated(n.agentVersion),
      agentUpdateAvailable: isAgentUpdateAvailable(n.agentVersion),
      domain: domainByNode.get(n.id) || null,
    }));
  }

  async pings(actor: AuthUser) {
    const nodes = await this.prisma.node.findMany({
      where: this.tenantWhere(actor),
      select: { id: true, address: true, agentUrl: true, agentSecret: true, jumpNodeId: true },
    });
    const entries = await Promise.all(nodes.map(async (node) => {
      const result = await this.agentClient.ping(node as any);
      return [node.id, result.reachable ? result.latencyMs : null] as const;
    }));
    return Object.fromEntries(entries);
  }

  async findOne(id: string, actor: AuthUser) {
    const node = await this.prisma.node.findFirst({
      where: { id, ...this.tenantWhere(actor) },
      include: {
        metrics: { orderBy: { createdAt: 'desc' }, take: 30 },
        inbounds: true,
        revisions: { orderBy: { version: 'desc' }, take: 10 },
      },
    });
    if (!node) throw new NotFoundException('Node not found');
    return {
      ...node,
      tokenHash: undefined,
      agentSecret: undefined,
      status: this.displayStatus(node),
      online: this.isOnline(node),
      reachability: (node as any).jumpNodeId ? 'jump' : 'direct',
    };
  }

  private normalizeExtraIpv4(addresses: string[] | undefined, primaryAddress: string) {
    if (addresses === undefined) return undefined;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of addresses || []) {
      const ip = String(raw || '').trim();
      if (!ip) continue;
      if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) throw new BadRequestException(`Invalid extra IPv4 address: ${ip}`);
      const parts = ip.split('.').map((n) => Number(n));
      if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new BadRequestException(`Invalid extra IPv4 address: ${ip}`);
      if (ip === primaryAddress) continue;
      if (seen.has(ip)) continue;
      seen.add(ip);
      out.push(ip);
    }
    return out;
  }

  async create(dto: CreateNodeDto, actor: AuthUser) {
    await assertNotPanelHost(dto.address, 'address');
    if (dto.agentUrl) await assertNotPanelHost(dto.agentUrl, 'agentUrl');
    if (actor.role !== Role.ADMIN && dto.organizationId && dto.organizationId !== actor.organizationId) {
      throw new ForbiddenException('Cannot assign a node to another organization');
    }
    const extraIpv4Addresses = this.normalizeExtraIpv4(dto.extraIpv4Addresses, dto.address);
    const agentToken = randomBytes(32).toString('hex');
    const data: any = {
      name: dto.name,
      address: dto.address,
      extraIpv4Addresses: extraIpv4Addresses ?? [],
      extraIpv4InSubscription: Boolean(dto.extraIpv4InSubscription),
      port: dto.port || 443,
      agentUrl: dto.agentUrl || null,
      tokenHash: this.hashToken(agentToken),
      agentSecret: encryptSecret(agentToken),
      organizationId: dto.organizationId || actor.organizationId || null,
    };
    if (dto.jumpNodeId) {
      const jump = await this.prisma.node.findFirst({ where: { id: dto.jumpNodeId, ...this.tenantWhere(actor) }, select: { id: true } });
      if (!jump) throw new NotFoundException('Jump node not found');
      data.jumpNodeId = dto.jumpNodeId;
    }
    const node = await this.prisma.node.create({ data });
    return { ...node, tokenHash: undefined, agentSecret: undefined, agentToken };
  }

  async update(id: string, dto: UpdateNodeDto, actor: AuthUser) {
    if (dto.address) await assertNotPanelHost(dto.address, 'address');
    if (dto.agentUrl) await assertNotPanelHost(dto.agentUrl, 'agentUrl');
    const existing = await this.findOne(id, actor);
    const data: Prisma.NodeUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.address !== undefined) data.address = dto.address;
    if (dto.extraIpv4Addresses !== undefined) {
      const primary = dto.address ?? (existing as any).address;
      (data as any).extraIpv4Addresses = this.normalizeExtraIpv4(dto.extraIpv4Addresses, primary);
    } else if (dto.address !== undefined) {
      const current = Array.isArray((existing as any).extraIpv4Addresses) ? (existing as any).extraIpv4Addresses as string[] : [];
      (data as any).extraIpv4Addresses = this.normalizeExtraIpv4(current, dto.address);
    }
    if (dto.extraIpv4InSubscription !== undefined) (data as any).extraIpv4InSubscription = Boolean(dto.extraIpv4InSubscription);
    if (dto.port !== undefined) data.port = dto.port;
    if (dto.agentUrl !== undefined) data.agentUrl = dto.agentUrl;
    if (dto.location !== undefined) data.location = dto.location;
    if (dto.organizationId !== undefined) {
      if (actor.role !== Role.ADMIN && dto.organizationId !== actor.organizationId) {
        throw new ForbiddenException('Cannot move a node to another organization');
      }
      data.organization = dto.organizationId
        ? { connect: { id: dto.organizationId } }
        : { disconnect: true };
    }
    if (dto.jumpNodeId !== undefined) {
      const jumpNodeId = dto.jumpNodeId || null;
      if (jumpNodeId === id) throw new BadRequestException('Node cannot use itself as jump node');
      if (jumpNodeId) {
        const jump = await this.prisma.node.findFirst({
          where: { id: jumpNodeId, ...this.tenantWhere(actor) },
          select: { id: true, jumpNodeId: true },
        });
        if (!jump) throw new NotFoundException('Jump node not found');
        if (jump.jumpNodeId === id) throw new BadRequestException('Jump node cycle is not allowed');
      }
      data.jumpNodeId = jumpNodeId;
    }
    if (dto.protectEntryIp !== undefined) data.protectEntryIp = Boolean(dto.protectEntryIp);
    if (dto.trafficRole !== undefined) {
      const role = dto.trafficRole ? String(dto.trafficRole) : null;
      if (role && !['entry','egress','mixed'].includes(role)) throw new BadRequestException('trafficRole must be entry, egress, mixed or null');
      (data as any).trafficRole = role;
    }
    const node = await this.prisma.node.update({ where: { id }, data });
    return {
      ...node,
      tokenHash: undefined,
      agentSecret: undefined,
      status: this.displayStatus(node),
      online: this.isOnline(node),
      reachability: (node as any).jumpNodeId ? 'jump' : 'direct',
    };
  }

  async remove(id: string, actor: AuthUser) {
    await this.findOne(id, actor);
    // Prisma cascades inbounds, metrics, geo, revisions, health checks, tunnels, etc.
    // The remaining tables have no FK relation, so clean them explicitly in one transaction.
    const [jobs, credentials, domains, traffic] = await this.prisma.$transaction([
      this.prisma.nodeInstallJob.deleteMany({ where: { nodeId: id } }),
      this.prisma.wizardCredential.deleteMany({ where: { nodeId: id } }),
      this.prisma.nodeDomain.deleteMany({ where: { nodeId: id } }),
      this.prisma.userTraffic.updateMany({ where: { nodeId: id }, data: { nodeId: null } }),
      this.prisma.node.delete({ where: { id } }),
    ]);
    return {
      success: true,
      deleted: {
        installJobs: jobs.count,
        wizardCredentials: credentials.count,
        nodeDomains: domains.count,
        trafficRowsUnlinked: traffic.count,
      },
    };
  }

  /** Removes inbounds whose node was deleted before cascade was enabled (nodeId = null). */
  async removeOrphanInbounds() {
    const result = await this.prisma.inbound.deleteMany({ where: { nodeId: null } });
    return { success: true, deleted: result.count };
  }

  async rotateToken(id: string, actor: AuthUser) {
    await this.findOne(id, actor);
    const agentToken = randomBytes(32).toString('hex');
    await this.prisma.node.update({
      where: { id },
      data: { tokenHash: this.hashToken(agentToken), agentSecret: encryptSecret(agentToken) },
    });
    return { agentToken };
  }

  async verifyNodeToken(nodeId: string, token: string) {
    const node = await this.prisma.node.findUnique({ where: { id: nodeId } });
    const expected = Buffer.from(node?.tokenHash || '');
    const actual = Buffer.from(this.hashToken(token));
    if (!node || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new ForbiddenException('Invalid node token');
    }
    return node;
  }

  async register(dto: RegisterNodeDto, token: string) {
    const node = await this.verifyNodeToken(dto.nodeId, token);
    // Агент не может быть установлен на хост, где сама панель: защита и для
    // существующих записей, созданных до внедрения guard.
    if (dto.address) await assertNotPanelHost(dto.address, 'address');
    return this.prisma.node.update({
      where: { id: node.id },
      data: {
        status: NodeStatus.ONLINE,
        lastSeenAt: new Date(),
        lastError: null,
        xrayVersion: dto.xrayVersion || node.xrayVersion,
        ...(node.agentSecret ? {} : { agentSecret: encryptSecret(token) }),
        ...this.agentVersionData(dto.agentVersion, node.agentVersion),
        ...(dto.address ? { address: dto.address } : {}),
      },
      select: { id: true, name: true, status: true, lastSeenAt: true, agentVersion: true },
    });
  }

  // Отчёт агента — единственный источник его версии; обновляем отметку времени
  // только когда версия действительно изменилась.
  private agentVersionData(reported: string | undefined, stored: string | null) {
    const version = String(reported || '').trim();
    if (!version || version === stored) return {};
    return { agentVersion: version.slice(0, 64), agentUpdatedAt: new Date() };
  }

  async metrics(nodeId: string, dto: NodeMetricsDto, token: string) {
    const node = await this.verifyNodeToken(nodeId, token);
    const metric = await this.prisma.nodeMetric.create({
      data: {
        nodeId,
        cpu: dto.cpu || 0,
        ram: dto.ram || 0,
        disk: dto.disk || 0,
        trafficUp: BigInt(Math.round(dto.trafficUp || 0)),
        trafficDown: BigInt(Math.round(dto.trafficDown || 0)),
        connections: dto.connections || 0,
        xrayStatus: dto.xray || null,
      },
    });
    // The agent is alive, but if it rejected the config Xray is not serving
    // clients: show ERROR with the Xray message instead of ONLINE.
    const configError = dto.configError ? `Config rejected by Xray: ${dto.configError}`.slice(0, 2000) : null;
    await this.prisma.node.update({
      where: { id: nodeId },
      data: {
        status: configError ? NodeStatus.ERROR : NodeStatus.ONLINE,
        lastSeenAt: new Date(),
        lastError: configError,
        ...this.agentVersionData(dto.agentVersion, node.agentVersion),
      },
    });
    return metric;
  }

  async reportGeo(nodeId: string, dto: NodeGeoDto, token: string) {
    await this.verifyNodeToken(nodeId, token);
    return this.prisma.nodeGeo.upsert({
      where: { nodeId },
      create: {
        nodeId,
        ip: dto.ip,
        countryCode: dto.countryCode?.toUpperCase(),
        city: dto.city,
        asn: dto.asn,
        org: dto.org,
      },
      update: {
        ip: dto.ip,
        countryCode: dto.countryCode?.toUpperCase(),
        city: dto.city,
        asn: dto.asn,
        org: dto.org,
        checkedAt: new Date(),
      },
    });
  }

  async ipv6Addresses(id: string, actor: AuthUser) {
    const node = await this.findOne(id, actor);
    const health: any = await this.agentClient.health(node as any);
    const addresses: string[] = Array.isArray(health?.ipv6Addresses)
      ? health.ipv6Addresses.filter((value: unknown) => typeof value === 'string' && /^[0-9a-fA-F:]+$/.test(value))
      : [];
    await this.prisma.node.update({ where: { id }, data: { ipv6Addresses: addresses } });
    return { nodeId: id, addresses };
  }

  async checkIpv6(id: string, actor: AuthUser, address?: string) {
    const node = await this.findOne(id, actor);
    const addresses: string[] = Array.isArray((node as any).ipv6Addresses)
      ? (node as any).ipv6Addresses as string[]
      : [];
    const target = address || (node as any).ipv6Address || addresses[0];
    if (!target || !addresses.includes(target)) throw new BadRequestException('IPv6 address is not reported by the node');
    const ports = (node as any).inbounds
      ? (node as any).inbounds.filter((i: any) => i.enabled && ['tcp', 'ws', 'grpc', 'http'].includes(i.transport || 'tcp')).map((i: any) => i.port)
      : [];
    const results = await Promise.all(ports.slice(0, 8).map((port: number) =>
      new Promise<{ port: number; reachable: boolean }>((resolve) => {
        const socket = net.connect({ host: target, port, family: 6 });
        const done = (reachable: boolean) => { socket.destroy(); resolve({ port, reachable }); };
        socket.setTimeout(3000);
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
        socket.once('timeout', () => done(false));
      }),
    ));
    const reachable = results.some((result) => result.reachable);
    await this.prisma.node.update({
      where: { id },
      data: { ipv6VerifiedAt: reachable ? new Date() : null, ipv6LastError: reachable ? null : 'No IPv6 inbound port answered from the panel' },
    });
    return { nodeId: id, address: target, reachable, results };
  }

  async setClientIpv6(id: string, actor: AuthUser, dto: { enabled?: boolean }) {
    await this.findOne(id, actor);
    if (typeof dto?.enabled !== 'boolean') throw new BadRequestException('enabled must be a boolean');
    const updated = await this.prisma.node.update({
      where: { id },
      data: { clientIpv6Enabled: dto.enabled },
      select: { id: true, clientIpv6Enabled: true },
    });
    await this.configGenerator.createRevision(id);
    return updated;
  }

  async setIpv6(id: string, actor: AuthUser, dto: { enabled?: boolean; address?: string | null }) {
    const node = await this.findOne(id, actor);
    const addresses: string[] = Array.isArray((node as any).ipv6Addresses) ? (node as any).ipv6Addresses as string[] : [];
    if (dto.enabled) {
      const address = dto.address || (node as any).ipv6Address || addresses[0];
      if (!address || net.isIP(address) !== 6) throw new BadRequestException('A valid IPv6 address is required');
      if (addresses.length && !addresses.includes(address)) {
        throw new BadRequestException('IPv6 address is not reported by the node');
      }
    }
    return this.prisma.node.update({
      where: { id },
      data: {
        ipv6Enabled: Boolean(dto.enabled),
        ...(dto.enabled ? { ipv6Address: dto.address || (node as any).ipv6Address || addresses[0] || null } : { ipv6Address: null }),
      },
      select: { id: true, ipv6Enabled: true, ipv6Address: true, ipv6Addresses: true, ipv6VerifiedAt: true, ipv6LastError: true },
    });
  }

  async health(id: string, actor?: AuthUser) {
    const node = actor ? await this.findOne(id, actor) : await this.prisma.node.findUnique({ where: { id } });
    if (!node) throw new NotFoundException('Node not found');
    const metrics = ((node as any).metrics || []) as any[];
    const last = metrics[0] || null;
    const intervalSeconds = Number(process.env.NODE_METRIC_INTERVAL_SECONDS || 15);
    const uploadBps = last ? Math.round(Number(last.trafficUp) / intervalSeconds) : 0;
    const downloadBps = last ? Math.round(Number(last.trafficDown) / intervalSeconds) : 0;
    const since = new Date(Date.now() - 2 * 60 * 1000);
    const [ping, onlineRows, squads, rules] = await Promise.all([
      this.agentClient.ping(node as any),
      this.prisma.userTraffic.findMany({
        where: { nodeId: id, createdAt: { gte: since } },
        include: { user: { select: { id: true, email: true, status: true } } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      this.prisma.squad.findMany({
        where: { inboundLinks: { some: { inbound: { nodeId: id } } } },
        select: { id: true, name: true, _count: { select: { users: true } } },
        take: 50,
      }).catch(() => []),
      this.prisma.rule.findMany({
        where: { enabled: true, OR: [{ inboundId: null }, { inbound: { nodeId: id } }] },
        select: { id: true, name: true, type: true, enabled: true, inboundId: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }).catch(() => []),
    ]);
    const byUser = new Map<string, any>();
    for (const r of onlineRows as any[]) {
      if (!r.user) continue;
      const prev = byUser.get(r.userId);
      const up = BigInt(r.bytesUp || 0);
      const down = BigInt(r.bytesDown || 0);
      const ts = r.createdAt;
      if (!prev) byUser.set(r.userId, { userId: r.userId, email: r.user.email, status: r.user.status, up, down, last: ts });
      else { prev.up += up; prev.down += down; if (ts > prev.last) prev.last = ts; }
    }
    const windowSec = 120;
    const onlineUsers = Array.from(byUser.values()).map((u) => ({
      userId: u.userId,
      email: u.email,
      status: u.status,
      uploadBps: Math.round(Number(u.up) / windowSec),
      downloadBps: Math.round(Number(u.down) / windowSec),
      lastSeenAt: u.last,
    })).sort((a, b) => (b.downloadBps + b.uploadBps) - (a.downloadBps + a.uploadBps));

    const metricsHistory = metrics.slice(0, 30).reverse().map((m: any) => ({
      at: m.createdAt,
      cpu: Number(m.cpu || 0),
      ram: Number(m.ram || 0),
      disk: Number(m.disk || 0),
      uploadMbps: Number((Number(m.trafficUp) * 8 / intervalSeconds / 1_000_000).toFixed(3)),
      downloadMbps: Number((Number(m.trafficDown) * 8 / intervalSeconds / 1_000_000).toFixed(3)),
      connections: Number(m.connections || 0),
      xrayStatus: m.xrayStatus || 'unknown',
    }));

    return {
      nodeId: id,
      status: this.displayStatus(node),
      online: this.isOnline(node),
      reachability: (node as any).jumpNodeId ? 'jump' : 'direct',
      lastSeenAt: node.lastSeenAt,
      lastError: node.lastError,
      agent: {
        version: node.agentVersion || null,
        expectedVersion: APP_VERSION,
        outdated: isAgentOutdated(node.agentVersion),
        updateAvailable: isAgentUpdateAvailable(node.agentVersion),
      },
      xray: last?.xrayStatus || 'unknown',
      network: {
        uploadBps,
        downloadBps,
        uploadMbps: Number((uploadBps * 8 / 1_000_000).toFixed(3)),
        downloadMbps: Number((downloadBps * 8 / 1_000_000).toFixed(3)),
      },
      ping,
      latestMetric: last,
      metricsHistory,
      onlineUsers,
      squads: squads.map((s: any) => ({ id: s.id, name: s.name, members: s._count?.users ?? 0 })),
      rules: rules.map((r: any) => ({ id: r.id, name: r.name, type: r.type, enabled: r.enabled, inboundId: r.inboundId })),
    };
  }

  async stats(actor: AuthUser) {
    const where = this.tenantWhere(actor);
    const cutoff = new Date(Date.now() - OFFLINE_AFTER_MS);
    const [total, online, error] = await Promise.all([
      this.prisma.node.count({ where }),
      this.prisma.node.count({ where: { ...where, status: NodeStatus.ONLINE, lastSeenAt: { gte: cutoff } } }),
      this.prisma.node.count({ where: { ...where, status: NodeStatus.ERROR } }),
    ]);
    return { total, online, offline: Math.max(0, total - online - error), error };
  }

  async applyConfig(id: string, actor: AuthUser, revisionId?: string) {
    await this.findOne(id, actor);
    return this.configGenerator.applyRevision(id, revisionId);
  }

  async configAudit(id: string, actor: AuthUser) {
    const node = await this.findOne(id, actor);
    const { config } = await this.configGenerator.generateConfig(id);
    return { nodeId: id, warnings: this.configGenerator.auditConfig(config, { protectEntryIp: Boolean((node as any).protectEntryIp), trafficRole: (node as any).trafficRole || null, nodeAddress: String((node as any).address || '') }) };
  }

  async revisions(id: string, actor: AuthUser) {
    await this.findOne(id, actor);
    return this.configGenerator.listRevisions(id);
  }

  async rollback(id: string, revisionId: string, actor: AuthUser) {
    await this.findOne(id, actor);
    return this.configGenerator.rollback(id, revisionId);
  }

  async restart(id: string, actor: AuthUser) {
    const node = await this.findOne(id, actor);
    return this.agentClient.restart(node);
  }

  async agentConfig(id: string, token: string) {
    await this.verifyNodeToken(id, token);
    const revision = await this.prisma.configRevision.findFirst({
      where: { nodeId: id },
      orderBy: { version: 'desc' },
    });
    return revision ? { version: revision.version, config: JSON.parse(revision.content) } : { version: 0, config: null };
  }
}
