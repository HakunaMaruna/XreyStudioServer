// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable, NotFoundException } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export type PanelSettings = {
  language: 'ru' | 'en';
  theme: 'dark' | 'light';
  alertsEnabled: boolean;
  notifyOnNodeOffline: boolean;
  notifyOnBackup: boolean;
  metricsEnabled: boolean;
  rateLimit: number;
  corsOrigin: string;
  sessionMinutes: number;
  updateCheckEnabled: boolean;
  updateChannel: 'stable' | 'dev';
  remoteAssistEnabled: boolean;
  remoteAssistMasterUrl: string;
  remoteAssistTtlMs: number;
  remoteAssistChannel: 'telegram' | 'chat' | 'email' | 'webhook';
  remoteAssistPlanRequired: boolean;
};

const DEFAULTS: PanelSettings = {
  language: 'ru',
  theme: 'dark',
  alertsEnabled: true,
  notifyOnNodeOffline: true,
  notifyOnBackup: false,
  metricsEnabled: true,
  rateLimit: 120,
  corsOrigin: '*',
  sessionMinutes: 15,
  updateCheckEnabled: true,
  updateChannel: 'stable',
  remoteAssistEnabled: false,
  remoteAssistMasterUrl: 'https://msc.h2onetwork.pro',
  remoteAssistTtlMs: 3600000,
  remoteAssistChannel: 'telegram',
  remoteAssistPlanRequired: true,
};

const FILE = process.env.SETTINGS_FILE || path.resolve(process.env.BACKUP_DIR || 'backups', 'panel-settings.json');

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<PanelSettings> {
    try {
      const row = await this.prisma.panelSettings.findUnique({ where: { id: 'default' } });
      if (row) return { ...DEFAULTS, ...(row.settings as Partial<PanelSettings>) };
    } catch {
      // DB unavailable: fall through to the legacy file / defaults.
    }
    // Импорт из старого файла при первом запуске кластера.
    try {
      const raw = await fs.readFile(FILE, 'utf8');
      const fromFile = { ...DEFAULTS, ...JSON.parse(raw) };
      await this.persist(fromFile).catch(() => undefined);
      return fromFile;
    } catch {
      return { ...DEFAULTS };
    }
  }

  private async persist(next: PanelSettings): Promise<void> {
    await this.prisma.panelSettings.upsert({
      where: { id: 'default' },
      create: { id: 'default', settings: next as unknown as Prisma.InputJsonValue },
      update: { settings: next as unknown as Prisma.InputJsonValue },
    });
  }

  async update(input: Partial<PanelSettings>): Promise<PanelSettings> {
    const current = await this.get();
    // Только известные ключи с типом как у дефолта: тело запроса не валидируется DTO.
    const patch: Partial<PanelSettings> = {};
    for (const key of Object.keys(DEFAULTS) as Array<keyof PanelSettings>) {
      const value = (input as any)?.[key];
      if (value === undefined || typeof value !== typeof DEFAULTS[key]) continue;
      if (typeof value === 'string' && value.length > 512) continue;
      (patch as any)[key] = value;
    }
    if (patch.language && !['ru', 'en'].includes(patch.language)) delete patch.language;
    if (patch.theme && !['dark', 'light'].includes(patch.theme)) delete patch.theme;
    if (patch.remoteAssistMasterUrl !== undefined) {
      try {
        const url = new URL(patch.remoteAssistMasterUrl);
        const host = url.hostname.toLowerCase();
        const privateHost = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|100\.6[4-9]\.|0\.0\.0\.0|::1|\[::1\]|fc|fd|fe80)/.test(host) || host.endsWith('.local');
        if (url.protocol !== 'https:' || url.username || url.password || privateHost) {
          delete patch.remoteAssistMasterUrl;
        }
      } catch {
        delete patch.remoteAssistMasterUrl;
      }
    }
    if (patch.remoteAssistChannel && !['telegram', 'chat', 'email', 'webhook'].includes(patch.remoteAssistChannel)) {
      delete patch.remoteAssistChannel;
    }
    const channel = patch.updateChannel ?? current.updateChannel;
    const next: PanelSettings = {
      ...current,
      ...patch,
      rateLimit: Math.min(10000, Math.max(1, Number(patch.rateLimit ?? current.rateLimit))),
      sessionMinutes: Math.min(1440, Math.max(1, Number(patch.sessionMinutes ?? current.sessionMinutes))),
      updateChannel: channel === 'dev' ? 'dev' : 'stable',
      updateCheckEnabled: Boolean(patch.updateCheckEnabled ?? current.updateCheckEnabled),
      remoteAssistEnabled: Boolean(patch.remoteAssistEnabled ?? current.remoteAssistEnabled),
      remoteAssistMasterUrl: patch.remoteAssistMasterUrl ?? current.remoteAssistMasterUrl,
      remoteAssistTtlMs: Math.min(24 * 3600000, Math.max(15 * 60000, Number(patch.remoteAssistTtlMs ?? current.remoteAssistTtlMs))),
      remoteAssistChannel: patch.remoteAssistChannel ?? current.remoteAssistChannel,
      remoteAssistPlanRequired: Boolean(patch.remoteAssistPlanRequired ?? current.remoteAssistPlanRequired),
    };
    await this.persist(next);
    return next;
  }
}
