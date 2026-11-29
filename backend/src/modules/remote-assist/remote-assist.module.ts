// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SettingsModule } from '../settings/settings.module';
import { PrismaModule } from '../../prisma/prisma.service';
import { EntitlementModule } from '../cloud/entitlement.module';
import { McpModule } from '../mcp/mcp.module';
import { RemoteAssistController } from './remote-assist.controller';
import { RemoteAssistService } from './remote-assist.service';

@Module({
  imports: [PrismaModule, SettingsModule, NotificationsModule, AuditModule, EntitlementModule, McpModule],
  controllers: [RemoteAssistController],
  providers: [RemoteAssistService],
  exports: [RemoteAssistService],
})
export class RemoteAssistModule {}
