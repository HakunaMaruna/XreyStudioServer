// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EntitlementService, CloudFeature } from './entitlement.service';

export const FEATURE_KEY = 'cloud-required-feature';
/** Gate a controller/route behind a PRO feature (no-op when cloud is unset). */
export const RequireFeature = (feature: CloudFeature) => SetMetadata(FEATURE_KEY, feature);

@Injectable()
export class CloudFeatureGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlement: EntitlementService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<CloudFeature | undefined>(FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!feature) return true;
    // DNS gating is disabled by default; enable with DNS_PRO_GATING_ENABLED=true.
    if (feature === 'DNS' && process.env.DNS_PRO_GATING_ENABLED !== 'true') return true;
    await this.entitlement.assertFeature(feature);
    return true;
  }
}
