// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable } from '@nestjs/common';
import { execFile } from 'child_process';
import { lookup } from 'dns/promises';
import { existsSync, readdirSync, readFileSync } from 'fs';
import * as os from 'os';
import { join } from 'path';
import { promisify } from 'util';

const run = promisify(execFile);

export type HostMetrics = {
  cpu: number;
  ram: number;
  disk: number;
  networkRxBps: number;
  networkTxBps: number;
  cores: number;
  uptimeSec: number;
  sampledAt: string;
  /** Public hostname of the panel (PANEL_URL), without scheme or port. */
  panelDomain: string | null;
  /** Resolved public IPv4 (or IPv6) address of the panel domain. */
  panelIp: string | null;
  /** true/false from the host fail2ban config, null when the config is not mounted. */
  fail2ban: boolean | null;
};

export type SpeedMetrics = {
  downloadMbps: number | null;
  uploadMbps: number | null;
  measuredAt: string;
  error?: string;
};

/** Real host metrics of the machine running the panel, sampled from OS counters. */
@Injectable()
export class HostMetricsService {
  private cache?: { at: number; value: HostMetrics };
  private lastNet?: { at: number; rx: number; tx: number };
  private speedCache?: { at: number; value: SpeedMetrics };

  async read(): Promise<HostMetrics> {
    if (this.cache && Date.now() - this.cache.at < 5000) return this.cache.value;

    const cpusBefore = os.cpus();
    const netBefore = this.readNet();
    const before = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const cpusAfter = os.cpus();
    const netAfter = this.readNet();
    const elapsed = Math.max(1, Date.now() - before) / 1000;

    let total = 0;
    let idle = 0;
    for (let index = 0; index < cpusAfter.length; index += 1) {
      const beforeTimes = cpusBefore[index]?.times;
      const afterTimes = cpusAfter[index]?.times;
      if (!beforeTimes || !afterTimes) continue;
      const sum = (times: { user: number; nice: number; sys: number; irq: number; idle: number }) =>
        times.user + times.nice + times.sys + times.irq + times.idle;
      total += sum(afterTimes) - sum(beforeTimes);
      idle += afterTimes.idle - beforeTimes.idle;
    }
    const cpu = total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : 0;

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const ram = totalMem > 0 ? Math.max(0, Math.min(100, ((totalMem - freeMem) / totalMem) * 100)) : 0;

    const disk = await this.diskUsage();
    const panelDomain = this.panelDomain();
    const [panelIp, fail2ban] = await Promise.all([
      this.panelIp(panelDomain),
      Promise.resolve(this.fail2banEnabled()),
    ]);

    let rxBps = 0;
    let txBps = 0;
    if (netBefore && netAfter && this.lastNet) {
      rxBps = Math.max(0, (netAfter.rx - this.lastNet.rx) / elapsed);
      txBps = Math.max(0, (netAfter.tx - this.lastNet.tx) / elapsed);
    }
    this.lastNet = { at: Date.now(), rx: netAfter?.rx || 0, tx: netAfter?.tx || 0 };

    const value: HostMetrics = {
      cpu: Number(cpu.toFixed(1)),
      ram: Number(ram.toFixed(1)),
      disk,
      networkRxBps: Math.round(rxBps),
      networkTxBps: Math.round(txBps),
      cores: cpusAfter.length,
      uptimeSec: Math.round(os.uptime()),
      sampledAt: new Date().toISOString(),
      panelDomain,
      panelIp,
      fail2ban,
    };
    this.cache = { at: Date.now(), value };
    return value;
  }

