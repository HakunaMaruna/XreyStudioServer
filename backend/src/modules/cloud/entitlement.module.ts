// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Module } from '@nestjs/common';
import { EntitlementService } from './entitlement.service';
import { CloudFeatureGuard } from './cloud-feature.guard';

/** PRO-гейтинг на tenant-панели. Безопасен для импорта любым модулем. */
@Module({
  providers: [EntitlementService, CloudFeatureGuard],
  exports: [EntitlementService, CloudFeatureGuard],
})
export class EntitlementModule {}
