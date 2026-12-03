// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable } from '@nestjs/common';
import { Prisma, UserStatus } from '@prisma/client';
import { toCsv } from '../../common/csv';
import { PrismaService } from '../../prisma/prisma.service';
import { NodesService } from '../nodes/nodes.service';
import { TrafficReportDto } from './dto/traffic.dto';

@Injectable()
export class TrafficService {
  constructor(
    private prisma: PrismaService,
    private nodes: NodesService,
  ) {}

  async report(nodeId: string, dto: TrafficReportDto, token: string) {
    const node = await this.nodes.verifyNodeToken(nodeId, token);
    const period = dto.period || new Date().toISOString().slice(0, 7);
    let recorded = 0;
    let skipped = 0;
    let expired = 0;

    // Resolve all users in one query and batch the writes: collectors may report
    // hundreds of entries per tick, and per-entry queries would hammer the DB.
    const entries = (dto.entries || []).map((entry) => {
      const identifiers = [entry.subscriptionToken, entry.userId, entry.email].filter(Boolean);
      return { entry, identifiers };
    });
    const tokens = entries.map(({ entry }) => entry.subscriptionToken).filter(Boolean) as string[];
    const userIds = entries.map(({ entry }) => entry.userId).filter(Boolean) as string[];
    const emails = entries.map(({ entry }) => entry.email?.toLowerCase()).filter(Boolean) as string[];
    const orgFilter = node.organizationId || null;
    const users = (tokens.length || userIds.length || emails.length)
      ? await this.prisma.user.findMany({
          where: {
            organizationId: orgFilter,
            OR: [
              ...(tokens.length ? [{ subscriptionToken: { in: tokens } }] : []),
              ...(userIds.length ? [{ id: { in: userIds } }] : []),
              ...(emails.length ? [{ email: { in: emails } }] : []),
            ],
          },
          select: { id: true, subscriptionToken: true, email: true, trafficLimit: true, trafficUsed: true },
        })
      : [];
    const byToken = new Map(users.map((u) => [u.subscriptionToken, u]));
    const byId = new Map(users.map((u) => [u.id, u]));
    const byEmail = new Map(users.map((u) => [u.email, u]));

    const trafficRows: Prisma.UserTrafficCreateManyInput[] = [];
    const deltas = new Map<string, { add: bigint; limit: bigint; used: bigint }>();

    for (const { entry, identifiers } of entries) {
      // Ровно один идентификатор: иначе запись без идентификатора совпала бы
      // с произвольным пользователем организации (и накрутила бы ему трафик).
      if (identifiers.length !== 1) {
        skipped += 1;
        continue;
      }
      const user = entry.subscriptionToken
        ? byToken.get(entry.subscriptionToken)
        : entry.userId
          ? byId.get(entry.userId)
          : byEmail.get(entry.email!.toLowerCase());
      if (!user) {
        skipped += 1;
        continue;
      }

      const up = BigInt(Math.max(0, Math.round(entry.up || 0)));
      const down = BigInt(Math.max(0, Math.round(entry.down || 0)));
      trafficRows.push({ userId: user.id, nodeId, period, bytesUp: up, bytesDown: down });
      const current = deltas.get(user.id) || { add: 0n, limit: user.trafficLimit, used: user.trafficUsed };
      current.add += up + down;
      deltas.set(user.id, current);
      recorded += 1;
    }

    if (trafficRows.length) {
      await this.prisma.$transaction([
        this.prisma.userTraffic.createMany({ data: trafficRows }),
        ...Array.from(deltas.entries()).map(([userId, value]) => {
          const exceeded = value.limit > 0n && value.used + value.add >= value.limit;
          if (exceeded) expired += 1;
          return this.prisma.user.update({
            where: { id: userId },
            data: { trafficUsed: { increment: value.add }, ...(exceeded ? { status: UserStatus.EXPIRED } : {}) },
          });
        }),
      ]);
    }

    return { recorded, skipped, expired, period };
  }

