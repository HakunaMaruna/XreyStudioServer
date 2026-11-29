// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { StorePluginStatus, StoreReviewStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PluginPackage, reviewPackage, sha256Package, validatePackage, verifyPackageSignature } from '../plugins/plugin-package';

const OUR_AUTHORS = ['XreyStudio', 'XreyStudioServer', 'DEV XSS', 'XSS Store'];

@Injectable()
export class StoreService {
  constructor(private readonly prisma: PrismaService) {}

  private async markOurPluginsRecommended() {
    await this.prisma.storePlugin.updateMany({
      where: { author: { in: OUR_AUTHORS }, recommended: false },
      data: { recommended: true },
    });
  }

  assertAdminToken(token: string | undefined) {
    this.assertAdmin(token);
  }

  private assertAdmin(token: string | undefined) {
    const expected = process.env.STORE_ADMIN_TOKEN || '';
    const a = Buffer.from(String(token || ''));
    const b = Buffer.from(expected);
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid store admin token');
    }
  }

  async adminList() {
    return this.prisma.storePlugin.findMany({
      include: { versions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async list(query: { search?: string; category?: string }) {
    await this.markOurPluginsRecommended();
    const plugins = await this.prisma.storePlugin.findMany({
      where: {
        status: StorePluginStatus.PUBLISHED,
        ...(query.category ? { category: query.category } : {}),
        ...(query.search ? { OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { description: { contains: query.search, mode: 'insensitive' } },
          { slug: { contains: query.search, mode: 'insensitive' } },
        ] } : {}),
      },
      include: { versions: { orderBy: { createdAt: 'desc' }, take: 1 } },
      orderBy: { name: 'asc' },
    });
    const revoked = new Set((await this.prisma.storeRevocation.findMany()).map((item) => item.pluginId));
    return {
      plugins: plugins.map((plugin) => ({
        id: plugin.slug,
        name: plugin.name,
        author: plugin.author,
        description: plugin.description,
        category: plugin.category,
        iconUrl: plugin.iconUrl,
        screenshots: plugin.screenshots,
        rating: plugin.rating,
        recommended: plugin.recommended,
        developerLabel: OUR_AUTHORS.includes(plugin.author) ? 'XSS Store' : null,
        latestVersion: plugin.versions[0]?.version || null,
        versionId: plugin.versions[0]?.id || null,
        manifest: plugin.versions[0]?.manifest || null,
        compatibility: plugin.versions[0]?.compatibility || null,
        revoked: revoked.has(plugin.id),
      })),
      categories: Array.from(new Set(plugins.map((plugin) => plugin.category))).sort(),
    };
  }

  async details(slug: string) {
    await this.markOurPluginsRecommended();
    const plugin = await this.prisma.storePlugin.findUnique({
      where: { slug },
      include: { versions: { orderBy: { createdAt: 'desc' } } },
    });
    if (!plugin || plugin.status !== StorePluginStatus.PUBLISHED) throw new NotFoundException('Plugin not found');
    return {
      id: plugin.slug,
      name: plugin.name,
      author: plugin.author,
      description: plugin.description,
      category: plugin.category,
      iconUrl: plugin.iconUrl,
      screenshots: plugin.screenshots,
      rating: plugin.rating,
      recommended: plugin.recommended,
      developerLabel: OUR_AUTHORS.includes(plugin.author) ? 'XSS Store' : null,
      status: plugin.status,
      versions: plugin.versions.map((version) => ({
        id: version.id,
        version: version.version,
        manifest: version.manifest,
        sha256: version.sha256,
        signature: version.signature,
        changelog: version.changelog,
        compatibility: version.compatibility,
        createdAt: version.createdAt,
      })),
    };
  }

  async download(versionId: string) {
    const version = await this.prisma.storeVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Version not found');
    const plugin = await this.prisma.storePlugin.findUnique({ where: { id: version.pluginId } });
    if (!plugin || plugin.status !== StorePluginStatus.PUBLISHED) throw new NotFoundException('Version not found');
    const revoked = await this.prisma.storeRevocation.findFirst({
      where: {
        pluginId: { in: [version.pluginId, plugin?.slug || ''] },
        OR: [{ version: null }, { version: version.version }],
      },
    });
    if (revoked) throw new ForbiddenException(`Plugin version is revoked: ${revoked.reason || 'no reason'}`);
    return version.payload;
  }

  async checkUpdates(versions: Record<string, string>) {
    const result: Record<string, { version: string; url: string } | null> = {};
    // Публичный эндпоинт: ограничиваем объём запроса и не раскрываем неопубликованные плагины.
    const entries = Object.entries(versions && typeof versions === 'object' ? versions : {});
    if (entries.length > 200) throw new BadRequestException('Too many plugins');
    for (const [slug, current] of entries) {
      if (slug.length > 128) continue;
      const plugin = await this.prisma.storePlugin.findFirst({ where: { slug, status: StorePluginStatus.PUBLISHED }, include: { versions: { orderBy: { createdAt: 'desc' }, take: 1 } } });
      const latest = plugin?.versions[0];
      result[slug] = latest && latest.version !== current
        ? { version: latest.version, url: `/api/store/versions/${latest.id}/download` }
        : null;
    }
    return result;
  }

  async publish(body: {
    slug: string; name: string; author: string; description: string;
    category?: string; iconUrl?: string; screenshots?: unknown; pkg: PluginPackage;
    changelog?: string; status?: StorePluginStatus; adminToken?: string;
  }, adminToken?: string) {
    this.assertAdmin(adminToken || body.adminToken);
    const pkg = validatePackage(body.pkg);
    const manifest = pkg.manifest;
    if (manifest.id !== body.slug) throw new BadRequestException('slug must match manifest id');
    // Direct store publish must not bypass the master pipeline: verify signature and static review.
    const allowUnsigned = process.env.NODE_ENV !== 'production' && process.env.PLUGIN_ALLOW_UNSIGNED === 'true';
    verifyPackageSignature(pkg, [process.env.PLUGIN_STORE_PUBLIC_KEY, process.env.PLUGIN_STORE_PUBLIC_KEY_OLD], allowUnsigned);
    const blocking = reviewPackage(pkg).filter((item) => item.level === 'blocking');
    if (blocking.length) {
      throw new BadRequestException(`Package rejected by static review: ${blocking.map((item) => item.message).join('; ')}`);
    }
    const plugin = await this.prisma.storePlugin.upsert({
      where: { slug: body.slug },
      create: {
        slug: body.slug,
        name: body.name,
        author: body.author,
        description: body.description,
        category: body.category || 'utility',
        iconUrl: body.iconUrl || null,
        screenshots: (body.screenshots || null) as any,
        status: StorePluginStatus.REVIEW,
      },
      update: {
        name: body.name,
        author: body.author,
        description: body.description,
        category: body.category || 'utility',
        iconUrl: body.iconUrl || null,
        screenshots: (body.screenshots || null) as any,
        status: StorePluginStatus.REVIEW,
      },
    });
    const checksum = sha256Package(pkg);
    const version = await this.prisma.storeVersion.upsert({
      where: { pluginId_version: { pluginId: plugin.id, version: manifest.version } },
      create: {
        pluginId: plugin.id,
        version: manifest.version,
        manifest: manifest as any,
        payload: pkg as any,
        sha256: checksum,
        signature: (pkg.signature || null) as any,
        changelog: body.changelog || null,
        compatibility: { minPanelVersion: manifest.minPanelVersion, maxPanelVersion: manifest.maxPanelVersion || null } as any,
      },
      update: {
        manifest: manifest as any,
        payload: pkg as any,
        sha256: checksum,
        signature: (pkg.signature || null) as any,
        changelog: body.changelog || null,
      },
    });
    return { pluginId: plugin.slug, version: version.version, status: plugin.status, sha256: checksum };
  }

  async setStatus(slug: string, status: StorePluginStatus, adminToken?: string) {
    this.assertAdmin(adminToken);
    if (!Object.values(StorePluginStatus).includes(status)) throw new BadRequestException('Invalid status');
    return this.prisma.storePlugin.update({ where: { slug }, data: { status } });
  }

  async revoke(slug: string, version: string | null, reason: string | null, adminToken?: string) {
    this.assertAdmin(adminToken);
    return this.prisma.storeRevocation.create({ data: { pluginId: slug, version, reason } });
  }

  async createReview(body: { pluginId: string; version: string; developer: string; checks: unknown }, adminToken?: string) {
    this.assertAdmin(adminToken);
    return this.prisma.storeReview.create({
      data: {
        pluginId: body.pluginId,
        version: body.version,
        developer: body.developer,
        checks: (body.checks || []) as any,
      },
    });
  }

  async reviews(adminToken?: string) {
    this.assertAdmin(adminToken);
    return this.prisma.storeReview.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  }

  async decideReview(id: string, body: { status: StoreReviewStatus; note?: string; reviewer?: string }, adminToken?: string) {
    this.assertAdmin(adminToken);
    const review = await this.prisma.storeReview.findUnique({ where: { id } });
    if (!review) throw new NotFoundException('Review not found');
    const updated = await this.prisma.storeReview.update({
      where: { id },
      data: { status: body.status, note: body.note || null, reviewer: body.reviewer || 'admin' },
    });
    if (body.status === StoreReviewStatus.APPROVED) {
      await this.prisma.storePlugin.updateMany({ where: { slug: review.pluginId }, data: { status: StorePluginStatus.PUBLISHED } });
    }
    return updated;
  }

  /** Public user ratings for a published plugin. */
  async ratings(slug: string) {
    const plugin = await this.prisma.storePlugin.findUnique({ where: { slug }, select: { id: true, rating: true } });
    if (!plugin) throw new NotFoundException('Plugin not found');
    const rows = await this.prisma.storeRating.findMany({
      where: { pluginId: slug }, orderBy: { createdAt: 'desc' }, take: 50,
    });
    return {
      average: plugin.rating,
      count: rows.length,
      items: rows.map((row) => ({ rating: row.rating, text: row.text, author: row.userId.slice(0, 8), createdAt: row.createdAt })),
    };
  }

  /** Called by the panel through the internal store token with the authenticated user identity. */
  async rate(slug: string, input: { userId: string; rating: number; text?: string }) {
    const plugin = await this.prisma.storePlugin.findUnique({ where: { slug }, select: { id: true } });
    if (!plugin) throw new NotFoundException('Plugin not found');
    if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
      throw new BadRequestException('Rating must be 1..5');
    }
    await this.prisma.storeRating.upsert({
      where: { pluginId_userId: { pluginId: slug, userId: input.userId } },
      create: { pluginId: slug, userId: input.userId, rating: input.rating, text: input.text?.slice(0, 2000) || null },
      update: { rating: input.rating, text: input.text?.slice(0, 2000) || null },
    });
    const all = await this.prisma.storeRating.findMany({ where: { pluginId: slug }, select: { rating: true } });
    const average = all.length ? all.reduce((sum, row) => sum + row.rating, 0) / all.length : 0;
    await this.prisma.storePlugin.update({ where: { slug }, data: { rating: Math.round(average * 10) / 10 } });
    return this.ratings(slug);
  }

  async revocations() {
    return this.prisma.storeRevocation.findMany({ orderBy: { createdAt: 'desc' }, take: 500 });
  }
}
