// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { wgKeyPair, wgPublicKey, wgPeerAddress } from '../../common/wireguard-key';
import { SubscriptionPageService } from '../subscription-page/subscription-page.service';
import { ChainsService } from '../chains/chains.service';
import { ExternalLinksService } from '../users/external-links.service';

@Injectable()
export class SubscriptionsService {
  constructor(
    private prisma: PrismaService,
    private page: SubscriptionPageService,
    private chains: ChainsService,
    private externalLinks: ExternalLinksService,
  ) {}

  private encodeBase64(value: string) {
    return Buffer.from(value).toString('base64').replace(/=+$/, '');
  }

  private buildLink(user: any, inbound: any) {
    const settings = (inbound.settings || {}) as any;
    const node = inbound.node;
    const host = settings.publicHost || node?.address || '127.0.0.1';
    const port = inbound.clientPort || inbound.port;
    const tag = encodeURIComponent(inbound.tag);
    const security = inbound.security || 'none';
    const transport = inbound.transport || 'tcp';
    const params = new URLSearchParams();
    params.set('type', transport === 'http' ? 'http' : transport);
    params.set('security', security);

    if (security === 'reality') {
      if (settings.realityPublicKey) params.set('pbk', settings.realityPublicKey);
      if (settings.realityShortIds?.[0] !== undefined) params.set('sid', settings.realityShortIds[0]);
      if (settings.realityServerNames?.[0]) params.set('sni', settings.realityServerNames[0]);
      params.set('fp', settings.realityFingerprint || 'chrome');
    }
    if (security === 'tls' && (settings.sni || settings.serverName)) {
      params.set('sni', settings.sni || settings.serverName);
    }
    if (transport === 'ws') {
      params.set('path', settings.wsPath || '/ws');
      if (settings.wsHeaders?.Host) params.set('host', settings.wsHeaders.Host);
    }
    if (transport === 'grpc') params.set('serviceName', settings.grpcServiceName || 'xss');
    if (transport === 'http') params.set('path', settings.httpPath || '/');
    if (transport === 'xhttp') {
      const xp = settings.xhttpSettings || {};
      params.set('path', xp.path || settings.httpPath || inbound.path || '/');
      const h = xp.host || settings.wsHeaders?.Host || settings.publicHost;
      if (h) params.set('host', h);
      // Default to packet-up so clients agree with the server-side default used
      // by the config generator when xhttpSettings is missing.
      params.set('mode', xp.mode || 'packet-up');
    }

    switch (inbound.protocol) {
      case 'vless':
        params.set('encryption', 'none');
        if (settings.flow) params.set('flow', settings.flow);
        return `vless://${user.id}@${host}:${port}?${params.toString()}#${tag}`;
      case 'trojan':
        return `trojan://${user.subscriptionToken}@${host}:${port}?${params.toString()}#${tag}`;
      case 'shadowsocks': {
        const method = settings.method || 'aes-256-gcm';
        const userInfo = this.encodeBase64(`${method}:${user.subscriptionToken}`);
        return `ss://${userInfo}@${host}:${port}#${tag}`;
      }
      case 'hysteria2': {
        const external = new URLSearchParams();
        if (settings.sni || settings.serverName) external.set('sni', settings.sni || settings.serverName);
        if (settings.obfs) external.set('obfs', settings.obfs);
        return `hysteria2://${encodeURIComponent(user.subscriptionToken)}@${host}:${port}?${external.toString()}#${tag}`;
      }
      case 'tuic': {
        const external = new URLSearchParams();
        if (settings.sni || settings.serverName) external.set('sni', settings.sni || settings.serverName);
        external.set('congestion_control', settings.congestionControl || 'cubic');
        return `tuic://${user.id}:${encodeURIComponent(user.subscriptionToken)}@${host}:${port}?${external.toString()}#${tag}`;
      }
      case 'wireguard': {
        const external = new URLSearchParams();
        external.set('privatekey', settings.privateKey || '');
        if (settings.peers?.[0]?.public_key) external.set('peerkey', settings.peers[0].public_key);
        return `wireguard://${host}:${port}?${external.toString()}#${tag}`;
      }
      case 'amneziawg': {
        const external = new URLSearchParams();
        // AmneziaWG share link carries client private key + server public key, not server private key.
        const { privateKey } = wgKeyPair(inbound.id, user.id, user.email);
        let serverPub = settings.publicKey || '';
        if (settings.privateKey) { try { serverPub = wgPublicKey(settings.privateKey); } catch { /* keep stored public key fallback */ } }
        external.set('privatekey', privateKey);
        if (serverPub) external.set('peerkey', serverPub);
        if (settings.presharedKey) external.set('presharedkey', settings.presharedKey);
        if (settings.amnezia) {
          for (const [k, v] of Object.entries(settings.amnezia)) external.set(k, String(v));
        }
        return `amnezia-wg://${host}:${port}?${external.toString()}#${tag}`;
      }
      case 'naive': {
        const authUser = (settings.authUser || '').toString();
        const authPass = (settings.authPass || '').toString();
        const creds = authUser ? `${encodeURIComponent(authUser)}:${encodeURIComponent(authPass)}@` : '';
        return `naive+https://${creds}${host}:${port}#${tag}`;
      }
      case 'anytls': {
        const external = new URLSearchParams();
        if (settings.sni || settings.serverName) external.set('sni', settings.sni || settings.serverName);
        return `anytls://${encodeURIComponent(user.subscriptionToken)}@${host}:${port}?${external.toString()}#${tag}`;
      }
      case 'socks':
      case 'http':
      case 'mixed': {
        const scheme = inbound.protocol === 'mixed' ? 'http' : inbound.protocol;
        const creds = this.encodeBase64(`${user.email}:${user.subscriptionToken}`);
        const external = new URLSearchParams();
        if (settings.sni) external.set('sni', settings.sni);
        return `${scheme}://${creds}@${host}:${port}?${external.toString()}#${tag}`;
      }
      case 'vmess': {
        const vmess = {
          v: '2',
          ps: inbound.tag,
          add: host,
          port: String(port),
          id: user.id,
          aid: '0',
          scy: 'auto',
          net: transport,
          type: 'none',
          host: settings.wsHeaders?.Host || settings.publicHost || '',
          path: settings.wsPath || settings.httpPath || '/',
          tls: security === 'tls' ? 'tls' : '',
          sni: settings.sni || settings.serverName || '',
        };
        return `vmess://${Buffer.from(JSON.stringify(vmess)).toString('base64')}`;
      }
      default:
        return null;
    }
  }

