// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { BalancersService } from './balancers.service';
import { CreateBalancerDto, CreateQuickBalancerDto, ImportBalancerNodesDto, ParseBalancerSourceDto, UpdateBalancerDto } from './dto/balancer.dto';

@Controller('balancers')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.ADMIN, Role.OPERATOR)
export class BalancersController {
  constructor(private readonly service: BalancersService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user);
  }

  @Post('parse')
  parse(@Body() body: ParseBalancerSourceDto) {
    return this.service.parseSource(body.source);
  }

  @Get('nodes')
  nodeSources(@CurrentUser() user: any) {
    return this.service.nodeSources(user);
  }

  @Post('nodes/import')
  importNodes(@Body() body: ImportBalancerNodesDto, @CurrentUser() user: any) {
    return this.service.importNodeMembers(body, user);
  }

  /** Creates balancer + dedicated inbound + clients and applies config in one call. */
  @Post('quick')
  quickCreate(@Body() body: CreateQuickBalancerDto, @CurrentUser() user: AuthUser) {
    return this.service.quickCreate(body, user);
  }

  @Post(':id/check')
  check(@Param('id') id: string, @CurrentUser() user: any) {
    return this.service.checkMembers(id, user);
  }

  @Get('recipes')
  recipes() {
    return { items: this.service.recipes() };
  }

  @Get(':id')
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.get(id, user);
  }

  @Post()
  create(@Body() body: CreateBalancerDto, @CurrentUser() user: AuthUser) {
    return this.service.create(body, user);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateBalancerDto, @CurrentUser() user: AuthUser) {
    return this.service.update(id, body, user);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.remove(id, user);
  }

  @Post(':id/preview')
  preview(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.preview(id, user);
  }
}
