// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { connect } from 'net';
import { createSocket } from 'dgram';
import * as tls from 'tls';
import { NotificationEvent } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationSettingsService } from '../notifications/notification-settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ClusterService } from '../../common/cluster.service';
import { ClusterLockService } from '../../common/cluster-lock.service';

const INTERVAL = Math.max(30, Number(process.env.HEALTH_CHECK_INTERVAL || 300)) * 1000;

@Injectable()
export class HealthChecksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HealthChecksService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly digestMs = Math.max(3_600_000, Number(process.env.NODE_DIGEST_INTERVAL_MS || 21_600_000));

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private settings: NotificationSettingsService,
    private cluster: ClusterService,
    private lock: ClusterLockService,
  ) {}

  onModuleInit() {
    if (!this.cluster.runsSchedulers()) return;
    this.timer = setInterval(() => this.lockedRun(), INTERVAL);
    this.timer.unref?.();
    setTimeout(() => this.lockedRun(), 5000).unref?.();
  }

  private lockedRun() {
    return this.lock.withLock('health-checks:run', INTERVAL, () => this.run());
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** TLS-eye probe for Reality inbounds: a browser-like handshake to the camouflage SNI. */
  private tlsProbe(host: string, port: number, servername: string, timeout = 3000): Promise<{ success: boolean; latencyMs?: number; bytes: number; error?: string }> {
    return new Promise((resolve) => {
      const start = Date.now();
      let bytes = 0;
      let done = false;
      const socket = tls.connect({ host, port, servername, rejectUnauthorized: false });
      const finish = (result: { success: boolean; latencyMs?: number; bytes: number; error?: string }) => {
        if (done) return;
        done = true;
        socket.destroy();
        resolve(result);
      };
      socket.setTimeout(timeout);
      socket.on('secureConnect', () => finish({ success: true, latencyMs: Date.now() - start, bytes }));
      socket.on('data', (chunk) => { bytes += chunk.length; });
      socket.on('timeout', () => finish({ success: false, bytes, error: 'tls-stall' }));
      socket.on('error', (error) => finish({ success: false, bytes, error: error.message }));
    });
  }

  private esc(value: unknown) {
    return String(value ?? '').replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char] || char));
  }

  private tgTime(ms: number) {
    return `<tg-time unix="${Math.floor(ms / 1000)}" format="t">${new Date(ms).toISOString()}</tg-time>`;
  }

  private probe(host: string, port: number, timeout = 3000): Promise<{ success: boolean; latencyMs?: number; bytes: number; error?: string }> {
    return new Promise((resolve) => {
      const start = Date.now();
      const socket = connect({ host, port });
      let done = false;
      const finish = (result: { success: boolean; latencyMs?: number; bytes: number; error?: string }) => {
        if (done) return;
        done = true;
        socket.destroy();
        resolve(result);
      };
      socket.setTimeout(timeout);
      socket.on('connect', () => finish({ success: true, latencyMs: Date.now() - start, bytes: 0 }));
      socket.on('timeout', () => finish({ success: false, error: 'timeout', bytes: 0 }));
      socket.on('error', (err) => finish({ success: false, error: err.message, bytes: 0 }));
    });
  }

  /** UDP probe for WireGuard-family inbounds. A TCP connect against a
   *  UDP-only listener always fails with ECONNREFUSED even when the tunnel
   *  is healthy, so these protocols must be checked with a datagram. */
  private udpProbe(host: string, port: number, timeout = 3000): Promise<{ success: boolean; latencyMs?: number; bytes: number; error?: string }> {
    return new Promise((resolve) => {
      const start = Date.now();
      const socket = createSocket('udp4');
      let done = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (result: { success: boolean; latencyMs?: number; bytes: number; error?: string }) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        try { socket.close(); } catch (error) { void error; }
        resolve(result);
      };
      socket.once('error', (error) => finish({ success: false, bytes: 0, error: error.message }));
      socket.send(Buffer.from([0]), port, host, (error) => {
        if (error) { finish({ success: false, bytes: 0, error: error.message }); return; }
        timer = setTimeout(() => finish({ success: true, latencyMs: Date.now() - start, bytes: 0 }), Math.min(timeout, 2000));
      });
    });
  }

  async run() {
    if (this.running) return;
    this.running = true;
    try {
      const inbounds = await this.prisma.inbound.findMany({
        where: { enabled: true },
        include: { node: true },
      });
      const results = [];
      const rows: Array<{ node: string; tag: string; status: string }> = [];
      const previous = new Map<string, boolean>();
      if (results.length === 0 && inbounds.length) {
        const recent = await this.prisma.healthCheck.findMany({
          where: { checkedAt: { gte: new Date(Date.now() - INTERVAL * 2) } },
          orderBy: { checkedAt: 'desc' },
        });
        for (const check of recent) {
          if (!previous.has(check.inboundId)) previous.set(check.inboundId, check.success);
        }
      }
      for (const inbound of inbounds) {
        if (!inbound.node) continue;
        // Проверяем только адрес самой ноды: `settings.publicHost` задаётся
        // тенантом и превращал фоновый пробер в SSRF/сканер портов.
        const host = inbound.node.address;
        const settings: any = inbound.settings;
        const realityNames: string[] = Array.isArray(settings?.realityServerNames) ? settings.realityServerNames : [];
        const sni = realityNames[0] || inbound.sni || undefined;
        const result = ['amneziawg', 'wireguard', 'wg'].includes(inbound.protocol)
          ? await this.udpProbe(host, inbound.port)
          : inbound.security === 'reality' && sni
            ? await this.tlsProbe(host, inbound.port, sni)
            : await this.probe(host, inbound.port);
        const last = previous.get(inbound.id);
        previous.set(inbound.id, result.success);
        if (last !== undefined && last !== result.success) {
          await this.notifyAvailability(inbound.node, inbound as any, result.success, result.error, result.latencyMs, result.bytes);
        }
        rows.push({
          node: String(inbound.node.name || inbound.nodeId).slice(0, 14),
          tag: inbound.tag.slice(0, 13),
          status: result.success
            ? `✅ ${result.latencyMs ?? 0}мс`
            : `🔴 ${String(result.error || 'FAIL').slice(0, 16)}`,
        });
        results.push({
          nodeId: inbound.nodeId!,
          inboundId: inbound.id,
          tag: inbound.tag,
          protocol: inbound.protocol,
          host,
          port: inbound.port,
          success: result.success,
          latencyMs: result.latencyMs ?? null,
          bytes: result.bytes ?? 0,
          error: result.error ?? null,
        });
      }
      if (results.length) await this.prisma.healthCheck.createMany({ data: results });
      this.logger.log(`Client-eye checks: ${results.filter((r) => r.success).length}/${results.length} passed`);
      const configuredDigest = await this.settings.value('NODE_DIGEST_INTERVAL_MS');
      const digestMs = configuredDigest === undefined || configuredDigest === ''
        ? this.digestMs
        : Math.max(0, Number(configuredDigest));
      if (digestMs <= 0) return;
      if (rows.length) {
        const now = Date.now();
        const okCount = results.filter((item) => item.success).length;
        const table = [
          'Узел           Inbound        Статус',
          '──────────────────────────────────',
          ...rows.slice(0, 30).map((row) =>
            `${this.esc(row.node).padEnd(15, ' ')}${this.esc(row.tag).padEnd(15, ' ')}${row.status}`),
        ].join('\n');
        const text = [
          `<b>🩺 ДОСТУПНОСТЬ НОД · ${okCount}/${results.length}</b>`,
          `<pre>${table}</pre>`,
          `<i>Проверка: ${this.tgTime(now)} · следующий дайджест: ${this.tgTime(now + digestMs)}</i>`,
        ].join('\n');
        await this.notifications.sendDigestOnce('node-availability', digestMs, () =>
          this.notifications.broadcast({ text, plainText: text, subject: 'XSS: node availability digest' }, 'telegram'))
          .catch((error) => this.logger.warn(`Node digest failed: ${error.message}`));
      }
    } catch (error: any) {
      this.logger.warn(`Client-eye checks failed: ${error.message}`);
    } finally {
      this.running = false;
    }
  }

  // Оператор видит только проверки узлов своей организации.
  private tenantWhere(actor?: { role: string; organizationId?: string | null }) {
    if (!actor || actor.role === 'ADMIN') return {};
    return { node: { organizationId: actor.organizationId || '__none__' } };
  }

  list(query: { nodeId?: string; limit?: string }, actor?: { role: string; organizationId?: string | null }) {
    const limit = Math.min(1000, Math.max(1, Number(query.limit) || 200));
    return this.prisma.healthCheck.findMany({
      where: { ...(query.nodeId ? { nodeId: query.nodeId } : {}), ...this.tenantWhere(actor) },
      include: { node: { select: { id: true, name: true } } },
      orderBy: { checkedAt: 'desc' },
      take: limit,
    });
  }

  latest(actor?: { role: string; organizationId?: string | null }) {
    return this.prisma.healthCheck.findMany({
      where: this.tenantWhere(actor),
      orderBy: { checkedAt: 'desc' },
      take: 500,
    });
  }

  private async notifyAvailability(
    node: { id: string; name: string; address: string; organizationId: string | null },
    inbound: { id: string; tag: string; protocol: string; port: number },
    success: boolean,
    error?: string | null,
    latencyMs?: number | null,
    bytes?: number,
  ) {
    const event = success ? NotificationEvent.NODE_ONLINE : NotificationEvent.NODE_OFFLINE;
    const check = success
      ? `TLS-eye ✅ · ${latencyMs ?? 0} мс · ${bytes ?? 0} Б`
      : `⛔ ${this.esc(error || 'FAIL')}`;
    const text = [
      `<b>${success ? '🟢 УЗЕЛ ДОСТУПЕН' : '🔴 УЗЕЛ НЕДОСТУПЕН'}</b>`,
      `<blockquote>${this.esc(node.name)} · <code>${this.esc(inbound.tag)}</code>`,
      `<code>${this.esc(node.address)}:${inbound.port}</code> · ${this.esc(inbound.protocol.toUpperCase())}`,
      `${check}</blockquote>`,
      `<b>Проверка:</b> TLS-eye / TCP handshake`,
      `<b>Время:</b> ${this.tgTime(Date.now())}`,
    ].join('\n');
    try {
      await this.notifications.emit(event, {
        text,
        plainText: text.replace(/<[^>]*>/g, ''),
        subject: `XSS: ${inbound.tag} ${success ? 'online' : 'offline'}`,
        webhook: {
          event,
          node: { id: node.id, name: node.name, address: node.address },
          inbound: { id: inbound.id, tag: inbound.tag, protocol: inbound.protocol },
        },
      }, node.organizationId);
    } catch (e) {
      this.logger.error(`Failed to emit health check event for ${inbound.id}`, e as Error);
    }
  }

}
