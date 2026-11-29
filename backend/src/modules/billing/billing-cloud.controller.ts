// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import type { Request } from 'express';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { EntitlementService } from '../cloud/entitlement.service';

class LinkClaimDto {
  @IsString() @MinLength(6) @MaxLength(128) code: string;
  @IsString() @MinLength(6) @MaxLength(128) installationId: string;
  @IsOptional() @IsString() @MaxLength(512) panelUrl?: string;
}

/** Tenant-сторона облака: привязка установки и статус PRO. */
@Controller('billing/cloud')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.ADMIN)
export class BillingCloudController {
  constructor(private readonly entitlement: EntitlementService) {}

  @Get('status')
  async status() {
    const token = await this.entitlement.current();
    return {
      configured: this.entitlement.enabled(),
      features: ['BILLING', 'DNS', 'DOMAINS', 'ASSIST'].map((feature) => ({
        feature,
        active: token ? token.features?.includes(feature as any) : !this.entitlement.enabled(),
        until: token ? new Date(token.until).toISOString() : null,
      })),
    };
  }

  @Post('refresh')
  @HttpCode(200)
  refresh() {
    return this.entitlement.refresh();
  }

  @Post('link')
  @HttpCode(200)
  async claim(@Body() body: LinkClaimDto, @Req() req: Request) {
    const base = (process.env.CLOUD_URL || '').replace(/\/+$/, '');
    if (!base) throw new ServiceUnavailableException('CLOUD_URL is not configured');
    const res = await fetch(`${base}/api/cloud/link/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: body.code,
        installationId: body.installationId,
        panelUrl: body.panelUrl || process.env.PANEL_URL || undefined,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new BadRequestException(data?.message || data?.error || `Cloud responded ${res.status}`);
    if (data?.entitlement?.token) await this.entitlement.store(data.entitlement.token);
    return { linked: true, features: data?.entitlement?.features || [] };
  }
}
