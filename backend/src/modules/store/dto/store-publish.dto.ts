// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { StorePluginStatus } from '@prisma/client';
import { IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { PluginPackage } from '../../plugins/plugin-package';

export class StorePublishDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  slug: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  author: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  description: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  iconUrl?: string;

  @IsOptional()
  screenshots?: unknown;

  @IsObject()
  pkg: PluginPackage;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  changelog?: string;

  @IsOptional()
  @IsIn(Object.values(StorePluginStatus))
  status?: StorePluginStatus;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  adminToken?: string;
}
