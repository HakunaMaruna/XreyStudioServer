// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Module } from '@nestjs/common';
import { ClusterController } from './cluster.controller';

@Module({
  controllers: [ClusterController],
})
export class ClusterStatusModule {}
