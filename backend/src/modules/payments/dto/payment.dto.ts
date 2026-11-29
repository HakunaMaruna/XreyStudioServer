// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsPositive, IsString,
  Max, MaxLength, Min, MinLength,
} from 'class-validator';

export class CreatePaymentDto {
  @IsString()
  userId: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  provider?: string;

  @IsOptional()
  @IsString()
  planId?: string;
}

export class CreatePlanDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @IsOptional() @IsString() @MaxLength(400) description?: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  price: number;

  @IsInt()
  @IsPositive()
  trafficGb: number;

  @IsInt()
  @IsPositive()
  durationDays: number;

  @IsOptional() @IsInt() @Min(0) @Max(10000) deviceLimit?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(200, { each: true }) features?: string[];
  @IsOptional() @IsBoolean() highlight?: boolean;
  @IsOptional() @IsInt() @Min(-1000) @Max(1000) sortOrder?: number;
}

export class UpdatePlanDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(400) description?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  price?: number;

  @IsOptional() @IsInt() @IsPositive() trafficGb?: number;
  @IsOptional() @IsInt() @IsPositive() durationDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(10000) deviceLimit?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(200, { each: true }) features?: string[];
  @IsOptional() @IsBoolean() highlight?: boolean;
  @IsOptional() @IsInt() @Min(-1000) @Max(1000) sortOrder?: number;
  @IsOptional() @IsBoolean() enabled?: boolean;
}
