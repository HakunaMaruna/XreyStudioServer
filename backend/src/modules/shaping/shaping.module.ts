// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { ShapingController } from './shaping.controller';
import { ShapingService } from './shaping.service';

@Module({
  imports: [ConfigModule],
  controllers: [ShapingController],
  providers: [ShapingService],
})
export class ShapingModule {}
