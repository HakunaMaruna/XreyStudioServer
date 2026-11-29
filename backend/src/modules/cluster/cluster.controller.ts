// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Controller, ForbiddenException, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ClusterService } from '../../common/cluster.service';
import { SharedRedisService } from '../../common/shared-redis.service';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Снимок состояния кластера для панели (ADMIN). Доступен только в CONTROL-режиме:
 * кластер — инфраструктура управляющего контура, а не тенет-панели.
 */
@Controller('cluster')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.ADMIN)
export class ClusterController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cluster: ClusterService,
    private readonly redis: SharedRedisService,
  ) {}

  private assertControl() {
    if (process.env.PANEL_MODE !== 'control') {
      throw new ForbiddenException('Cluster is available only in CONTROL mode');
    }
  }

  @Get('status')
  async status() {
    this.assertControl();
    const now = Date.now();
    let db = 'ok';
    let locks: Array<{ key: string; ownerId: string | null; expiresAt: string | null; active: boolean }> = [];
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const rows = await this.prisma.clusterLock.findMany({ orderBy: { key: 'asc' } });
      locks = rows.map((row) => ({
        key: row.key,
        ownerId: row.ownerId,
        expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
        active: Boolean(row.expiresAt && row.expiresAt.getTime() > now),
      }));
    } catch {
      db = 'error';
    }

    return {
      role: this.cluster.role(),
      instanceId: this.cluster.instanceId(),
      runsSchedulers: this.cluster.runsSchedulers(),
      db,
      redis: this.redis.isEnabled() ? 'ok' : 'disabled',
      locks,
    };
  }
}
