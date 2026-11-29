// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { Role } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CloudFeatureGuard, RequireFeature } from '../cloud/cloud-feature.guard';
import { BillingService } from './billing.service';
import { BillingSettingsService } from './billing-settings.service';
import { PublicCheckoutDto } from './dto/billing.dto';
import { UpdateBillingSettingsDto } from './dto/billing-settings.dto';

/** Public storefront + RollyPay webhook: no JWT, protected by throttle and HMAC. */
@Controller()
@UseGuards(CloudFeatureGuard)
export class BillingPublicController {
  constructor(private readonly service: BillingService) {}

  @Get('public/plans')
  @RequireFeature('BILLING')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  plans(@Query() query: { org?: string; token?: string }) {
    return this.service.listPublicPlans({ orgSlug: query.org, token: query.token });
  }

  @Post('billing/checkout')
  @HttpCode(200)
  @RequireFeature('BILLING')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  checkout(@Body() body: PublicCheckoutDto, @Req() req: Request) {
    return this.service.checkout(body, req.ip);
  }

  @Get('billing/my')
  @RequireFeature('BILLING')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  my(@Query('token') token: string) {
    return this.service.myBilling(String(token || ''));
  }

  @Post('billing/cancel')
  @HttpCode(200)
  @RequireFeature('BILLING')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  cancel(@Body() body: { token?: string }) {
    return this.service.cancelRecurring(String(body?.token || ''));
  }

  @Post('billing/rollypay/webhook')
  @HttpCode(200)
  webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-signature') signature?: string,
    @Headers('x-timestamp') timestamp?: string,
  ) {
    return this.service.handleWebhook(req.rawBody, signature, timestamp);
  }
}

/** Panel-side view of auto-renewals and gateway settings. */
@Controller('billing')
@UseGuards(AuthGuard('jwt'), RolesGuard, CloudFeatureGuard)
@Roles(Role.ADMIN, Role.OPERATOR)
export class BillingAdminController {
  constructor(
    private readonly service: BillingService,
    private readonly settings: BillingSettingsService,
  ) {}

  @Get('subscriptions')
  subscriptions(@CurrentUser() user: AuthUser) {
    return this.service.listSubscriptions(user);
  }

  @Post('recurring/run')
  @Roles(Role.ADMIN)
  run() {
    return this.service.runRecurring();
  }

  @Get('settings')
  @RequireFeature('BILLING')
  @Roles(Role.ADMIN)
  async getSettings() {
    return {
      configured: await this.settings.configured(),
      values: await this.settings.readableValues(),
    };
  }

  @Patch('settings')
  @RequireFeature('BILLING')
  @Roles(Role.ADMIN)
  async updateSettings(@Body() body: UpdateBillingSettingsDto) {
    await this.settings.set(body as any);
    return {
      configured: await this.settings.configured(),
      values: await this.settings.readableValues(),
    };
  }
}