  async history(query: { userId?: string; page?: string; limit?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const where = query.userId ? { userId: query.userId } : {};
    const [data, total, sum] = await Promise.all([
      this.prisma.userTraffic.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.userTraffic.count({ where }),
      this.prisma.userTraffic.aggregate({ where, _sum: { bytesUp: true, bytesDown: true } }),
    ]);
    return {
      data,
      total,
      page,
      limit,
      bytesUp: sum._sum.bytesUp?.toString() || '0',
      bytesDown: sum._sum.bytesDown?.toString() || '0',
    };
  }

  async chart(query: { userId?: string; days?: string }) {
    const days = Math.min(90, Math.max(1, Number(query.days) || 30));
    const since = new Date(Date.now() - days * 86_400_000);
    const where: Prisma.UserTrafficWhereInput = {
      createdAt: { gte: since },
      ...(query.userId ? { userId: query.userId } : {}),
    };
    const rows = await this.prisma.userTraffic.findMany({ where, orderBy: { createdAt: 'asc' } });
    const grouped = new Map<string, { up: bigint; down: bigint }>();
    for (const row of rows) {
      const day = new Date(row.createdAt).toISOString().slice(0, 10);
      const current = grouped.get(day) || { up: 0n, down: 0n };
      current.up += row.bytesUp;
      current.down += row.bytesDown;
      grouped.set(day, current);
    }
    const series = Array.from(grouped.entries()).map(([date, value]) => ({
      date,
      up: value.up.toString(),
      down: value.down.toString(),
      total: (value.up + value.down).toString(),
    }));
    return { days, series, total: series.length };
  }

  async online(query: { minutes?: string; limit?: string }) {
    const minutes = Math.min(30, Math.max(1, Number(query.minutes) || 5));
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const since = new Date(Date.now() - minutes * 60_000);
    const rows = await this.prisma.userTraffic.findMany({
      where: { createdAt: { gte: since } },
      select: { userId: true, bytesUp: true, bytesDown: true, createdAt: true },
    });
    const byUser = new Map<string, { up: bigint; down: bigint; lastSeenAt: Date }>();
    for (const r of rows) {
      const cur = byUser.get(r.userId) || { up: 0n, down: 0n, lastSeenAt: r.createdAt };
      cur.up += r.bytesUp;
      cur.down += r.bytesDown;
      if (r.createdAt > cur.lastSeenAt) cur.lastSeenAt = r.createdAt;
      byUser.set(r.userId, cur);
    }
    const userIds = Array.from(byUser.keys());
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, email: true, status: true, telegramId: true, speedLimitUpMbps: true, speedLimitDownMbps: true, speedLimitExpiresAt: true },
        })
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    const windowSec = minutes * 60;
    const items = userIds.map((id) => {
      const agg = byUser.get(id)!;
      const up = Number(agg.up);
      const down = Number(agg.down);
      const u = byId.get(id);
      return {
        userId: id,
        username: null,
        email: u?.email || null,
        status: u?.status || null,
        telegramId: u?.telegramId || null,
        speedLimitUpMbps: u?.speedLimitUpMbps || 0,
        speedLimitDownMbps: u?.speedLimitDownMbps || 0,
        speedLimitExpiresAt: u?.speedLimitExpiresAt ? u.speedLimitExpiresAt.toISOString() : null,
        bytesUp: agg.up.toString(),
        bytesDown: agg.down.toString(),
        upBps: Math.round(up / windowSec),
        downBps: Math.round(down / windowSec),
        totalBps: Math.round((up + down) / windowSec),
        lastSeenAt: agg.lastSeenAt.toISOString(),
      };
    }).sort((a, b) => b.totalBps - a.totalBps);
    return { minutes, windowSec, total: items.length, items: items.slice(0, limit) };
  }

  async exportCsv(query: { userId?: string; from?: string; to?: string }) {
    const where: Prisma.UserTrafficWhereInput = {};
    if (query.userId) where.userId = query.userId;
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    if (from && !Number.isNaN(from.getTime())) where.createdAt = { ...(where.createdAt as any), gte: from };
    if (to && !Number.isNaN(to.getTime())) where.createdAt = { ...(where.createdAt as any), lte: to };
    const rows = await this.prisma.userTraffic.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 10_000,
    });
    return toCsv(
      ['createdAt', 'userId', 'nodeId', 'period', 'bytesUp', 'bytesDown', 'total'],
      rows.map((row) => [
        new Date(row.createdAt).toISOString(),
        row.userId,
        row.nodeId || '',
        row.period,
        row.bytesUp.toString(),
        row.bytesDown.toString(),
        (row.bytesUp + row.bytesDown).toString(),
      ]),
    );
  }
}