  async loadUser(token: string) {
    const user = await this.prisma.user.findUnique({
      where: { subscriptionToken: token },
      include: {
        organization: true,
        subscriptionTemplate: true,
        squad: { include: { subscriptionTemplate: true } },
        inbounds: {
          where: { enabled: true },
          include: { node: true },
        },
        inboundClients: {
          where: { enabled: true },
          include: { inbound: { include: { node: true } } },
        },
        devices: { select: { hwid: true, name: true, lastSeenAt: true } },
      },
    });
    if (!user) throw new NotFoundException('Subscription not found');
    return user;
  }

  private buildChainLink(user: any, server: { host: string; port: number; uuid: string; publicKey: string; shortId: string; sni: string; flow: string; name: string }) {
    const params = new URLSearchParams();
    params.set('type', 'tcp');
    params.set('security', 'reality');
    params.set('pbk', server.publicKey);
    params.set('sid', server.shortId);
    params.set('sni', server.sni);
    params.set('fp', 'chrome');
    params.set('encryption', 'none');
    if (server.flow) params.set('flow', server.flow);
    return `vless://${server.uuid}@${server.host}:${server.port}?${params.toString()}#${encodeURIComponent(server.name)}`;
  }

  private async effectiveTemplate(user: any) {
    const pick = (template: any) => template && template.enabled
      ? {
          title: template.title,
          description: template.description,
          accent: template.accent,
          instructions: template.instructions,
          footer: template.footer,
          pageSettings: template.pageSettings,
        }
      : null;
    if (user.subscriptionTemplate) {
      const own = pick(user.subscriptionTemplate);
      if (own) return own;
    }
    const squadTemplate = (user as any).squad?.subscriptionTemplate;
    if (squadTemplate) {
      const fromSquad = pick(squadTemplate);
      if (fromSquad) return fromSquad;
    }
    const fallback = await this.prisma.subscriptionTemplate.findFirst({
      where: {
        isDefault: true,
        enabled: true,
        OR: [{ organizationId: user.organizationId || null }, { organizationId: null }],
      },
      orderBy: [{ organizationId: 'desc' }, { createdAt: 'desc' }],
    });
    return pick(fallback);
  }

