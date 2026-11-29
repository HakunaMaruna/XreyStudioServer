// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { IsEmail, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** Public checkout: a plan id plus either an email (new customer) or a subscription token. */
export class PublicCheckoutDto {
  @IsString()
  @MaxLength(64)
  planId: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  token?: string;

  @IsOptional()
  @IsIn(['oneoff', 'recurring'])
  mode?: 'oneoff' | 'recurring';
}
