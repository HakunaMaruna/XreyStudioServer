// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import type { Request } from 'express';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CloudFeatureGuard, RequireFeature } from '../cloud/cloud-feature.guard';
import {
  ApproveRequestDto, AssistantMessageDto, CreateRemoteAssistSessionDto, RemoteAssistRequestDto, SendMessageDto,
} from './dto/remote-assist.dto';
import { RemoteAssistService } from './remote-assist.service';
import { McpPlanService } from '../mcp/mcp-plan.service';
import { ApprovePlanDto } from './dto/remote-assist.dto';

@Controller('remote-assist')
export class RemoteAssistController {
  constructor(
    private readonly service: RemoteAssistService,
    private readonly planService: McpPlanService,
  ) {}

  /** Master-side ingress: authenticated by HMAC signature, not by a user token. */
  @Post('requests')
  @HttpCode(202)
  receiveRequest(@Body() body: RemoteAssistRequestDto, @Req() req: Request) {
    return this.service.receiveRequest(body, req.ip);
  }

  // ---- Master (owner) view ----

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  @Get('requests')
  requests(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.service.requests(user, status);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  @Post('requests/:id/approve')
  approve(
    @Param('id') id: string, @Body() body: ApproveRequestDto,
    @CurrentUser() user: AuthUser, @Req() req: Request,
  ) {
    return this.service.approveRequest(id, user, body, req.ip);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  @Get('requests/:id/messages')
  ownerMessages(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.ownerMessages(id, user);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  @Post('requests/:id/messages')
  postOwnerMessage(@Param('id') id: string, @Body() body: SendMessageDto, @CurrentUser() user: AuthUser) {
    return this.service.postOwnerMessage(id, user, body.text);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  @Get('plans')
  plans(@CurrentUser() user: AuthUser) {
    this.service.assertMasterAdmin(user);
    return this.planService.listPlansForOwner();
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  @Post('plans/:id/approve')
  approvePlan(@Param('id') id: string, @Body() body: ApprovePlanDto, @CurrentUser() user: AuthUser) {
    this.service.assertMasterAdmin(user);
    return this.planService.approvePlanAsOwner(user as any, id, body.approvalToken);
  }

  // ---- Tenant view ----

  @UseGuards(AuthGuard('jwt'), RolesGuard, CloudFeatureGuard)
  @RequireFeature('ASSIST')
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Post('sessions')
  create(@Body() body: CreateRemoteAssistSessionDto, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.service.create(body, user, req.ip);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard, CloudFeatureGuard)
  @RequireFeature('ASSIST')
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Get('sessions')
  sessions(@CurrentUser() user: AuthUser) {
    return this.service.list(user);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Get('sessions/:id/messages')
  tenantMessages(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.tenantMessages(id, user);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Post('sessions/:id/messages')
  postTenantMessage(@Param('id') id: string, @Body() body: SendMessageDto, @CurrentUser() user: AuthUser) {
    return this.service.postTenantMessage(id, user, body.text);
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN, Role.OPERATOR)
  @Post('sessions/:id/revoke')
  revoke(@Param('id') id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.service.revoke(id, user, req.ip);
  }

  // ---- Automated assistant (separate bearer token, no user JWT) ----

  @Get('assistant/sessions')
  assistantSessions(@Headers('x-assistant-token') token: string | undefined) {
    return this.service.assistantSessions(token);
  }

  @Post('assistant/messages')
  assistantMessage(@Body() body: AssistantMessageDto, @Headers('x-assistant-token') token: string | undefined) {
    return this.service.postAssistantMessage(body.sessionId, token, body.text);
  }

  @Post('assistant/notified/:requestId')
  assistantNotified(@Param('requestId') requestId: string, @Headers('x-assistant-token') token: string | undefined) {
    return this.service.markAssistantNotified(requestId, token);
  }
}
