// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getJwtSecret } from '../../common/env';
import { BillingModule } from '../billing/billing.module';
import { EntitlementModule } from './entitlement.module';
import { CloudAdminController, CloudAccountController, CloudPublicController } from './cloud.controller';
import { CloudAuthGuard } from './cloud-auth.guard';
import { CloudService } from './cloud.service';

@Module({
  imports: [
    JwtModule.register({
      secret: getJwtSecret(),
      signOptions: { issuer: 'xreystudio' },
      verifyOptions: { issuer: 'xreystudio', algorithms: ['HS256'] },
    }),
    BillingModule,
  ],
  controllers: [CloudPublicController, CloudAccountController, CloudAdminController],
  providers: [CloudService, CloudAuthGuard],
  exports: [CloudService, CloudAuthGuard],
})
export class CloudModule {}
