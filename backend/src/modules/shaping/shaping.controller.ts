// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ShapingService } from './shaping.service';

@Controller('shaping')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.ADMIN, Role.OPERATOR)
export class ShapingController {
  constructor(private readonly service: ShapingService) {}

  @Get()
  list() {
    return this.service.list();
  }

  @Get('users')
  listUsers(@Query() query: { search?: string; limit?: string }) {
    return this.service.listUsers(query);
  }

  @Patch('user/:id')
  setUserLimit(@Param('id') id: string, @Body() body: { speedUpMbps?: number; speedDownMbps?: number; expiresAt?: string | null }) {
    return this.service.setUserLimit(id, body);
  }

  @Post('user/:id/clear')
  clearUserLimit(@Param('id') id: string) {
    return this.service.clearUserLimit(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: { speedUpMbps?: number; speedDownMbps?: number }) {
    return this.service.update(id, body);
  }

  @Post(':id/apply')
  apply(@Param('id') id: string) {
    return this.service.apply(id);
  }

  @Post('node/:nodeId/apply')
  applyNode(@Param('nodeId') nodeId: string) {
    return this.service.applyNode(nodeId);
  }
}
