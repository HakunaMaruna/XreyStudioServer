// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, forwardRef, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { NotificationEvent } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AgentClientService } from './agent-client.service';
import { BalancersService } from '../balancers/balancers.service';
import { wgKeyPair } from '../../common/wireguard-key';
import { DnsProfilesService } from '../dns-profiles/dns-profiles.service';

const EXTERNAL_PROTOCOLS = ['hysteria2', 'tuic', 'wireguard', 'anytls'];
// AmneziaWG is a standalone daemon sidecar, not Xray or sing-box.
const DAEMON_PROTOCOLS = ['amneziawg', 'naive'];

@Injectable()
export class ConfigGeneratorService {
  private readonly logger = new Logger(ConfigGeneratorService.name);

  constructor(
    private prisma: PrismaService,
    private agentClient: AgentClientService,
    private notifications: NotificationsService,
    @Inject(forwardRef(() => BalancersService)) private balancers: BalancersService,
    private dnsProfiles: DnsProfilesService,
  ) {}

  private userSpeedLevel(user: { speedLimitUpMbps?: number; speedLimitDownMbps?: number; speedLimitExpiresAt?: Date | null }) {
    const up = Math.max(0, Number(user.speedLimitUpMbps || 0));
    const down = Math.max(0, Number(user.speedLimitDownMbps || 0));
    const exp = user.speedLimitExpiresAt ? new Date(user.speedLimitExpiresAt).getTime() : 0;
    if ((up <= 0 && down <= 0) || (exp > 0 && exp < Date.now())) return null;
    // Deterministic level id per (up,down) combo; avoid 0 (default).
    return { level: 100000 + up * 1000 + down, up, down };
  }

  private clientFor(user: { id: string; email: string; subscriptionToken: string; speedLimitUpMbps?: number; speedLimitDownMbps?: number; speedLimitExpiresAt?: Date | null }, inbound: any) {
    const settings = (inbound.settings || {}) as any;
    const speed = this.userSpeedLevel(user);
    const base: any = (() => {
      switch (inbound.protocol) {
        case 'vless':
          return { id: user.id, email: user.email, flow: inbound.flow || settings.flow || '' };
        case 'vmess':
          return { id: user.id, email: user.email, alterId: 0 };
        case 'trojan':
          return { password: user.subscriptionToken, email: user.email };
        case 'shadowsocks':
          return { password: user.subscriptionToken, email: user.email, method: settings.method || 'aes-256-gcm' };
        default:
          return { email: user.email };
      }
    })();
    if (speed) base.level = speed.level;
    return base;
  }

  private buildStream(inbound: any) {
    const settings = (inbound.settings || {}) as any;
    const stream: any = {
      network: inbound.transport || 'tcp',
      security: (settings.originSecurity as string) || inbound.security || 'none',
    };
    if (inbound.transport === 'ws' || inbound.transport === 'xhttp') {
      stream.wsSettings = { path: inbound.path || settings.wsPath || '/ws', headers: { Host: inbound.sni || '', ...(settings.wsHeaders || {}) } };
    }
    if (inbound.transport === 'grpc') {
      stream.grpcSettings = { serviceName: inbound.serviceName || settings.grpcServiceName || 'xss' };
    }
    if (inbound.transport === 'http' || inbound.transport === 'h2' || inbound.transport === 'httpupgrade' || inbound.transport === 'xhttp') {
      stream.network = inbound.transport === 'xhttp' ? 'xhttp' : 'http';
      stream.httpSettings = { path: inbound.path || settings.httpPath || '/', host: inbound.sni ? [inbound.sni] : settings.httpHost || [] };
    }
    if (inbound.transport === 'xhttp') {
      // xhttp transport requires xhttpSettings; fall back to sane defaults so
      // inbounds created without explicit xhttp settings (e.g. via recipes or
      // manually) keep working instead of silently failing the REALITY/xhttp
      // handshake. Mirrors the defaults used by the subscription link builder.
      stream.xhttpSettings = settings.xhttpSettings || {
        path: inbound.path || settings.wsPath || settings.httpPath || '/',
        host: settings.wsHeaders?.Host || settings.publicHost || inbound.sni || '',
        mode: 'packet-up',
      };
    }
    if (inbound.transport === 'quic') {
      stream.quicSettings = {
        security: settings.quicSecurity || 'none',
        key: settings.quicKey || '',
        header: { type: settings.quicHeader || 'none' },
      };
    }
    if (inbound.security === 'tls') {
      stream.tlsSettings = {
        serverName: inbound.sni || settings.serverName || settings.sni || '',
        certificates: settings.certificates || undefined,
        // Xray fallbacks require ALPN http/1.1 on the inbound TLS settings.
        alpn: settings.alpn || (settings.fallbackDest ? ['http/1.1'] : ['h2', 'http/1.1']),
      };
    }
    if (inbound.security === 'reality') {
      stream.realitySettings = {
        show: false,
        dest: settings.realityDest || 'www.microsoft.com:443',
        serverNames: settings.realityServerNames || ['www.microsoft.com'],
        privateKey: settings.realityPrivateKey || '',
        shortIds: settings.realityShortIds || [''],
        spiderX: settings.spiderX || '/',
      };
    }
    return stream;
  }

