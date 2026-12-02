// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CreateAgentGrantDto, CreateSupportMessageDto, CreateTicketDto, UpdateTicketDto } from './dto/support.dto';
import { SupportService } from './support.service';

@Controller('support')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.ADMIN, Role.OPERATOR)
export class SupportController {
  constructor(private readonly service: SupportService) {}

  @Get('tickets')
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.service.list(user, status);
  }

  @Post('tickets')
  create(@CurrentUser() user: AuthUser, @Body() body: CreateTicketDto) {
    return this.service.create(user, body);
  }

  @Get('tickets/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.get(user, id);
  }

  @Patch('tickets/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: UpdateTicketDto) {
    return this.service.update(user, id, body);
  }

  @Get('tickets/:id/messages')
  messages(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.messages(user, id);
  }

  @Post('tickets/:id/messages')
  postMessage(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: CreateSupportMessageDto) {
    return this.service.postMessage(user, id, body);
  }

  @Get('tickets/:id/grants')
  grants(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.listGrants(user, id);
  }

  @Post('tickets/:id/grants')
  createGrant(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: CreateAgentGrantDto) {
    return this.service.createGrant(user, id, body);
  }

  @Post('tickets/:id/grants/:grantId/revoke')
  revokeGrant(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('grantId') grantId: string) {
    return this.service.revokeGrant(user, id, grantId);
  }
}
