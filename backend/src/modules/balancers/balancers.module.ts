// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { BalancersController } from './balancers.controller';
import { BalancersService } from './balancers.service';

@Module({
  imports: [forwardRef(() => ConfigModule)],
  controllers: [BalancersController],
  providers: [BalancersService],
  exports: [BalancersService],
})
export class BalancersModule {}