  /** WireGuard peers derived from users, so downloadable .conf files work. */
  private wgPeers(inbound: any, users: any[]) {
    return users.map((u: any) => ({
      public_key: wgKeyPair(inbound.id, u.id, u.email).publicKey,
      allowed_ips: ['0.0.0.0/0', '::/0'],
    }));
  }

  /** NaiveProxy Caddyfile for the caddy-naive forward_proxy sidecar. */
  private buildNaive(inbounds: any[], users: any[]): { caddyfile: string } | null {
    const inbound = inbounds.find((i) => i.protocol === 'naive' && i.enabled);
    if (!inbound) return null;
    const settings = (inbound.settings || {}) as any;
    const port = inbound.port || 443;
    const listen = inbound.listen || settings.listen || `:${port}`;
    const listenAddr = String(listen).includes(':') ? listen : `:${port}`;
    const lines = [
      '{',
      '    admin off',
      '    order forward_proxy before reverse_proxy',
      '}',
      `${listenAddr} {`,
    ];
    const cert = settings.certPath || settings.tlsCertificate || '';
    const key = settings.keyPath || settings.tlsKey || '';
    if (cert && key) lines.push(`    tls ${cert} ${key}`);
    else lines.push('    tls internal');
    lines.push('    forward_proxy {');
    const active = inbound.userId ? users.filter((u: any) => u.id === inbound.userId) : users;
    if (settings.authUser) {
      lines.push(`        basic_auth ${settings.authUser} ${settings.authPass || ''}`);
    } else if (active.length) {
      for (const u of active) {
        lines.push(`        basic_auth ${u.email} ${u.subscriptionToken}`);
      }
    }
    lines.push('        hide_ip');
    lines.push('        hide_via');
    if (settings.probeResistance !== false) lines.push('        probe_resistance');
    lines.push('    }', '}');
    return { caddyfile: lines.join('\n') + '\n' };
  }

  /** Server-side AmneziaWG config (.conf, wg-quick format) for the userspace sidecar. */
  private buildAmnezia(inbounds: any[], users: any[]): { content: string } | null {
    const inbound = inbounds.find((i) => i.protocol === 'amneziawg' && i.enabled);
    if (!inbound) return null;
    const settings = (inbound.settings || {}) as any;
    const port = inbound.port || 51820;
    const privateKey = settings.privateKey || '';
    const amnezia = settings.amnezia || { Jc: 4, Jmin: 50, Jmax: 1000, S1: 0, S2: 0, H1: 1, H2: 2, H3: 3, H4: 4 };
    const lines = ['# AmneziaWG server config generated by XreyStudioServer', `[Interface]`, `PrivateKey = ${privateKey}`, `ListenPort = ${port}`, `Address = 10.7.0.1/24`];
    for (const key of ['Jc', 'Jmin', 'Jmax', 'S1', 'S2', 'H1', 'H2', 'H3', 'H4']) {
      if (amnezia[key] !== undefined) lines.push(`${key} = ${amnezia[key]}`);
    }
    const peerUserIds = users.map((u: any) => u.id).sort();
    const active = inbound.userId ? users.filter((u: any) => u.id === inbound.userId) : users;
    let idx = 2;
    for (const u of active) {
      const { publicKey } = wgKeyPair(inbound.id, u.id, u.email);
      const peerAddress = `10.7.0.${idx % 254}`;
      lines.push('', '[Peer]', `PublicKey = ${publicKey}`);
      if (settings.presharedKey) lines.push(`PresharedKey = ${settings.presharedKey}`);
      lines.push(`AllowedIPs = ${peerAddress}/32`);
      idx++;
    }
    // assign stable peer address by sorted position for server consistency
    void peerUserIds;
    return { content: lines.join('\n') + '\n' };
  }

  private userSpeedActive(user: any) {
    const up = Math.max(0, Number(user?.speedLimitUpMbps || 0));
    const down = Math.max(0, Number(user?.speedLimitDownMbps || 0));
    const exp = user?.speedLimitExpiresAt ? new Date(user.speedLimitExpiresAt).getTime() : 0;
    if ((up <= 0 && down <= 0) || (exp > 0 && exp < Date.now())) return null;
    return { up, down };
  }

