// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { IsBoolean, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/** Panel form for RollyPay credentials. Empty string clears a stored value. */
export class UpdateBillingSettingsDto {
  @IsOptional() @IsString() @MaxLength(256) ROLLYPAY_API_KEY?: string;
  @IsOptional() @IsString() @MaxLength(256) ROLLYPAY_SIGNING_SECRET?: string;
  @IsOptional() @IsString() @MaxLength(128) ROLLYPAY_TERMINAL_ID?: string;
  @IsOptional() @IsString() @MaxLength(256) ROLLYPAY_BASE_URL?: string;
  @IsOptional() @IsString() @MaxLength(8) ROLLYPAY_TEST?: string;
}
