// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PasswordModule } from '../../common/password.module';
import { PaymentsModule } from '../payments/payments.module';
import { BillingAdminController, BillingPublicController } from './billing.controller';
import { BillingService } from './billing.service';
import { BillingSettingsService } from './billing-settings.service';
import { RollyPayClient } from './rollypay.client';

@Module({
  imports: [AuditModule, PasswordModule, PaymentsModule],
  controllers: [BillingPublicController, BillingAdminController],
  providers: [BillingService, BillingSettingsService, RollyPayClient],
  exports: [BillingService, BillingSettingsService],
})
export class BillingModule {}
