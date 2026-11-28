// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { PluginPackage } from '../plugin-package';

/** Metadata around a signed plugin package; the package itself is checked by validatePackage(). */
export class PublishPluginDto {
  @IsObject()
  pkg: PluginPackage;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  author?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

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

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  changelog?: string;
}
