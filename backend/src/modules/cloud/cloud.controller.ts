// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Role } from '@prisma/client';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CloudAuthGuard, CurrentCloudUser, CloudUser } from './cloud-auth.guard';
import { CloudService } from './cloud.service';
import {
  CloudCheckoutDto, CloudCreditDto, CloudGrantDto, CloudLinkClaimDto, CloudLinkStartDto,
  CloudLoginDto, CloudMessageDto, CloudPurchaseDto, CloudRegisterDto, CloudStatusDto,
} from './dto/cloud.dto';

/** Публичные маршруты облака: регистрация, вход, пополнение, привязка установок. */
@Controller('cloud')
export class CloudPublicController {
  constructor(private readonly service: CloudService) {}

  @Post('auth/register')
  @HttpCode(201)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  register(@Body() body: CloudRegisterDto) {
    return this.service.register(body);
  }

  @Post('auth/login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  login(@Body() body: CloudLoginDto) {
    return this.service.login(body);
  }

  @Get('plans')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  plans() {
    return this.service.plans();
  }

  // Called by a tenant to exchange a one-time link code for a signed entitlement.
  @Post('link/claim')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  claim(@Body() body: CloudLinkClaimDto) {
    return this.service.claimLink(body.code, body.installationId, body.panelUrl);
  }

  // Tenant refreshes its entitlement for a known installation.
  @Get('link/snapshot')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  snapshot(@Query('installationId') installationId: string) {
    return this.service.signedEntitlement(String(installationId || ''));
  }

  @Post('rollypay/webhook')
  @HttpCode(200)
  webhook(
    @Req() req: any,
    @Headers('x-signature') signature?: string,
    @Headers('x-timestamp') timestamp?: string,
  ) {
    return this.service.handleRollyPayWebhook(req.rawBody, signature, timestamp);
  }
}

/** Личный кабинет облачного аккаунта. */
@Controller('cloud')
@UseGuards(CloudAuthGuard)
export class CloudAccountController {
  constructor(private readonly service: CloudService) {}

  @Get('me')
  me(@CurrentCloudUser() user: CloudUser) {
    return this.service.me(user.accountId);
  }

  @Get('ledger')
  ledger(@CurrentCloudUser() user: CloudUser) {
    return this.service.ledger(user.accountId);
  }

  @Post('checkout')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  checkout(@CurrentCloudUser() user: CloudUser, @Body() body: CloudCheckoutDto) {
    return this.service.checkout(user.accountId, body.amount);
  }

  @Post('purchase')
  @HttpCode(200)
  purchase(@CurrentCloudUser() user: CloudUser, @Body() body: CloudPurchaseDto) {
    return this.service.purchase(user.accountId, body as any);
  }

  @Post('link/generate')
  @HttpCode(200)
  generateLink(@CurrentCloudUser() user: CloudUser, @Body() body: CloudLinkStartDto) {
    return this.service.createLinkCode(user.accountId, body.installationId);
  }

  @Get('messages')
  messages(@CurrentCloudUser() user: CloudUser) {
    return this.service.listMessages(user.accountId);
  }

  @Post('messages')
  async postMessage(@CurrentCloudUser() user: CloudUser, @Body() body: CloudMessageDto) {
    const message = await this.service.postMessage(user.accountId, body.body, 'user');
    return message;
  }

  @Post('messages/read')
  @HttpCode(200)
  readMessages(@CurrentCloudUser() user: CloudUser) {
    return this.service.markMessagesRead(user.accountId);
  }
}

/** Раздел «Облачные пользователи» в master-панели. */
@Controller('cloud/admin')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.ADMIN)
export class CloudAdminController {
  constructor(private readonly service: CloudService) {}

  @Get('accounts')
  accounts() {
    return this.service.adminAccounts();
  }

  @Post('accounts/:id/grant')
  grant(@Param('id') id: string, @Body() body: CloudGrantDto) {
    return this.service.grant(id, body.feature as any, body.days);
  }

  @Post('accounts/:id/credit')
  credit(@Param('id') id: string, @Body() body: CloudCreditDto) {
    return this.service.creditManual(id, body.amount);
  }

  @Post('accounts/:id/status')
  status(@Param('id') id: string, @Body() body: CloudStatusDto) {
    return this.service.setStatus(id, body.status);
  }
}