  private buildSingbox(inbounds: any[], users: any[]) {
    return {
      log: { level: 'warn' },
      inbounds: inbounds.map((inbound) => {
        const settings = (inbound.settings || {}) as any;
        const selected = inbound.userId
          ? users.filter((u) => u.id === inbound.userId)
          : users;
        const base = {
          type: inbound.protocol,
          tag: inbound.tag,
          listen: settings.listen || '::',
          listen_port: inbound.port,
        };
        if (inbound.protocol === 'hysteria2') {
          return {
            ...base,
            users: selected.map((u) => {
              const s = this.userSpeedActive(u);
              return { name: u.email, password: u.subscriptionToken, ...(s?.down ? { down_mbps: s.down } : {}), ...(s?.up ? { up_mbps: s.up } : {}) };
            }),
            tls: {
              enabled: true,
              certificate_path: settings.certPath || '/etc/sing-box/cert.pem',
              key_path: settings.keyPath || '/etc/sing-box/key.pem',
            },
          };
        }
        if (inbound.protocol === 'tuic') {
          return {
            ...base,
            users: selected.map((u) => {
              const s = this.userSpeedActive(u);
              return { name: u.email, uuid: u.id, password: u.subscriptionToken, ...(s?.down ? { down_mbps: s.down } : {}), ...(s?.up ? { up_mbps: s.up } : {}) };
            }),
            congestion_control: settings.congestionControl || 'cubic',
            tls: {
              enabled: true,
              certificate_path: settings.certPath || '/etc/sing-box/cert.pem',
              key_path: settings.keyPath || '/etc/sing-box/key.pem',
            },
          };
        }
        if (inbound.protocol === 'anytls') {
          return {
            ...base,
            users: selected.map((u) => {
              const s = this.userSpeedActive(u);
              return { name: u.email, password: u.subscriptionToken, ...(s?.down ? { down_mbps: s.down } : {}), ...(s?.up ? { up_mbps: s.up } : {}) };
            }),
            tls: {
              enabled: true,
              certificate_path: settings.certPath || '/etc/sing-box/cert.pem',
              key_path: settings.keyPath || '/etc/sing-box/key.pem',
            },
          };
        }
        return {
          ...base,
          private_key: settings.privateKey || '',
          peers: [...(settings.peers || []), ...this.wgPeers(inbound, users)],
        };
      }),
      outbounds: [{ type: 'direct', tag: 'direct' }],
    };
  }

