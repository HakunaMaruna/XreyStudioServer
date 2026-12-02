// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { InboundRecipesService } from '../inbounds/inbound-recipes.service';
import { PluginsModule } from '../plugins/plugins.module';
import { BalancersController } from './balancers.controller';
import { BalancersService } from './balancers.service';

@Module({
  imports: [forwardRef(() => ConfigModule), PluginsModule],
  controllers: [BalancersController],
  // A local instance keeps the quick setup self-contained: it only needs
  // Prisma (global) and PluginRecipeService (exported by PluginsModule).
  providers: [BalancersService, InboundRecipesService],
  exports: [BalancersService],
})
export class BalancersModule {}
