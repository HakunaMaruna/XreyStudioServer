// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { DevicesService } from './devices.service';
import { AddDeviceDto, BindDeviceDto } from './dto/device.dto';

@Controller('devices')
export class DevicesController {
  constructor(private readonly service: DevicesService) {}

  @Get()
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN, Role.OPERATOR)
  list(@Query('userId') userId: string | undefined, @CurrentUser() user: AuthUser) {
    return this.service.list(userId, user);
  }

  @Post()
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN, Role.OPERATOR)
  add(@Body() body: AddDeviceDto, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.service.add(body.userId, body.hwid, body.name, user, req.ip);
  }

  @Post('bind')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  bind(@Body() body: BindDeviceDto, @Req() req: Request) {
    return this.service.bind(body.token, body.hwid, body.name, req.ip);
  }

  @Delete(':id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN, Role.OPERATOR)
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.remove(id, user);
  }
}