  /**
   * On-demand download/upload test against Cloudflare. Cached for 10 minutes
   * (errors for 1 minute) so the dashboard cannot saturate the uplink.
   */
  async speed(): Promise<SpeedMetrics> {
    const now = Date.now();
    if (this.speedCache) {
      const ttl = this.speedCache.value.error ? 60_000 : 10 * 60_000;
      if (now - this.speedCache.at < ttl) return this.speedCache.value;
    }

    let downloadMbps: number | null = null;
    let uploadMbps: number | null = null;
    const errors: string[] = [];
    try {
      downloadMbps = await this.measureDownload();
    } catch (error: any) {
      errors.push(`download: ${String(error?.message || error).slice(0, 120)}`);
    }
    try {
      uploadMbps = await this.measureUpload();
    } catch (error: any) {
      errors.push(`upload: ${String(error?.message || error).slice(0, 120)}`);
    }
    const value: SpeedMetrics = {
      downloadMbps,
      uploadMbps,
      measuredAt: new Date().toISOString(),
      ...(errors.length ? { error: errors.join('; ') } : {}),
    };
    this.speedCache = { at: Date.now(), value };
    return value;
  }

  private async measureDownload(): Promise<number> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const started = Date.now();
      const response = await fetch('https://speed.cloudflare.com/__down?bytes=5000000', {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.getReader();
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
      }
      const seconds = Math.max(0.1, (Date.now() - started) / 1000);
      return Number(((bytes * 8) / seconds / 1_000_000).toFixed(2));
    } finally {
      clearTimeout(timer);
    }
  }

  private async measureUpload(): Promise<number> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      // Zero-filled payload is fine: we measure transfer time, not content.
      const payload = Buffer.alloc(2 * 1024 * 1024);
      const started = Date.now();
      const response = await fetch('https://speed.cloudflare.com/__up', {
        method: 'POST',
        body: payload,
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const seconds = Math.max(0.1, (Date.now() - started) / 1000);
      return Number(((payload.length * 8) / seconds / 1_000_000).toFixed(2));
    } finally {
      clearTimeout(timer);
    }
  }

  private panelDomain(): string | null {
    const raw = process.env.PANEL_URL || '';
    try {
      const host = new URL(raw).hostname.replace(/^\[|\]$/g, '').toLowerCase();
      return host || null;
    } catch {
      return null;
    }
  }

  private async panelIp(domain: string | null): Promise<string | null> {
    if (!domain) return null;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(domain)) return domain;
    try {
      const addresses = await lookup(domain, { all: true });
      return addresses.find((item) => item.family === 4)?.address || addresses[0]?.address || null;
    } catch {
      return null;
    }
  }

  /** The host fail2ban config is mounted read-only into the container. */
  private fail2banEnabled(): boolean | null {
    const dir = process.env.FAIL2BAN_CONFIG_DIR || '/host/fail2ban';
    try {
      if (!existsSync(dir)) return null;
      const jailDir = join(dir, 'jail.d');
      const files = existsSync(jailDir)
        ? readdirSync(jailDir)
            .filter((file) => file.endsWith('.conf') || file.endsWith('.local'))
            .map((file) => join(jailDir, file))
        : [];
      files.push(join(dir, 'jail.local'), join(dir, 'jail.conf'));
      let foundConfig = false;
      for (const file of files) {
        if (!existsSync(file)) continue;
        foundConfig = true;
        const text = readFileSync(file, 'utf8');
        if (/^\s*enabled\s*=\s*true\s*$/im.test(text)) return true;
      }
      return foundConfig ? false : null;
    } catch {
      return null;
    }
  }

  private readNet(): { rx: number; tx: number } | null {
    try {
      const text = readFileSync('/proc/net/dev', 'utf8');
      let rx = 0;
      let tx = 0;
      for (const line of text.split('\n').slice(2)) {
        const [name, data] = line.split(':');
        if (!name || !data || name.trim() === 'lo') continue;
        const columns = data.trim().split(/\s+/);
        rx += Number(columns[0]) || 0;
        tx += Number(columns[8]) || 0;
      }
      return { rx, tx };
    } catch {
      return null;
    }
  }

  private async diskUsage(): Promise<number> {
    try {
      const { stdout } = await run('df', ['-P', '/']);
      const line = stdout.split('\n').find((row) => row.startsWith('/') || row.trim().split(/\s+/)[5] === '/');
      const fields = line?.trim().split(/\s+/);
      const percent = fields ? Number(String(fields[4]).replace('%', '')) : 0;
      return Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
    } catch {
      return 0;
    }
  }
}