  async generateConfig(nodeId: string) {
    const node = await this.prisma.node.findUnique({
      where: { id: nodeId },
      include: {
        inbounds: {
          where: { enabled: true },
          include: {
            fallbacks: { include: { child: { select: { tag: true } } } },
            clients: true,
          },
        },
      },
    });
    if (!node) throw new NotFoundException('Node not found');

    const users = await this.prisma.user.findMany({
      where: {
        status: 'ACTIVE',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        // A node must only receive clients from its own tenant.
        organizationId: node.organizationId || null,
      },
      select: { id: true, email: true, subscriptionToken: true, trafficUsed: true, configProfileId: true, speedLimitUpMbps: true, speedLimitDownMbps: true, speedLimitExpiresAt: true },
      orderBy: { id: 'asc' },
    });
    const inboundTags = new Map<string, string>(
      node.inbounds.filter((i: any) => i.enabled).map((i: any) => [i.id, i.tag]),
    );
    const rules = await this.prisma.rule.findMany({
      where: {
        enabled: true,
        OR: [{ organizationId: null }, ...(node.organizationId ? [{ organizationId: node.organizationId }] : [])],
      },
    });

    const reverseTunnels = await this.prisma.reverseTunnel.findMany({
      where: {
        enabled: true,
        OR: [{ nodeId }, { portalInbound: { nodeId } }],
      },
      include: { portalInbound: true },
    });

    const reverseClientsByInbound = new Map<string, Record<string, unknown>[]>();
    const reverseInbounds: Record<string, unknown>[] = [];
    const reverseOutbounds: Record<string, unknown>[] = [];
    const reverseRules: Record<string, unknown>[] = [];

    for (const tunnel of reverseTunnels) {
      const short = tunnel.id.slice(0, 8);
      if (tunnel.nodeId === nodeId) {
        const inbound = tunnel.portalInbound;
        const settings = (inbound.settings || {}) as any;
        const streamSettings: Record<string, unknown> = { network: inbound.transport || 'tcp' };
        if (inbound.security === 'reality') {
          streamSettings.security = 'reality';
          // Клиентская REALITY-конфигурация: только outbound-поля.
          streamSettings.realitySettings = {
            serverName: (settings.realityServerNames || ['www.microsoft.com'])[0] || 'www.microsoft.com',
            fingerprint: 'chrome',
            password: settings.realityPublicKey || '',
            shortId: (settings.realityShortIds || [''])[0] || '',
            spiderX: '/',
          };
        } else if (inbound.security === 'tls') {
          streamSettings.security = 'tls';
          streamSettings.tlsSettings = { serverName: inbound.sni || settings.publicHost || '', alpn: ['h2', 'http/1.1'] };
        }
        reverseOutbounds.push({
          tag: `rev-${short}-bridge`,
          protocol: 'vless',
          settings: {
            address: settings.publicHost || inbound.sni || '',
            port: inbound.port,
            id: tunnel.bridgeUuid,
            encryption: 'none',
            flow: settings.flow || 'xtls-rprx-vision',
            reverse: { tag: `rev-${short}-in` },
          },
          streamSettings,
        });
        reverseOutbounds.push({
          tag: `rev-${short}-direct`,
          protocol: 'freedom',
          settings: {
            redirect: `${tunnel.internalAddress}:${tunnel.internalPort}`,
            finalRules: [{
              action: 'allow', network: 'tcp,udp',
              ip: [tunnel.internalAddress], port: String(tunnel.internalPort),
            }],
          },
        });
        reverseRules.push({ type: 'field', inboundTag: [`rev-${short}-in`], outboundTag: `rev-${short}-direct` });
        continue;
      }
      if (tunnel.portalInbound?.nodeId === nodeId) {
        const clients = reverseClientsByInbound.get(tunnel.portalInboundId) || [];
        clients.push({ id: tunnel.bridgeUuid, flow: ((tunnel.portalInbound.settings as any)?.flow) || 'xtls-rprx-vision', reverse: { tag: `rev-${short}-out` } });
        reverseClientsByInbound.set(tunnel.portalInboundId, clients);
        reverseInbounds.push({
          tag: `rev-${short}-portal`,
          listen: '0.0.0.0',
          port: tunnel.publicPort,
          protocol: 'dokodemo-door',
          settings: { address: tunnel.reverseDomain, port: tunnel.internalPort, network: 'tcp,udp' },
        });
        reverseRules.push({ type: 'field', inboundTag: [`rev-${short}-portal`], outboundTag: `rev-${short}-out` });
      }
    }

    const chainHops = await this.prisma.proxyChainHop.findMany({
      where: { nodeId, role: 'exit' },
      include: { chain: true },
    });
    const chainRules: Record<string, unknown>[] = [];
    for (const hop of chainHops) {
      const chain = hop.chain as any;
      if (chain?.status !== 'active' || chain.routingMode !== 'rules' || !Array.isArray(chain.routingRules)) continue;
      const tag = `chain-${chain.id.slice(0, 8)}-${hop.id.slice(0, 8)}`;
      for (const rule of chain.routingRules as Record<string, unknown>[]) {
        chainRules.push({ ...rule, inboundTag: [tag] });
      }
    }

    const externalInbounds = node.inbounds.filter((i) => EXTERNAL_PROTOCOLS.includes(i.protocol));
    const xrayInbounds = node.inbounds.filter((i) => !EXTERNAL_PROTOCOLS.includes(i.protocol) && !DAEMON_PROTOCOLS.includes(i.protocol));

    const inbounds = xrayInbounds.map((inbound) => {
      const settings = (inbound.settings || {}) as any;
      if (['socks', 'http', 'mixed', 'dokodemo-door'].includes(inbound.protocol)) {
        const selected = inbound.userId
          ? users.filter((u) => u.id === inbound.userId)
          : users;
        return {
          tag: inbound.tag,
          listen: inbound.listen || settings.listen || '0.0.0.0',
          port: inbound.port,
          protocol: inbound.protocol === 'http' ? 'http' : inbound.protocol === 'mixed' ? 'mixed' : inbound.protocol === 'dokodemo-door' ? 'dokodemo-door' : 'socks',
          settings: {
            ...settings,
            auth: 'password',
            accounts: selected.map((u) => ({ user: u.email, pass: u.subscriptionToken })),
            ...(inbound.protocol === 'mixed' ? { udp: true } : {}),
            ...(inbound.protocol === 'dokodemo-door' ? { address: settings.forwardAddress || '0.0.0.0', port: settings.forwardPort || inbound.port, network: 'tcp,udp' } : {}),
          },
          sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] },
        };
      }
      const selected = inbound.userId
        ? users.filter((u) => u.id === inbound.userId)
        : users;
      const limits = new Map((inbound.clients || []).map((c) => [c.userId, c]));
      const active = selected.filter((u) => {
        const limit = limits.get(u.id);
        if (!limit) return true;
        if (limit.enabled === false) return false;
        if (limit.expiresAt && new Date(limit.expiresAt).getTime() < Date.now()) return false;
        if (limit.trafficLimit > 0n && u.trafficUsed >= limit.trafficLimit) return false;
        return true;
      });
      const clients = active.map((u) => this.clientFor(u, inbound));
      const inboundSettings: any = {
        ...settings,
        clients: [...clients, ...(reverseClientsByInbound.get(inbound.id) || [])],
      };
      if (inbound.protocol === 'vless') inboundSettings.decryption = 'none';
      if (inbound.expiresAt && new Date(inbound.expiresAt).getTime() < Date.now()) inboundSettings.clients = [];
      if (inbound.protocol === 'shadowsocks') {
        inboundSettings.method = settings.method || 'aes-256-gcm';
        inboundSettings.network = 'tcp,udp';
      }
      return {
        tag: inbound.tag,
        listen: inbound.listen || settings.listen || '0.0.0.0',
        port: inbound.port,
        protocol: inbound.protocol,
        settings: inboundSettings,
        streamSettings: this.buildStream(inbound),
        sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] },
        // Xray FallbackObject entries can point at a port or a tagged inbound.
        // Wizard-created inbounds use a loopback decoy site (anti-DPI) by default.
        ...((settings.fallbackDest || (inbound.fallbacks || []).length)
          ? {
              fallback: [
                ...(settings.fallbackDest
                  ? [{
                      dest: Number(settings.fallbackDest),
                      alpn: settings.fallbackAlpn || 'http/1.1',
                      path: settings.fallbackPath || undefined,
                    }]
                  : []),
                ...(inbound.fallbacks || []).map((f) => ({
                  tag: f.child?.tag,
                  path: f.path || undefined,
                  alpn: f.alpn || undefined,
                  dest: f.dest || undefined,
                  xver: f.xver || undefined,
                })).filter((f) => f.tag),
              ],
              ...((inbound.fallbacks || []).length ? { allocate: { strategy: 'random' } } : {}),
            }
          : {}),
      };
    });

    // Routing profiles are curated presets stored in the database. Enabled profiles
    // for the node's organization are merged into the generated Xray config.
    const routingProfiles = await this.prisma.routingProfile.findMany({
      where: {
        enabled: true,
        OR: [{ organizationId: null }, ...(node.organizationId ? [{ organizationId: node.organizationId }] : [])],
      },
    });
    const nodeProfiles = routingProfiles.filter(
      (profile: any) => !profile.inboundId || inboundTags.has(profile.inboundId),
    );
    const profileRules: Record<string, unknown>[] = [];
    const profileDns: string[] = [];
    const profileOutbounds: Record<string, unknown>[] = [];
    for (const profile of nodeProfiles) {
      const payload = (profile.payload || {}) as {
        routingRules?: Record<string, unknown>[];
        dnsServers?: string[];
        outbounds?: Record<string, unknown>[];
      };
      if (Array.isArray(payload.routingRules)) {
        const tag = (profile as any).inboundId ? inboundTags.get((profile as any).inboundId) : null;
        profileRules.push(...(tag
          ? payload.routingRules.map((rule: Record<string, unknown>) => ({ ...rule, inboundTag: [tag] }))
          : payload.routingRules));
      }
      if (Array.isArray(payload.dnsServers)) profileDns.push(...payload.dnsServers);
      if (Array.isArray(payload.outbounds)) profileOutbounds.push(...payload.outbounds);
    }

    const [balancerConfig, dnsConfig] = await Promise.all([
      this.balancers.buildForConfig(node.organizationId || null),
      this.dnsProfiles.buildForConfig(node.organizationId || null),
    ]);

    const config: any = {
      log: { loglevel: 'warning' },
      dns: Array.isArray(dnsConfig.servers) && dnsConfig.servers.length
        ? { ...dnsConfig, servers: [...(dnsConfig.servers as unknown[]), ...profileDns.filter((entry) => !((dnsConfig.servers as unknown[]).includes(entry)))] }
        : { servers: [...new Set([...profileDns, '1.1.1.1', '8.8.8.8', 'localhost'])], queryStrategy: 'UseIP' },
      inbounds: [...inbounds, ...reverseInbounds],
      outbounds: [
        { tag: 'direct', protocol: 'freedom' },
        { tag: 'blocked', protocol: 'blackhole' },
        ...profileOutbounds,
        ...balancerConfig.outbounds,
        ...reverseOutbounds,
      ],
      routing: {
        // IPOnDemand resolves domains only when an IP-based rule is evaluated,
        // so geoip rules work correctly alongside domain rules and a catch-all.
        domainStrategy: 'IPOnDemand',
        balancers: balancerConfig.balancers.length ? balancerConfig.balancers : undefined,
        rules: [
          ...reverseRules,
          ...balancerConfig.rules,
          ...rules
            .filter((r: any) => !r.inboundId || inboundTags.has(r.inboundId))
            .map((r: any) => {
              const tag = r.inboundId ? inboundTags.get(r.inboundId) : null;
              return tag ? { ...(r.payload || {}), inboundTag: [tag] } : r.payload;
            }),
          ...profileRules,
          ...chainRules,
          // Protect Entry IP: avoid leaking user traffic from the entry node when
          // no explicit egress rule matched. Opt-in because it can break setups
          // that rely on direct egress from this node.
          { type: 'field', network: 'tcp,udp', outboundTag: node.protectEntryIp ? 'blocked' : 'direct' },
        ],
      },
      policy: {
        levels: (() => {
          const levels: Record<string, any> = {
            '0': {
              // Keep the client handshake window sane (4s) — a widened value
              // (60s) was applied to generated configs and caused client-side
              // connection checks to hang/timeout on affected nodes.
              handshake: 4,
              connIdle: 300,
              uplinkOnly: 2,
              downlinkOnly: 5,
              statsUserUplink: true,
              statsUserDownlink: true,
            },
          };
          for (const u of users) {
            const s = this.userSpeedLevel(u as any);
            if (!s) continue;
            levels[String(s.level)] = {
              handshake: 4,
              connIdle: 300,
              // Xray policy expects MB/s. UI stores Mbps.
              uplinkOnly: s.up > 0 ? +(s.up / 8).toFixed(3) : 0,
              downlinkOnly: s.down > 0 ? +(s.down / 8).toFixed(3) : 0,
              statsUserUplink: true,
              statsUserDownlink: true,
            };
          }
          return levels;
        })(),
      },
    };

    // Mistgate-style IPv6 exit control: when disabled, resolve only A records
    // and send any IPv6 destination to the blackhole so clients fall back to IPv4.
    if (node.clientIpv6Enabled === false) {
      config.dns = { ...(config.dns || { servers: [] }), queryStrategy: 'UseIPv4' };
      const rules: any[] = config.routing.rules || [];
      const directIndex = rules.findIndex((rule: any) => rule?.outboundTag === 'direct' && rule?.network === 'tcp,udp');
      const blockRule = { type: 'field', ip: ['::/0'], outboundTag: 'blocked' };
      if (directIndex >= 0) rules.splice(directIndex, 0, blockRule);
      else rules.unshift(blockRule);
      config.routing.rules = rules;
    }

    if (balancerConfig.observerSelectors.length) {
      config.observatory = {
        subjectSelector: [...new Set(balancerConfig.observerSelectors)],
        probeUrl: balancerConfig.probeUrl || 'https://www.google.com/generate_204',
        probeInterval: `${balancerConfig.probeIntervalSec || 30}s`,
        enableConcurrency: true,
      };
    }

    // Optional loopback API for per-user traffic statistics read by the agent.
    if (process.env.XRAY_STATS_ENABLED === 'true') {
      const apiPort = Number(process.env.XRAY_API_PORT || 8080);
      config.api = { tag: 'api', services: ['HandlerService', 'StatsService'] };
      // Xray only records per-user counters when the top-level stats object exists.
      config.stats = {};
      config.inbounds.unshift({
        tag: 'api-in',
        listen: '127.0.0.1',
        port: apiPort,
        protocol: 'dokodemo-door',
        settings: { address: '127.0.0.1', port: apiPort, network: 'tcp' },
      });
      config.routing.rules.unshift({ type: 'field', inboundTag: ['api-in'], outboundTag: 'api' });
    }

    // User config profiles can add routing rules, DNS servers and outbounds.
    const profileIds = new Set(users.map((u) => u.configProfileId).filter(Boolean));
    if (profileIds.size) {
      const profiles = await this.prisma.configProfile.findMany({
        where: { id: { in: Array.from(profileIds) as string[] }, enabled: true },
      });
      for (const profile of profiles) {
        const payload = (profile.payload || {}) as any;
        if (Array.isArray(payload.routingRules)) config.routing.rules.unshift(...payload.routingRules);
        if (Array.isArray(payload.dnsServers)) config.dns.servers.unshift(...payload.dnsServers);
        if (Array.isArray(payload.outbounds)) config.outbounds.unshift(...payload.outbounds);
      }
    }

    const amneziaInbounds = node.inbounds.filter((i) => i.protocol === 'amneziawg' && i.enabled);
    const amneziaConfig = amneziaInbounds.length ? this.buildAmnezia(amneziaInbounds, users) : null;
    const dualConfig: any = {
      xray: config,
      singbox: externalInbounds.length ? this.buildSingbox(externalInbounds, users) : null,
      amneziawg: amneziaConfig,
      naive: this.buildNaive(node.inbounds.filter((i) => i.protocol === 'naive' && i.enabled), users),
    };
    const needsDual = externalInbounds.length || amneziaInbounds.length
      || node.inbounds.some((i) => i.protocol === 'naive' && i.enabled);
    this.validateConfig(needsDual ? dualConfig : config);
    return { node, config: needsDual ? dualConfig : config };
  }

  validateConfig(config: any) {
    if (!config || typeof config !== 'object') throw new BadRequestException('Invalid config');
    if (config.xray || config.singbox) {
      if (config.xray) this.validateConfig(config.xray);
      if (config.singbox) {
        if (!Array.isArray(config.singbox.inbounds)) {
          throw new BadRequestException('singbox.inbounds must be an array');
        }
        if (!Array.isArray(config.singbox.outbounds)) {
          throw new BadRequestException('singbox.outbounds must be an array');
        }
      }
      return true;
    }
    if (!Array.isArray(config.inbounds)) throw new BadRequestException('inbounds must be an array');
    if (!Array.isArray(config.outbounds)) throw new BadRequestException('outbounds must be an array');
    const tags = new Set<string>();
    for (const inbound of config.inbounds) {
      if (!inbound.tag) throw new BadRequestException('Inbound tag is required');
      if (!inbound.port) throw new BadRequestException('Inbound port is required');
      if (!inbound.protocol) throw new BadRequestException('Inbound protocol is required');
      if (tags.has(inbound.tag)) throw new BadRequestException(`Duplicate tag: ${inbound.tag}`);
      tags.add(inbound.tag);
    }
    return true;
  }

  auditConfig(config: any, ctx?: { protectEntryIp?: boolean; trafficRole?: string | null; nodeAddress?: string }) {
    const warnings: Array<{ level: 'info' | 'warn' | 'critical'; code: string; message: string }> = [];
    const xray = config?.xray && typeof config.xray === 'object' ? config.xray : config;
    if (!xray || typeof xray !== 'object') return warnings;

    const routing = xray.routing || {};
    const rules = Array.isArray(routing.rules) ? routing.rules : [];
    const balancers = Array.isArray(routing.balancers) ? routing.balancers : [];
    const inbounds = Array.isArray(xray.inbounds) ? xray.inbounds : [];
    const outbounds = Array.isArray(xray.outbounds) ? xray.outbounds : [];
    const hasDirect = outbounds.some((o: any) => o?.tag === 'direct' && o?.protocol === 'freedom');
    const nodeAddr = String(ctx?.nodeAddress || '').toLowerCase().trim();

    if (routing.domainStrategy === 'IPIfNonMatch' && rules.some((r: any) => Array.isArray(r?.ip) && r.ip.length)) {
      warnings.push({ level: 'warn', code: 'routing.ipifnonmatch', message: 'domainStrategy=IPIfNonMatch может мешать geoip/IP-правилам при наличии catch-all; предпочтительнее IPOnDemand.' });
    }
    const noSniff = inbounds.filter((i: any) => i?.protocol && !['dokodemo-door'].includes(i.protocol) && !i?.sniffing?.enabled);
    if (noSniff.length) {
      warnings.push({ level: 'warn', code: 'sniffing.disabled', message: `Sniffing отключён на ${noSniff.length} inbound(s): domain-based routing может работать некорректно.` });
    }
    const sniffNoRouteOnly = inbounds.filter((i: any) => i?.sniffing?.enabled && i?.sniffing?.routeOnly !== true && Array.isArray(i?.sniffing?.destOverride) && i.sniffing.destOverride.length > 0);
    if (sniffNoRouteOnly.length) {
      warnings.push({ level: 'info', code: 'sniffing.route_only.off', message: `Sniffing включён без routeOnly на ${sniffNoRouteOnly.length} inbound(s). Если destination override не нужен, рассмотрите routeOnly=true.` });
    }
    const rawReality = inbounds.filter((i: any) => i?.protocol === 'vless' && i?.streamSettings?.security === 'reality' && (i?.streamSettings?.network || 'tcp') === 'tcp');
    if (rawReality.length) {
      warnings.push({ level: 'warn', code: 'transport.reality.tcp', message: `VLESS+REALITY поверх raw TCP на ${rawReality.length} inbound(s): статья рекомендует XHTTP для устойчивости к DPI.` });
    }
    const realityInbounds = inbounds.filter((i: any) => i?.protocol === 'vless' && i?.streamSettings?.security === 'reality');
    for (const inbound of realityInbounds) {
      const reality = inbound?.streamSettings?.realitySettings || {};
      const dest = String(reality.dest || '').toLowerCase().trim();
      const destHost = dest.replace(/^\[|\]$/g, '').split(':')[0];
      if (destHost && (destHost === '127.0.0.1' || destHost === 'localhost' || destHost === '::1' || (nodeAddr && destHost === nodeAddr))) {
        warnings.push({ level: 'info', code: 'reality.dest.self', message: `Inbound ${inbound?.tag || '?'}: REALITY dest указывает на локальный/self dest (${reality.dest}). Для self-steal это нормально при работающем локальном decoy/сайте; проверьте, что SNI и cert совпадают с dest.` });
      }
      if (!dest) {
        warnings.push({ level: 'warn', code: 'reality.dest.missing', message: `Inbound ${inbound?.tag || '?'}: REALITY dest не задан.` });
      }
      const serverNames = Array.isArray(reality.serverNames) ? reality.serverNames.map((s: any) => String(s).toLowerCase()) : [];
      if (nodeAddr && serverNames.includes(nodeAddr)) {
        warnings.push({ level: 'info', code: 'reality.sni.node_ip', message: `Inbound ${inbound?.tag || '?'}: serverNames содержит IP/адрес ноды; убедитесь, что SNI соответствует self-steal сайту.` });
      }
    }
    for (const b of balancers) {
      const fb = String(b?.fallbackTag || '');
      if (fb === 'direct' || fb === 'freedom') {
        warnings.push({ level: 'critical', code: 'balancer.fallback.direct', message: `Balancer ${b?.tag || '?'} использует fallbackTag=${fb}: при недоступности членов трафик может уйти с entry-ноды.` });
      }
    }
    const catchAllDirect = rules.find((r: any) => r?.outboundTag === 'direct' && r?.network === 'tcp,udp' && !r?.inboundTag && !r?.domain && !r?.ip && !r?.port && !r?.protocol && !r?.source && !r?.user);
    const catchAllBlocked = rules.find((r: any) => r?.outboundTag === 'blocked' && r?.network === 'tcp,udp' && !r?.inboundTag && !r?.domain && !r?.ip && !r?.port && !r?.protocol && !r?.source && !r?.user);
    if (catchAllDirect && hasDirect) {
      warnings.push({ level: 'info', code: 'routing.catchall.direct', message: 'Есть catch-all правило в direct/freedom. Для защиты entry IP рассмотрите отдельный egress/gateway или blackhole-fail-safe.' });
    } else if (catchAllBlocked) {
      const hasEgressRule = rules.some((r: any) => {
        const tag = String(r?.outboundTag || r?.balancerTag || '');
        return tag && !['blocked', 'direct', 'api'].includes(tag);
      }) || balancers.length > 0;
      warnings.push({
        level: hasEgressRule ? 'info' : 'warn',
        code: hasEgressRule ? 'routing.catchall.blocked' : 'routing.catchall.blocked.no_egress',
        message: hasEgressRule
          ? 'Включён fail-safe: catch-all трафик блокируется (Protect Entry IP). Убедитесь, что явные правила egress/WARP/gateway покрывают нужный трафик.'
          : 'Protect Entry IP включён, но явных egress/WARP/gateway правил не найдено: клиенты могут потерять доступ в интернет.',
      });
    }
    const ipv6Blocked = rules.some((r: any) => r?.outboundTag === 'blocked' && Array.isArray(r?.ip) && r.ip.includes('::/0'));
    if (!ipv6Blocked) {
      warnings.push({ level: 'info', code: 'ipv6.leak.possible', message: 'Нет явного правила блокировки IPv6 (::/0 -> blocked). Если IPv6 не настроен, возможна утечка/некорректный выход.' });
    }
    if (ctx?.trafficRole === 'entry' && catchAllDirect && !ctx?.protectEntryIp) {
      warnings.push({ level: 'warn', code: 'entry.role.unprotected', message: 'Нода помечена как Entry, но Protect Entry IP выключен и catch-all идёт в direct/freedom.' });
    }
    if (ctx?.trafficRole === 'mixed') {
      warnings.push({ level: 'warn', code: 'node.role.mixed', message: 'Нода помечена как Mixed: entry и exit на одной ноде повышают риск блокировки IP.' });
    }
    return warnings;
  }

  /**
   * Regenerate and push configs for nodes whose clients changed. A failed node
   * (offline, bad SSH, etc.) is reported but never breaks the binding request.
   */
  async refreshNodesForInbounds(inboundIds: string[]) {
    if (!inboundIds.length) return { applied: [] as string[], failed: [] as Array<{ nodeId: string; error: string }> };
    const inbounds = await this.prisma.inbound.findMany({
      where: { id: { in: [...new Set(inboundIds)] } },
      select: { nodeId: true },
    });
    const nodeIds = [...new Set(inbounds.map((row) => row.nodeId).filter(Boolean))] as string[];
    const applied: string[] = [];
    const failed: Array<{ nodeId: string; error: string }> = [];
    for (const nodeId of nodeIds) {
      try {
        await this.applyRevision(nodeId);
        applied.push(nodeId);
      } catch (error: any) {
        failed.push({ nodeId, error: String(error?.message || error).slice(0, 300) });
        this.logger.warn(`Config refresh failed for node ${nodeId}: ${error?.message || error}`);
      }
    }
    return { applied, failed };
  }

  async createRevision(nodeId: string) {
    const { config } = await this.generateConfig(nodeId);
    const last = await this.prisma.configRevision.findFirst({
      where: { nodeId },
      orderBy: { version: 'desc' },
    });
    return this.prisma.configRevision.create({
      data: {
        nodeId,
        version: (last?.version || 0) + 1,
        content: JSON.stringify(config, null, 2),
      },
    });
  }

  async applyRevision(nodeId: string, revisionId?: string) {
    const node = await this.prisma.node.findUnique({ where: { id: nodeId } });
    if (!node) throw new NotFoundException('Node not found');

    const revision = revisionId
      ? await this.prisma.configRevision.findFirst({ where: { id: revisionId, nodeId } })
      : await this.createRevision(nodeId);
    if (!revision) throw new NotFoundException('Revision not found');

    const content = JSON.parse(revision.content);
    this.validateConfig(content);
    const result: any = await this.agentClient.applyConfig(node, content, revision.version);
    if (result && result.applied === false && !result.skipped) {
      throw new BadRequestException(result.error || 'Agent rejected the configuration');
    }
    await this.prisma.$transaction([
      this.prisma.configRevision.updateMany({
        where: { nodeId },
        data: { applied: false },
      }),
      this.prisma.configRevision.update({
        where: { id: revision.id },
        data: { applied: true },
      }),
      this.prisma.node.update({
        where: { id: nodeId },
        data: { lastError: null },
      }),
    ]);
    void this.notifications.emit(
      NotificationEvent.CONFIG_APPLIED,
      {
        text: `🟢 Config revision <b>v${revision.version}</b> applied on <b>${node.name}</b>`,
        plainText: `Config revision v${revision.version} applied on ${node.name}`,
        subject: `XSS: config v${revision.version} applied`,
        webhook: {
          event: NotificationEvent.CONFIG_APPLIED,
          node: { id: node.id, name: node.name },
          revision: { id: revision.id, version: revision.version },
        },
      },
      node.organizationId,
    ).catch((e) => {
      this.logger.error(`Failed to emit CONFIG_APPLIED for ${node.id}`, e as Error);
    });
    return { applied: true, revisionId: revision.id, version: revision.version, agent: result, warnings: this.auditConfig(content, { protectEntryIp: Boolean((node as any).protectEntryIp), trafficRole: (node as any).trafficRole || null, nodeAddress: String((node as any).address || '') }) };
  }

  async listRevisions(nodeId: string) {
    return this.prisma.configRevision.findMany({
      where: { nodeId },
      orderBy: { version: 'desc' },
      take: 50,
      select: { id: true, version: true, applied: true, createdAt: true },
    });
  }

  async rollback(nodeId: string, revisionId: string) {
    return this.applyRevision(nodeId, revisionId);
  }
}
