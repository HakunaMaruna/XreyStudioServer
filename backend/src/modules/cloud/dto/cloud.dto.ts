// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class CloudRegisterDto {
  @IsEmail() @MaxLength(254) email: string;
  @IsString() @MinLength(8) @MaxLength(128) password: string;
  @IsOptional() @IsString() @MaxLength(120) name?: string;
}

export class CloudLoginDto {
  @IsEmail() @MaxLength(254) email: string;
  @IsString() @MinLength(1) @MaxLength(128) password: string;
}

export class CloudCheckoutDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(1_000_000) amount: number;
}

export class CloudPurchaseDto {
  @IsOptional() @IsIn(['BILLING', 'DNS', 'DOMAINS', 'ASSIST', 'CLUSTER']) feature?: 'BILLING' | 'DNS' | 'DOMAINS' | 'ASSIST' | 'CLUSTER';
  @IsOptional() @IsInt() @Min(1) @Max(3650) days?: number;
  @IsOptional() @IsString() @MaxLength(64) planId?: string;
}

export class CloudMessageDto {
  @IsString() @MinLength(1) @MaxLength(4000) body: string;
}

export class CloudLinkStartDto {
  @IsString() @MinLength(6) @MaxLength(128) installationId: string;
}

export class CloudLinkClaimDto {
  @IsString() @MinLength(6) @MaxLength(128) code: string;
  @IsString() @MinLength(6) @MaxLength(128) installationId: string;
  @IsOptional() @IsString() @MaxLength(512) panelUrl?: string;
}

export class CloudGrantDto {
  @IsIn(['BILLING', 'DNS', 'DOMAINS', 'ASSIST', 'CLUSTER']) feature: 'BILLING' | 'DNS' | 'DOMAINS' | 'ASSIST' | 'CLUSTER';
  @IsInt() @Min(1) @Max(3650) days: number;
}

export class CloudCreditDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(1_000_000) amount: number;
}

export class CloudStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED']) status: 'ACTIVE' | 'SUSPENDED';
}
