// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Body, Controller, Get, Headers, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { sendCsv } from '../../common/csv';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TrafficReportDto } from './dto/traffic.dto';
import { TrafficService } from './traffic.service';

@Controller()
export class TrafficController {
  constructor(private service: TrafficService) {}

  @Post('nodes/:id/traffic')
  report(
    @Param('id') id: string,
    @Body() body: TrafficReportDto,
    @Headers('authorization') auth?: string,
  ) {
    const token = (auth || '').replace(/^Bearer\s+/i, '');
    return this.service.report(id, body, token);
  }

  @Get('traffic/online')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  online(@Query() query: { minutes?: string; limit?: string }) {
    return this.service.online(query);
  }

  @Get('traffic/chart')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  chart(@Query() query: { userId?: string; days?: string }) {
    return this.service.chart(query);
  }

  @Get('traffic/export.csv')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  async export(@Query() query: { userId?: string; from?: string; to?: string }, @Res() res: any) {
    sendCsv(res, 'traffic.csv', await this.service.exportCsv(query));
  }

  @Get('traffic')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.ADMIN)
  history(@Query() query: { userId?: string; page?: string; limit?: string }) {
    return this.service.history(query);
  }
}