  async getStatus(token: string) {
    const user = await this.loadUser(token);
    const directIds = new Set(user.inbounds.map((i: any) => i.id));
    // Chain exit inbounds are only a transport target for the entry relay —
    // exposing them here would bypass the chain entirely.
    const isChainExit = (i: any) => Boolean((i?.settings as any)?.chainId);
    const allInbounds: any[] = [
      ...user.inbounds.filter((i: any) => !isChainExit(i)),
      ...(user.inboundClients || [])
        .map((c: any) => c.inbound)
        .filter((i: any) => i && i.enabled && !directIds.has(i.id) && !isChainExit(i)),
    ];
    const links = allInbounds
      .map((inbound) => {
        const link = this.buildLink(user, inbound);
        return link
          ? {
              id: inbound.id,
              tag: inbound.tag,
              protocol: inbound.protocol,
              transport: inbound.transport,
              security: inbound.security,
              node: inbound.node?.name || null,
              link,
            }
          : null;
      })
      .filter(Boolean);

    // Mistgate-style IPv6 entry: one extra server per supported inbound,
    // same credentials/SNI/keys, only the address changes.
    const ipv6Links: any[] = [];
    for (const link of links) {
      const inbound = allInbounds.find((item) => item.id === link.id);
      const node: any = inbound?.node;
      if (!node?.ipv6Enabled || !node.ipv6Address) continue;
      if (!['vless', 'hysteria2'].includes(link.protocol)) continue;
      try {
        const url = new URL(link.link);
        url.host = `[${node.ipv6Address}]:${url.port}`;
        const fragment = decodeURIComponent(url.hash.slice(1));
        url.hash = encodeURIComponent(`${fragment} · IPv6`);
        ipv6Links.push({ ...link, id: `${link.id}-ipv6`, tag: `${link.tag} · IPv6`, link: url.toString() });
      } catch { /* malformed link address */ }
    }

    // Extra IPv4 entries: same credentials/keys, only address changes.
    // Opt-in per node to avoid subscription bloat.
    const extraIpv4Links: any[] = [];
    for (const link of links) {
      const inbound: any = allInbounds.find((item) => item.id === link.id);
      const node: any = inbound?.node;
      const settings = (inbound?.settings || {}) as any;
      if (!node?.extraIpv4InSubscription) continue;
      if (settings.publicHost) continue;
      const extras = Array.isArray(node.extraIpv4Addresses) ? node.extraIpv4Addresses : [];
      if (!extras.length) continue;
      if (!['vless', 'trojan', 'shadowsocks', 'hysteria2'].includes(link.protocol)) continue;
      extras.forEach((ip: string, idx: number) => {
        const address = String(ip || '').trim();
        if (!address || address === node.address) return;
        try {
          const url = new URL(link.link);
          url.host = `${address}:${url.port || inbound.port}`;
          const fragment = decodeURIComponent(url.hash.slice(1));
          const suffix = extras.length > 1 ? ` · IPv4 ${idx + 1}` : ' · IPv4';
          url.hash = encodeURIComponent(`${fragment}${suffix}`);
          extraIpv4Links.push({ ...link, id: `${link.id}-ipv4-${idx}`, tag: `${link.tag}${suffix}`, link: url.toString() });
        } catch { /* malformed link address */ }
      });
    }
    // UDP-first: TSPU/operator DPI stalls TCP sessions on some destination
    // subnets while UDP keeps working. Hysteria2 therefore goes first in the
    // subscription; VLESS+Reality remains as a fallback.
    const priority: Record<string, number> = { hysteria2: 0, vless: 1 };
    const allLinks = [...links, ...ipv6Links, ...extraIpv4Links].sort(
      (a, b) => (priority[a.protocol] ?? 2) - (priority[b.protocol] ?? 2),
    );

    return {
      token,
      user: { id: user.id, email: user.email },
      status:
        user.trafficLimit > 0n && user.trafficUsed >= user.trafficLimit
          ? 'exceeded'
          : user.status !== 'ACTIVE'
            ? user.status === 'DISABLED'
              ? 'disabled'
              : 'expired'
            : user.expiresAt && user.expiresAt.getTime() <= Date.now()
              ? 'expired'
              : 'active',
      expiresAt: user.expiresAt,
      trafficUsed: Number(user.trafficUsed),
      trafficLimit: Number(user.trafficLimit),
      trafficRemaining: Math.max(0, Number(user.trafficLimit) - Number(user.trafficUsed)),
      branding: user.organization?.branding || null,
      template: await this.effectiveTemplate(user),
      nodes: Array.from(
        new Map(
          [
            ...user.inbounds,
            ...(user.inboundClients || []).map((c: any) => c.inbound),
          ]
            .filter((i: any) => i?.node && !(i.settings as any)?.chainId)
            .map((i: any) => [i.node!.id, { id: i.node!.id, name: i.node!.name, address: i.node!.address }]),
        ).values(),
      ),
      links: allLinks,
      chainServers: user.status === 'ACTIVE'
        ? await this.chains.subscriptionServers(user.id, user.organizationId || null, user.squadId || null)
        : [],
      deviceLimit: user.deviceLimit,
      deviceCount: (user as any).devices?.length ?? 0,
      deviceIds: ((user as any).devices || []).map((d: any) => d.hwid),
    };
  }

