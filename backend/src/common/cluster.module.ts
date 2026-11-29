// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Global, Module } from '@nestjs/common';
import { ClusterService } from './cluster.service';
import { ClusterLockService } from './cluster-lock.service';

/** Роль процесса и распределённые аренды — доступны всем модулям. */
@Global()
@Module({
  providers: [ClusterService, ClusterLockService],
  exports: [ClusterService, ClusterLockService],
})
export class ClusterModule {}
