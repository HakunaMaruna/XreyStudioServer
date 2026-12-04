// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, Matches, MaxLength, Min, Max } from 'class-validator';

export class CreateNodeDto {
  @IsString()
  name: string;

  @Matches(/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$/, { message: 'invalid node address' })
  address: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @Matches(/^\d{1,3}(?:\.\d{1,3}){3}$/, { each: true, message: 'invalid extra IPv4 address' })
  extraIpv4Addresses?: string[];

  @IsOptional()
  @IsBoolean()
  extraIpv4InSubscription?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @Matches(/^https?:\/\//i, { message: 'agentUrl must use http or https' })
  @MaxLength(512)
  agentUrl?: string;

  @IsOptional()
  @IsString()
  organizationId?: string;

  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  jumpNodeId?: string;
}

export class UpdateNodeDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Matches(/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$/, { message: 'invalid node address' })
  address?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @Matches(/^\d{1,3}(?:\.\d{1,3}){3}$/, { each: true, message: 'invalid extra IPv4 address' })
  extraIpv4Addresses?: string[];

  @IsOptional()
  @IsBoolean()
  extraIpv4InSubscription?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @Matches(/^https?:\/\//i, { message: 'agentUrl must use http or https' })
  @MaxLength(512)
  agentUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizationId?: string;

  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  jumpNodeId?: string | null;

  @IsOptional()
  @IsBoolean()
  protectEntryIp?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  trafficRole?: string | null;
}

export class RegisterNodeDto {
  @IsString()
  nodeId: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  xrayVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  agentVersion?: string;
}

export class NodeMetricsDto {
  @IsOptional()
  @IsNumber()
  cpu?: number;

  @IsOptional()
  @IsNumber()
  ram?: number;

  @IsOptional()
  @IsNumber()
  disk?: number;

  @IsOptional()
  @IsNumber()
  trafficUp?: number;

  @IsOptional()
  @IsNumber()
  trafficDown?: number;

  @IsOptional()
  @IsInt()
  connections?: number;

  @IsOptional()
  @IsString()
  xray?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  configError?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  agentVersion?: string;
}
