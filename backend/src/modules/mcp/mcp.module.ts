// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule } from '../config/config.module';
import { SnapshotsModule } from '../snapshots/snapshots.module';
import { SettingsModule } from '../settings/settings.module';
import { getJwtSecret } from '../../common/env';
import { McpController } from './mcp.controller';
import { McpGuard } from './mcp.guard';
import { McpPlanService } from './mcp-plan.service';
import { McpService } from './mcp.service';

@Module({
  imports: [JwtModule.register({ secret: getJwtSecret() }), ConfigModule, SnapshotsModule, SettingsModule],
  controllers: [McpController],
  providers: [McpService, McpPlanService, McpGuard],
  exports: [McpService, McpPlanService],
})
export class McpModule {}
