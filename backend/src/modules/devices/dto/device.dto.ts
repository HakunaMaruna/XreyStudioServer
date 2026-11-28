// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class AddDeviceDto {
  @IsUUID('4')
  userId: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'hwid must not be blank' })
  @MaxLength(256)
  hwid: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;
}

export class BindDeviceDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'token must not be blank' })
  @MaxLength(512)
  token: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'hwid must not be blank' })
  @MaxLength(256)
  hwid: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;
}