  async assertUsable(token: string) {
    const data = await this.getStatus(token);
    if (data.status !== 'active') throw new ForbiddenException(`Subscription is ${data.status}`);
    return data;
  }

  /** Headers consumed by VPN clients (INCY, v2rayNG, Clash, sing-box). */
  async subscriptionHeaders(token: string) {
    const data = await this.getStatus(token);
    const title = String(data.template?.title || 'XSS Subscription').slice(0, 25);
    const expire = data.expiresAt ? Math.floor(new Date(data.expiresAt).getTime() / 1000) : 0;
    return {
      'profile-title': `base64:${Buffer.from(title).toString('base64')}`,
      'subscription-userinfo': `upload=0;download=${data.trafficUsed};total=${data.trafficLimit};expire=${expire}`,
      'content-disposition': `attachment; filename="${token}.txt"`,
    };
  }

  /** Downloadable AmneziaWG/WireGuard .conf file for the user's first matching inbound. */
  async amneziaConfig(token: string) {
    const data = await this.assertUsable(token);
    const user: any = data.user;
    const full = await this.loadUser(token);
    const inbounds = [
      ...(full.inbounds || []),
      ...((full.inboundClients || []).map((c: any) => c.inbound).filter(Boolean)),
    ];
    const inbound = inbounds.find((i: any) => ['amneziawg', 'wireguard'].includes(i.protocol));
    if (!inbound) throw new NotFoundException('No AmneziaWG/WireGuard inbound is assigned to this user');
    const settings = (inbound.settings || {}) as any;
    const node = inbound.node;
    const host = settings.publicHost || node?.address || '127.0.0.1';
    const port = inbound.clientPort || inbound.port || 51820;
    const { privateKey } = wgKeyPair(inbound.id, user.id, user.email);
    let serverPub = settings.publicKey || '';
    if (settings.privateKey) { try { serverPub = wgPublicKey(settings.privateKey); } catch { /* keep stored public key fallback */ } }
    const amnezia = settings.amnezia || {};
    const peerUsers = await this.prisma.user.findMany({
      where: {
        status: 'ACTIVE',
        organizationId: inbound.organizationId || inbound.node?.organizationId || null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    }).catch(() => []);
    const peerUserIds = peerUsers.map((u: any) => u.id);
    if (!peerUserIds.includes(user.id)) peerUserIds.push(user.id);
    const peerAddress = wgPeerAddress(peerUserIds, user.id);
    const lines = [
      '# AmneziaWG / WireGuard config generated by XreyStudioServer',
      `# ${inbound.tag}`,
      '[Interface]',
      `PrivateKey = ${privateKey}`,
      `Address = ${peerAddress}/32`,
      'DNS = 1.1.1.1, 8.8.8.8',
      `MTU = ${settings.mtu || 1420}`,
    ];
    if (inbound.protocol === 'amneziawg') {
      for (const key of ['Jc', 'Jmin', 'Jmax', 'S1', 'S2', 'H1', 'H2', 'H3', 'H4']) {
        if (amnezia[key] !== undefined) lines.push(`${key} = ${amnezia[key]}`);
      }
    }
    lines.push('', '[Peer]');
    if (serverPub) lines.push(`PublicKey = ${serverPub}`);
    if (settings.presharedKey) lines.push(`PresharedKey = ${settings.presharedKey}`);
    lines.push(`Endpoint = ${host}:${port}`);
    lines.push('AllowedIPs = 0.0.0.0/0, ::/0');
    lines.push('PersistentKeepalive = 25');
    return lines.join('\n') + '\n';
  }

  async raw(token: string) {
    const data = await this.assertUsable(token);
    const direct = data.links.map((l: any) => l.link);
    const chains = (data.chainServers || []).map((server: any) =>
      this.buildChainLink(data.user, server));
    const external = await this.externalLinks.resolve(data.user.id);
    return [...direct, ...chains, ...external].join('\n');
  }

  async base64(token: string) {
    return Buffer.from(await this.raw(token)).toString('base64');
  }

  async json(token: string) {
    const data = await this.getStatus(token);
    const page = await this.page.publicPayload((data.template as any)?.pageSettings || null);
    if (data.status !== 'active') return { ...data, links: [], page };
    const external = await this.externalLinks.resolve(data.user.id);
    const externalLinks = external.map((link, index) => ({
      id: `external-${index}`,
      tag: `external-${index}`,
      protocol: link.split('://')[0],
      transport: 'tcp',
      security: null,
      node: null,
      link,
    }));
    return { ...data, links: [...data.links, ...externalLinks], page };
  }

  async preview() {
    const page = await this.page.publicPayload();
    return {
      status: 'active',
      expiresAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      trafficUsed: 12 * 1024 ** 3,
      trafficLimit: 50 * 1024 ** 3,
      nodes: [{ id: 'preview', name: 'Demo node', address: 'demo.example.com' }],
      links: [],
      page,
    };
  }

  private parseVmess(link: string): Record<string, any> {
    try {
      return JSON.parse(Buffer.from(link.replace(/^vmess:\/\//, ''), 'base64').toString('utf8'));
    } catch {
      return {};
    }
  }

  async clash(token: string) {
    const data = await this.assertUsable(token);
    const proxies = data.links
      .filter((l: any) =>
        ['vless', 'trojan', 'ss', 'vmess', 'hysteria2', 'tuic', 'wireguard', 'anytls'].includes(l.protocol),
      )
      .map((l: any) => {
        const name = l.tag.replace(/[:"']/g, '');
        if (l.protocol === 'vmess') {
          const c = this.parseVmess(l.link);
          return [
            `  - name: "${name}"`,
            '    type: vmess',
            `    server: ${c.add || ''}`,
            `    port: ${c.port || 443}`,
            `    uuid: ${c.id || ''}`,
            `    alterId: ${c.aid ?? 0}`,
            `    cipher: ${c.scy || 'auto'}`,
            `    network: ${c.net || 'tcp'}`,
            `    tls: ${c.tls === 'tls'}`,
            `    servername: ${c.sni || c.host || ''}`,
            '    udp: true',
          ].join('\n');
        }
        if (l.protocol === 'vless') {
          const url = new URL(l.link);
          return [
            `  - name: "${name}"`,
            `    type: vless`,
            `    server: ${url.hostname}`,
            `    port: ${url.port}`,
            `    uuid: ${url.username}`,
            `    network: ${url.searchParams.get('type') || 'tcp'}`,
            `    tls: ${url.searchParams.get('security') === 'tls'}`,
            `    servername: ${url.searchParams.get('sni') || ''}`,
            `    reality-opts:`,
            `      public-key: ${url.searchParams.get('pbk') || ''}`,
            `      short-id: ${url.searchParams.get('sid') || ''}`,
            `    client-fingerprint: ${url.searchParams.get('fp') || 'chrome'}`,
          ].join('\n');
        }
        if (l.protocol === 'trojan') {
          const url = new URL(l.link);
          return [
            `  - name: "${name}"`,
            `    type: trojan`,
            `    server: ${url.hostname}`,
            `    port: ${url.port}`,
            `    password: ${url.password || url.username}`,
            `    sni: ${url.searchParams.get('sni') || ''}`,
          ].join('\n');
        }
        if (l.protocol === 'hysteria2') {
          const url = new URL(l.link);
          return [
            `  - name: "${name}"`,
            '    type: hysteria2',
            `    server: ${url.hostname}`,
            `    port: ${url.port}`,
            `    password: ${decodeURIComponent(url.username)}`,
            `    sni: ${url.searchParams.get('sni') || ''}`,
            '    skip-cert-verify: true',
          ].join('\n');
        }
        if (l.protocol === 'tuic') {
          const url = new URL(l.link);
          return [
            `  - name: "${name}"`,
            '    type: tuic',
            `    server: ${url.hostname}`,
            `    port: ${url.port}`,
            `    uuid: ${url.username}`,
            `    token: ${decodeURIComponent(url.password)}`,
            `    sni: ${url.searchParams.get('sni') || ''}`,
            '    skip-cert-verify: true',
          ].join('\n');
        }
        if (l.protocol === 'wireguard') {
          const url = new URL(l.link);
          return [
            `  - name: "${name}"`,
            '    type: wireguard',
            `    server: ${url.hostname}`,
            `    port: ${url.port}`,
            `    private-key: ${url.searchParams.get('privatekey') || ''}`,
            `    public-key: ${url.searchParams.get('peerkey') || ''}`,
            '    allowed-ips: ["0.0.0.0/0", "::/0"]',
          ].join('\n');
        }
        return `  - name: "${name}"\n    type: ${l.protocol}`;
      });
    return [
      'mixed-port: 7890',
      'allow-lan: false',
      'mode: rule',
      'log-level: warning',
      'proxies:',
      ...(proxies.length ? proxies : ['  []']),
      'proxy-groups:',
      '  - name: PROXY',
      '    type: select',
      '    proxies:',
      ...data.links.map((l: any) => `      - "${l.tag.replace(/[:"']/g, '')}"`),
      'rules:',
      '  - MATCH,PROXY',
    ].join('\n');
  }

  async singbox(token: string) {
    const data = await this.assertUsable(token);
    const outbounds = data.links.map((l: any) => {
      const url = new URL(l.link);
      if (l.protocol === 'vmess') {
        const c = this.parseVmess(l.link);
        return {
          type: 'vmess',
          tag: l.tag,
          server: c.add || '',
          server_port: Number(c.port || 443),
          uuid: c.id || '',
          security: c.scy || 'auto',
          alter_id: Number(c.aid || 0),
          tls: { enabled: c.tls === 'tls', server_name: c.sni || c.host || undefined },
          transport: {
            type: c.net || 'tcp',
            path: c.path || undefined,
            headers: c.host ? { Host: c.host } : undefined,
          },
        };
      }
      if (l.protocol === 'vless') {
        return {
          type: 'vless',
          tag: l.tag,
          server: url.hostname,
          server_port: Number(url.port),
          uuid: url.username,
          flow: url.searchParams.get('flow') || undefined,
          tls: {
            enabled: url.searchParams.get('security') !== 'none',
            server_name: url.searchParams.get('sni') || undefined,
            reality: {
              enabled: url.searchParams.get('security') === 'reality',
              public_key: url.searchParams.get('pbk') || undefined,
              short_id: url.searchParams.get('sid') || undefined,
            },
          },
          transport: {
            type: url.searchParams.get('type') || 'tcp',
            path: url.searchParams.get('path') || undefined,
          },
        };
      }
      if (l.protocol === 'trojan') {
        return {
          type: 'trojan',
          tag: l.tag,
          server: url.hostname,
          server_port: Number(url.port),
          password: url.password || url.username,
          tls: { enabled: true, server_name: url.searchParams.get('sni') || undefined },
        };
      }
      if (l.protocol === 'hysteria2') {
        const url = new URL(l.link);
        return {
          type: 'hysteria2',
          tag: l.tag,
          server: url.hostname,
          server_port: Number(url.port),
          password: decodeURIComponent(url.username),
          tls: { enabled: true, server_name: url.searchParams.get('sni') || undefined },
          ...(url.searchParams.get('obfs')
            ? { obfs: { type: 'salamander', password: url.searchParams.get('obfs') } }
            : {}),
        };
      }
      if (l.protocol === 'tuic') {
        const url = new URL(l.link);
        return {
          type: 'tuic',
          tag: l.tag,
          server: url.hostname,
          server_port: Number(url.port),
          uuid: url.username,
          token: decodeURIComponent(url.password),
          congestion_control: url.searchParams.get('congestion_control') || 'cubic',
          tls: { enabled: true, server_name: url.searchParams.get('sni') || undefined },
        };
      }
      if (l.protocol === 'wireguard') {
        const url = new URL(l.link);
        return {
          type: 'wireguard',
          tag: l.tag,
          server: url.hostname,
          server_port: Number(url.port),
          private_key: url.searchParams.get('privatekey') || '',
          peer_public_key: url.searchParams.get('peerkey') || '',
          local_address: ['10.0.0.2/32'],
        };
      }
      return { type: l.protocol, tag: l.tag };
    });
    return {
      log: { level: 'warn' },
      outbounds: [{ type: 'direct', tag: 'direct' }, ...outbounds],
      route: { final: outbounds[0]?.tag || 'direct' },
    };
  }
}
