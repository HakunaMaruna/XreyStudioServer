// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, ForbiddenException, forwardRef, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { randomBytes } from 'crypto';
import { decryptSecret, encryptSecret } from '../../common/secret-crypto';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { nodeUsedPorts, pickFreePort } from '../../common/node-ports';
import { BALANCER_STRATEGIES, buildBalancers, BuiltBalancers, memberOutbound } from './balancer-builder';
import { AgentClientService } from '../config/agent-client.service';
import { ConfigGeneratorService } from '../config/config-generator.service';
import {
  BalancerMemberDto, BalancerNodeSelectionDto, CreateBalancerDto,
  ImportBalancerNodesDto, QuickBalancerDto, UpdateBalancerDto,
} from './dto/balancer.dto';
import { parseProxyLinks, ParsedMember } from './link-parser';
import { assertPublicHttpsUrl } from '../remote-assist/url-guard';

const MATCHERS = ['domain', 'ip', 'port', 'network', 'inboundTag', 'protocol', 'source', 'user'];

@Injectable()
export class BalancersService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => ConfigGeneratorService)) private readonly configGenerator: ConfigGeneratorService,
    @Inject(forwardRef(() => AgentClientService)) private readonly agentClient: AgentClientService,
  ) {}

  private tenantWhere(actor: AuthUser): Prisma.BalancerWhereInput {
    if (actor.role === Role.ADMIN) return {};
    return { organizationId: actor.organizationId || '__none__' };
  }

  private async findOwned(id: string, actor: AuthUser) {
    const row = await this.prisma.balancer.findFirst({ where: { id, ...this.tenantWhere(actor) }, include: { members: true } });
    if (!row) throw new NotFoundException('Balancer not found');
    return row;
  }

  private assertOrganization(dto: { organizationId?: string | null }, actor: AuthUser) {
    if (actor.role === Role.ADMIN) return;
    if (!actor.organizationId) throw new ForbiddenException('Organization is required to manage balancers');
    if (dto.organizationId !== undefined && dto.organizationId !== actor.organizationId) {
      throw new ForbiddenException('Cannot assign a balancer to another organization');
    }
  }

  private memberConfig(dto: BalancerMemberDto) {
    const settings: Record<string, unknown> = {};
    const streamSettings: Record<string, unknown> = {};
    if (dto.protocol !== 'freedom') {
      if (!dto.address) throw new BadRequestException('Member address is required');
      if (!dto.port) throw new BadRequestException('Member port is required');
      settings.address = dto.address;
      settings.port = dto.port;
    }
    switch (dto.protocol) {
      case 'vless':
        settings.clients = [{
          id: dto.uuid || '', email: `${dto.uuid || 'member'}@balancer.local`,
          ...(dto.flow ? { flow: dto.flow } : {}),
        }];
        settings.decryption = 'none';
        break;
      case 'vmess':
        settings.clients = [{ id: dto.uuid || '', alterId: 0 }];
        break;
      case 'trojan':
        settings.clients = [{ password: dto.password || '' }];
        break;
      case 'shadowsocks':
        settings.clients = [{ method: dto.method || 'aes-256-gcm', password: dto.password || '' }];
        break;
      case 'socks':
      case 'http':
        if (dto.password) settings.accounts = [{ user: dto.uuid || 'balancer', pass: dto.password }];
        break;
      default:
        break;
    }
    if (dto.security && dto.security !== 'none') streamSettings.security = dto.security;
    if (dto.transport && !['tcp', 'raw'].includes(dto.transport)) {
      streamSettings.network = dto.transport;
      if (dto.path) streamSettings.wsSettings = { path: dto.path };
    }
    if (dto.security === 'reality') {
      if (!dto.publicKey) throw new BadRequestException('REALITY member needs publicKey');
      streamSettings.realitySettings = {
        serverName: dto.sni || '',
        publicKey: dto.publicKey,
        shortId: dto.shortId || '',
        fingerprint: dto.fingerprint || 'chrome',
      };
    } else if (dto.sni) {
      streamSettings.tlsSettings = { serverName: dto.sni };
    }
    return { settings, ...(Object.keys(streamSettings).length ? { streamSettings } : {}) };
  }

  private validate(dto: {
    strategy?: string; probeUrl?: string; rule?: unknown; members?: BalancerMemberDto[];
    observatoryMode?: string; burstDestination?: string; burstIntervalSec?: number;
    burstSampling?: number; burstTimeoutSec?: number;
  }) {
    if (dto.strategy && !BALANCER_STRATEGIES.includes(dto.strategy as any)) {
      throw new BadRequestException('Unknown balancing strategy');
    }
    if (dto.probeUrl) {
      let url: URL;
      try { url = new URL(dto.probeUrl); } catch { throw new BadRequestException('Invalid probe URL'); }
      if (!['http:', 'https:'].includes(url.protocol)) throw new BadRequestException('Probe URL must use http or https');
    }
    if (dto.rule !== undefined && dto.rule !== null) {
      if (typeof dto.rule !== 'object' || Array.isArray(dto.rule)) {
        throw new BadRequestException('Rule must be an object');
      }
      const rule = dto.rule as Record<string, unknown>;
      // An empty object means "no rule yet": create() fills in a default so the
      // balancer is never silently dropped from the generated config.
      if (Object.keys(rule).length && !MATCHERS.some((key) => rule[key] !== undefined)) {
        throw new BadRequestException('Rule needs at least one matcher');
      }
    }
    if (dto.observatoryMode && !['observatory', 'burstObservatory'].includes(dto.observatoryMode)) {
      throw new BadRequestException('Unknown observatory mode');
    }
    if (dto.burstDestination) {
      let url: URL;
      try { url = new URL(dto.burstDestination); } catch { throw new BadRequestException('Invalid burst destination'); }
      if (!['http:', 'https:'].includes(url.protocol)) throw new BadRequestException('Burst destination must use http or https');
    }
    if (dto.burstIntervalSec !== undefined && (dto.burstIntervalSec < 10 || dto.burstIntervalSec > 3600)) {
      throw new BadRequestException('Burst interval must be between 10 and 3600 seconds');
    }
    if (dto.burstSampling !== undefined && (dto.burstSampling < 1 || dto.burstSampling > 50)) {
      throw new BadRequestException('Burst sampling must be between 1 and 50');
    }
    if (dto.burstTimeoutSec !== undefined && (dto.burstTimeoutSec < 1 || dto.burstTimeoutSec > 60)) {
      throw new BadRequestException('Burst timeout must be between 1 and 60 seconds');
    }
    if (dto.members !== undefined && dto.members.length < 1) {
      throw new BadRequestException('At least one member is required');
    }
    for (const member of dto.members || []) this.memberConfig(member);
  }

  list(actor: AuthUser) {
    return this.prisma.balancer.findMany({
      where: this.tenantWhere(actor),
      include: { members: { orderBy: { createdAt: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async get(id: string, actor: AuthUser) {
    const row = await this.findOwned(id, actor);
    return {
      ...row,
      members: row.members.map((member) => ({
        id: member.id,
        protocol: member.protocol,
        enabled: member.enabled,
        config: JSON.parse(decryptSecret(member.config)) as Record<string, unknown>,
      })),
    };
  }

  /** Inbounds already used as a balancer entry point — they can never be an exit. */
  private async entryInboundIds() {
    const rows = await this.prisma.balancer.findMany({ select: { inboundIds: true } });
    return new Set(rows.flatMap((row) => row.inboundIds || []));
  }

  /**
   * Every node the generated balancer fragments reach: the config is built per
   * organization, so an unassigned balancer reaches all nodes.
   */
  private async nodesForApply(organizationId: string | null, extraNodeIds: string[] = []) {
    const rows = await this.prisma.node.findMany({
      where: organizationId ? { organizationId } : {},
      select: { id: true },
    });
    return [...new Set([...rows.map((row) => row.id), ...extraNodeIds])];
  }

  /**
   * Pushes the regenerated config to the affected nodes. An offline node is
   * reported in applyErrors but never fails the request that changed the balancer.
   */
  private async applyBalancer(organizationId: string | null, extraNodeIds: string[] = []) {
    const applied: string[] = [];
    const applyErrors: string[] = [];
    for (const nodeId of await this.nodesForApply(organizationId, extraNodeIds)) {
      try {
        await this.configGenerator.applyRevision(nodeId);
        applied.push(nodeId);
      } catch (error: any) {
        applyErrors.push(`${nodeId}: ${error?.message || 'apply failed'}`);
      }
    }
    return { applied, applyErrors };
  }

  /**
   * Creates the client-facing entry inbound on a node: clients connect to it and
   * the balancer rule picks their traffic up by inboundTag. The port comes from
   * the agent-published list, because any other port is unreachable from outside.
   */
  private async createEntryInbounds(nodeIds: string[], actor: AuthUser) {
    const created: Array<{ id: string; nodeId: string; tag: string; port: number; nodeName: string; address: string }> = [];
    const errors: string[] = [];
    for (const nodeId of [...new Set(nodeIds)]) {
      try {
        const node = await this.prisma.node.findFirst({
          where: { id: nodeId, ...(actor.role === Role.ADMIN ? {} : { organizationId: actor.organizationId || null }) },
          select: { id: true, name: true, address: true },
        });
        if (!node) throw new BadRequestException(`Node ${nodeId} not found`);
        const owners = await nodeUsedPorts(this.prisma, node.id);
        const port = pickFreePort(new Set(owners.keys()));
        if (!port) throw new BadRequestException(`No free published port on node ${node.name}`);
        const inbound = await this.prisma.inbound.create({
          data: {
            tag: `bal-entry-${randomBytes(6).toString('hex')}`,
            nodeId: node.id,
            protocol: 'vless',
            transport: 'tcp',
            security: 'none',
            port,
            listen: '0.0.0.0',
            settings: {},
            enabled: true,
          },
          select: { id: true, tag: true, port: true },
        });
        created.push({
          id: inbound.id, nodeId: node.id, tag: inbound.tag, port: inbound.port,
          nodeName: node.name, address: node.address,
        });
      } catch (error: any) {
        errors.push(`${nodeId}: ${error?.message || 'entry inbound failed'}`);
      }
    }
    return { created, errors };
  }

  private async dropEntryInbounds(entry: Array<{ id: string }>) {
    if (!entry.length) return;
    await this.prisma.inbound.deleteMany({ where: { id: { in: entry.map((item) => item.id) } } }).catch(() => undefined);
  }

  /** Nodes/inbounds that can be used as balancer exits without manual credentials. */
  async nodeSources(actor: AuthUser) {
    const entryIds = await this.entryInboundIds();
    const nodes = await this.prisma.node.findMany({
      where: actor.role === Role.ADMIN ? {} : { organizationId: actor.organizationId || null },
      select: {
        id: true, name: true, address: true, status: true,
        inbounds: {
          where: { enabled: true, protocol: { in: ['vless', 'vmess', 'trojan', 'shadowsocks'] } },
          select: { id: true, tag: true, protocol: true, port: true, security: true, userId: true },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { name: 'asc' },
    });
    return nodes
      .map((node) => ({ ...node, inbounds: node.inbounds.filter((inbound) => !entryIds.has(inbound.id)) }))
      .filter((node) => node.inbounds.length > 0);
  }

  /** Ready member drafts for node/inbound selections; entry inbounds never qualify as exits. */
  private async buildNodeMembers(selections: BalancerNodeSelectionDto[], actor: AuthUser) {
    const entryIds = await this.entryInboundIds();
    const members: ParsedMember[] = [];
    for (const selection of selections) {
      const node = await this.prisma.node.findFirst({
        where: {
          id: selection.nodeId,
          ...(actor.role === Role.ADMIN ? {} : { organizationId: actor.organizationId || null }),
        },
        include: {
          inbounds: {
            where: {
              enabled: true,
              protocol: { in: ['vless', 'vmess', 'trojan', 'shadowsocks'] },
              ...(entryIds.size || selection.inboundId
                ? {
                    id: {
                      ...(selection.inboundId ? { equals: selection.inboundId } : {}),
                      ...(entryIds.size ? { notIn: [...entryIds] } : {}),
                    },
                  }
                : {}),
            },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });
      if (!node || !node.inbounds.length) {
        throw new BadRequestException(`Node ${selection.nodeId} has no suitable inbound`);
      }
      const inbound = node.inbounds[0];
      const settings = (inbound.settings || {}) as Record<string, any>;
      // A personal inbound already has its own client: reuse it, no new user.
      let credentialUser: { id: string; subscriptionToken: string };
      if (inbound.userId) {
        const owner = await this.prisma.user.findUnique({
          where: { id: inbound.userId }, select: { id: true, subscriptionToken: true },
        });
        if (!owner) throw new BadRequestException(`Inbound ${inbound.tag} has no owner`);
        credentialUser = owner;
      } else {
        const email = `balancer-${node.id}-${inbound.id}@xss.local`;
        let user = await this.prisma.user.findUnique({ where: { email } });
        if (!user) {
          user = await this.prisma.user.create({
            data: {
              email,
              passwordHash: randomBytes(32).toString('base64url'),
              role: 'USER', status: 'ACTIVE',
              organizationId: node.organizationId || null, deviceLimit: 0,
            },
          });
        }
        await this.prisma.inboundClient.upsert({
          where: { inboundId_userId: { inboundId: inbound.id, userId: user.id } },
          create: { inboundId: inbound.id, userId: user.id, enabled: true, comment: 'balancer' },
          update: { enabled: true },
        });
        credentialUser = user;
      }
      const security = ['tls', 'reality'].includes(inbound.security) ? inbound.security : 'none';
      members.push({
        name: `${node.name} / ${inbound.tag}`,
        protocol: inbound.protocol,
        address: node.address,
        port: inbound.port,
        ...(['vless', 'vmess'].includes(inbound.protocol)
          ? { uuid: credentialUser.id }
          : { password: credentialUser.subscriptionToken }),
        security,
        ...(security !== 'none' ? { sni: inbound.sni || settings.publicHost || '' } : {}),
        ...(security === 'reality'
          ? {
              publicKey: String(settings.realityPublicKey || ''),
              shortId: String((settings.realityShortIds || [''])[0] || ''),
              sni: String((settings.realityServerNames || [''])[0] || ''),
            }
          : {}),
        ...(inbound.flow ? { flow: inbound.flow } : {}),
        ...(inbound.transport && !['tcp', 'raw'].includes(inbound.transport) ? { transport: inbound.transport } : {}),
      });
    }
    return members;
  }

  /** Create a dedicated panel client for selected nodes and return ready member drafts. */
  async importNodeMembers(dto: ImportBalancerNodesDto, actor: AuthUser) {
    if (!Array.isArray(dto.selections) || !dto.selections.length) {
      throw new BadRequestException('Select at least one node');
    }
    const members = await this.buildNodeMembers(dto.selections, actor);
    const applied: string[] = [];
    const applyErrors: string[] = [];
    for (const nodeId of new Set(dto.selections.map((item) => item.nodeId))) {
      try {
        await this.configGenerator.applyRevision(nodeId);
        applied.push(nodeId);
      } catch (error: any) {
        applyErrors.push(`${nodeId}: ${error?.message || 'apply failed'}`);
      }
    }
    return { members, applied, applyErrors, needsApply: applyErrors.length > 0 };
  }

  /** Full probe: run the member outbound through Xray on one of our nodes. */
  async checkMembers(id: string, actor: AuthUser) {
    const row = await this.findOwned(id, actor);
    const probeNode = await this.prisma.node.findFirst({
      where: actor.role === Role.ADMIN ? {} : { organizationId: actor.organizationId || null },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true, name: true, address: true, agentUrl: true, agentSecret: true, jumpNodeId: true },
    });
    const url = row.probeUrl || 'https://www.google.com/generate_204';
    await assertPublicHttpsUrl(url, 'probeUrl').catch(() => {
      throw new BadRequestException('Balancer probeUrl must be a public HTTPS URL');
    });
    const net = await import('net');
    const results = await Promise.all(row.members.map(async (member) => {
      const parsed = JSON.parse(decryptSecret(member.config)) as Record<string, any>;
      if (!member.enabled) return { id: member.id, ok: false, error: 'member disabled' };
      const address = String(parsed.settings?.vnext?.[0]?.address || parsed.settings?.address || '');
      const port = Number(parsed.settings?.vnext?.[0]?.port || parsed.settings?.port || 0);
      const privateTarget = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|fc|fd|fe80)/i.test(address);
      if (privateTarget) return { id: member.id, address, port, ok: false, error: 'private address is not probeable' };
      if (!address || !port) return { id: member.id, ok: true, latencyMs: 0, note: 'freedom' };
      const outbound = memberOutbound(member.protocol, parsed);
      if (outbound && probeNode) {
        try {
          const result = await this.agentClient.probe(probeNode, { url, outbound, timeoutSec: 10 });
          return { id: member.id, ...result, via: probeNode.name };
        } catch (error: any) {
          return { id: member.id, ok: false, error: `agent probe failed: ${error?.message || 'unknown'}` };
        }
      }
      return new Promise<any>((resolve) => {
        const started = Date.now();
        const socket = net.connect({ host: address, port, timeout: 3000 }, () => {
          socket.end();
          resolve({ id: member.id, address, port, ok: true, latencyMs: Date.now() - started, note: 'tcp-only' });
        });
        socket.once('timeout', () => { socket.destroy(); resolve({ id: member.id, address, port, ok: false, error: 'timeout' }); });
        socket.once('error', (error: Error) => { socket.destroy(); resolve({ id: member.id, address, port, ok: false, error: error.message }); });
      });
    }));
    return results;
  }

  /** Import members from pasted proxy links or a subscription URL. */
  async parseSource(source: string): Promise<{ members: ParsedMember[]; source: 'links' | 'subscription' }> {
    const trimmed = String(source || '').trim();
    if (!trimmed) throw new BadRequestException('Source is required');
    if (/^(vless|vmess|trojan|ss):\/\//i.test(trimmed)) {
      return { members: parseProxyLinks(trimmed), source: 'links' };
    }
    let url: URL;
    try { url = new URL(trimmed); } catch { throw new BadRequestException('Provide proxy links or an https subscription URL'); }
    await assertPublicHttpsUrl(url.toString(), 'Subscription URL');
    let text: string;
    try {
      const response = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      text = await response.text();
    } catch (error: any) {
      throw new BadRequestException(`Could not load subscription: ${error?.message || 'network error'}`);
    }
    return { members: parseProxyLinks(text), source: 'subscription' };
  }

  /** Ready-to-use presets for the balancer form; values stay editable. */
  recipes() {
    return [
      {
        id: 'round-robin',
        name: 'Round Robin — two exits',
        description: 'Delivers connections evenly between two outbound nodes. No probing needed.',
        payload: {
          name: 'Round Robin test', strategy: 'roundRobin', enabled: true, fallbackTag: 'direct',
          observatoryMode: 'observatory', probeUrl: 'https://www.google.com/generate_204', probeIntervalSec: 30,
          rule: { type: 'field', domain: ['geosite:google'] },
          members: [
            { protocol: 'vless', address: 'exit-1.example.com', port: 443, uuid: '', security: 'reality', sni: 'exit-1.example.com', enabled: true },
            { protocol: 'vless', address: 'exit-2.example.com', port: 443, uuid: '', security: 'reality', sni: 'exit-2.example.com', enabled: true },
          ],
        },
      },
      {
        id: 'failover',
        name: 'Failover — primary + backup',
        description: 'Uses the first healthy outbound; switches to backup when probing fails.',
        payload: {
          name: 'Failover test', strategy: 'leastPing', enabled: true, fallbackTag: 'direct',
          observatoryMode: 'observatory', probeUrl: 'https://www.google.com/generate_204', probeIntervalSec: 30,
          rule: { type: 'field', network: 'tcp,udp' },
          members: [
            { protocol: 'vless', address: 'primary.example.com', port: 443, uuid: '', security: 'reality', sni: 'primary.example.com', enabled: true },
            { protocol: 'vless', address: 'backup.example.com', port: 443, uuid: '', security: 'reality', sni: 'backup.example.com', enabled: true },
          ],
        },
      },
      {
        id: 'least-load',
        name: 'Least Load — burst observatory',
        description: 'Chooses the least loaded outbound using short burst measurements.',
        payload: {
          name: 'Least Load test', strategy: 'leastLoad', enabled: true, fallbackTag: 'direct',
          observatoryMode: 'burstObservatory', burstDestination: 'https://www.cloudflare.com/cdn-cgi/trace',
          burstIntervalSec: 30, burstSampling: 3, burstTimeoutSec: 3,
          rule: { type: 'field', domain: ['geosite:category-ads-all'] },
          members: [
            { protocol: 'vless', address: 'node-a.example.com', port: 443, uuid: '', enabled: true },
            { protocol: 'vless', address: 'node-b.example.com', port: 443, uuid: '', enabled: true },
          ],
        },
      },
      {
        id: 'random',
        name: 'Random — simple test',
        description: 'Simplest preset: picks a random outbound, no observatory required.',
        payload: {
          name: 'Random test', strategy: 'random', enabled: true, fallbackTag: 'direct',
          observatoryMode: 'observatory', probeUrl: 'https://www.google.com/generate_204', probeIntervalSec: 30,
          rule: { type: 'field', ip: ['geoip:ru'] },
          members: [
            { protocol: 'freedom', enabled: true },
            { protocol: 'vless', address: 'exit.example.com', port: 443, uuid: '', security: 'reality', sni: 'exit.example.com', enabled: true },
          ],
        },
      },
    ];
  }

  async create(dto: CreateBalancerDto, actor: AuthUser) {
    this.assertOrganization(dto, actor);
    this.validate(dto);
    const entryNodeIds = dto.entryNodeIds || [];
    const entry = await this.createEntryInbounds(entryNodeIds, actor);
    if (entryNodeIds.length && !entry.created.length) {
      throw new BadRequestException(entry.errors[0] || 'Could not create the entry inbound');
    }
    // An empty rule would be dropped by normalizeRule() and the balancer would
    // silently route nothing, so fall back to "every connection".
    const rule = dto.rule && Object.keys(dto.rule).length ? dto.rule : { network: 'tcp,udp' };
    let row;
    try {
      row = await this.prisma.balancer.create({
        data: {
          name: dto.name,
          strategy: dto.strategy || 'roundRobin',
          enabled: dto.enabled ?? true,
          fallbackTag: dto.fallbackTag || 'direct',
          probeUrl: dto.probeUrl || 'https://www.google.com/generate_204',
          probeIntervalSec: dto.probeIntervalSec || 30,
          observatoryMode: dto.observatoryMode || 'observatory',
          burstDestination: dto.burstDestination || 'https://connectivitycheck.gstatic.com/generate_204',
          burstIntervalSec: dto.burstIntervalSec || 60,
          burstSampling: dto.burstSampling || 10,
          burstTimeoutSec: dto.burstTimeoutSec || 5,
          rule: rule as any,
          inboundIds: entry.created.map((item) => item.id),
          organizationId: dto.organizationId ?? actor.organizationId ?? null,
          members: {
            create: (dto.members || []).map((member) => ({
              protocol: member.protocol,
              config: encryptSecret(JSON.stringify(this.memberConfig(member))),
              enabled: member.enabled ?? true,
            })),
          },
        },
        include: { members: true },
      });
    } catch (error) {
      await this.dropEntryInbounds(entry.created);
      throw error;
    }
    const applied = await this.applyBalancer(row.organizationId, entry.created.map((item) => item.nodeId));
    return { ...row, entry: entry.created, entryErrors: entry.errors, ...applied };
  }

  /** Creates entry inbounds on the chosen nodes and members imported from them in one request. */
  async quick(dto: QuickBalancerDto, actor: AuthUser) {
    const nodeIds = [...new Set(dto.nodeIds || [])];
    if (!nodeIds.length) throw new BadRequestException('Select at least one node');
    const entryNodeIds = [...new Set(dto.entryNodeIds?.length ? dto.entryNodeIds : nodeIds)];
    // Members are built before the entry inbounds exist, so the fresh entry
    // ports can never be picked up as an exit.
    const members = await this.buildNodeMembers(nodeIds.map((nodeId) => ({ nodeId })), actor);
    if (!members.length) throw new BadRequestException('Selected nodes have no inbound to exit through');
    return this.create({
      name: dto.name,
      strategy: dto.strategy,
      enabled: true,
      entryNodeIds,
      members,
      rule: { network: 'tcp,udp' },
      organizationId: dto.organizationId,
    }, actor);
  }

  async update(id: string, dto: UpdateBalancerDto, actor: AuthUser) {
    const existing = await this.findOwned(id, actor);
    this.assertOrganization(dto, actor);
    this.validate(dto);

    const data: Prisma.BalancerUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.strategy !== undefined) data.strategy = dto.strategy;
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    if (dto.fallbackTag !== undefined) data.fallbackTag = dto.fallbackTag;
    if (dto.probeUrl !== undefined) data.probeUrl = dto.probeUrl;
    if (dto.probeIntervalSec !== undefined) data.probeIntervalSec = dto.probeIntervalSec;
    if (dto.observatoryMode !== undefined) data.observatoryMode = dto.observatoryMode;
    if (dto.burstDestination !== undefined) data.burstDestination = dto.burstDestination;
    if (dto.burstIntervalSec !== undefined) data.burstIntervalSec = dto.burstIntervalSec;
    if (dto.burstSampling !== undefined) data.burstSampling = dto.burstSampling;
    if (dto.burstTimeoutSec !== undefined) data.burstTimeoutSec = dto.burstTimeoutSec;
    if (dto.rule !== undefined) data.rule = (dto.rule || null) as any;
    if (dto.organizationId !== undefined) data.organization = dto.organizationId
      ? { connect: { id: dto.organizationId } }
      : { disconnect: true };

    if (dto.members !== undefined) {
      // Atomic replacement: a failed insert must not leave the balancer without members.
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.balancerMember.deleteMany({ where: { balancerId: id } });
        return tx.balancer.update({
          where: { id: existing.id },
          data: {
            ...data,
            members: {
              create: dto.members!.map((member) => ({
                protocol: member.protocol,
                config: encryptSecret(JSON.stringify(this.memberConfig(member))),
                enabled: member.enabled ?? true,
              })),
            },
          },
          include: { members: true },
        });
      });
      const applied = await this.applyBalancer(updated.organizationId, await this.nodesForApply(existing.organizationId));
      return { ...updated, ...applied };
    }

    const updated = await this.prisma.balancer.update({ where: { id: existing.id }, data, include: { members: true } });
    const applied = await this.applyBalancer(updated.organizationId, await this.nodesForApply(existing.organizationId));
    return { ...updated, ...applied };
  }

  async remove(id: string, actor: AuthUser) {
    const existing = await this.findOwned(id, actor);
    await this.prisma.balancer.delete({ where: { id } });
    // Entry inbounds stay: clients are already connected to them and they keep
    // working as plain direct inbounds once the balancer rule is gone.
    const applied = await this.applyBalancer(existing.organizationId);
    return { removed: true, ...applied };
  }

  /** Resolves the stored entry inbound ids to their tags (deleted inbounds are skipped). */
  private async entryTagsFor(rows: Array<{ inboundIds?: string[] }>) {
    const ids = [...new Set(rows.flatMap((row) => row.inboundIds || []))];
    if (!ids.length) return new Map<string, string>();
    const found = await this.prisma.inbound.findMany({ where: { id: { in: ids } }, select: { id: true, tag: true } });
    return new Map(found.map((row) => [row.id, row.tag]));
  }

  async buildForConfig(organizationId?: string | null): Promise<BuiltBalancers> {
    const rows = await this.prisma.balancer.findMany({
      where: {
        enabled: true,
        OR: organizationId
          ? [{ organizationId: null }, { organizationId }]
          : [{ organizationId: null }],
      },
      include: { members: true },
    });
    const active = await this.prisma.nodeQuarantine.findMany({
      where: { until: { gt: new Date() } },
      select: { address: true },
    });
    const tags = await this.entryTagsFor(rows);
    return buildBalancers(
      rows.map((row) => ({ ...row, entryTags: (row.inboundIds || []).map((id) => tags.get(id)).filter(Boolean) as string[] })),
      new Set(active.map((item) => item.address)),
    );
  }

  async preview(id: string, actor: AuthUser) {
    const row = await this.findOwned(id, actor);
    const active = await this.prisma.nodeQuarantine.findMany({
      where: { until: { gt: new Date() } },
      select: { address: true },
    });
    const tags = await this.entryTagsFor([row]);
    return buildBalancers(
      [{ ...row, enabled: true, entryTags: (row.inboundIds || []).map((itemId) => tags.get(itemId)).filter(Boolean) as string[] }],
      new Set(active.map((item) => item.address)),
    );
  }
}

