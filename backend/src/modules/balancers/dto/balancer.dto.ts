// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional,
  IsString, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';

export class BalancerMemberDto {
  @IsOptional() @IsString() id?: string;

  @IsIn(['vless', 'vmess', 'trojan', 'shadowsocks', 'freedom', 'socks', 'http'])
  protocol: string;

  @IsOptional() @IsString() @MaxLength(253) address?: string;
  @IsOptional() @IsInt() @Min(1) @Max(65535) port?: number;
  @IsOptional() @IsString() @MaxLength(128) uuid?: string;
  @IsOptional() @IsString() @MaxLength(256) password?: string;
  @IsOptional() @IsString() @MaxLength(64) method?: string;
  @IsOptional() @IsIn(['none', 'tls', 'reality']) security?: string;
  @IsOptional() @IsString() @MaxLength(64) transport?: string;
  @IsOptional() @IsString() @MaxLength(253) sni?: string;
  @IsOptional() @IsString() @MaxLength(512) path?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{20,64}$/, { message: 'REALITY publicKey must be base64url' }) publicKey?: string;
  @IsOptional() @IsString() @Matches(/^[0-9a-fA-F]{0,16}$/, { message: 'REALITY shortId must be up to 16 hex chars' }) shortId?: string;
  @IsOptional() @IsString() @MaxLength(32) fingerprint?: string;
  @IsOptional() @IsIn(['', 'xtls-rprx-vision']) flow?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

export class CreateBalancerDto {
  @IsOptional() @IsIn(['observatory', 'burstObservatory']) observatoryMode?: string;
  @IsOptional() @IsString() @MaxLength(512) burstDestination?: string;
  @IsOptional() @IsInt() @Min(10) @Max(3600) burstIntervalSec?: number;
  @IsOptional() @IsInt() @Min(1) @Max(50) burstSampling?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) burstTimeoutSec?: number;
  @IsString() @MaxLength(120) name: string;
  @IsOptional() @IsIn(['random', 'roundRobin', 'leastPing', 'leastLoad']) strategy?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsString() @MaxLength(80) fallbackTag?: string;
  @IsOptional() @IsString() @MaxLength(512) probeUrl?: string;
  @IsOptional() @IsInt() @Min(10) @Max(3600) probeIntervalSec?: number;
  @IsOptional() @IsObject() rule?: Record<string, unknown>;
  @IsArray() @ArrayMaxSize(32) @ValidateNested({ each: true }) @Type(() => BalancerMemberDto) members: BalancerMemberDto[];
  /**
   * Nodes that get a freshly created client-facing entry inbound. Clients
   * connect to those, the balancer routes their traffic to the members.
   */
  @IsOptional() @IsArray() @ArrayMaxSize(16) @IsString({ each: true }) entryNodeIds?: string[];
  @IsOptional() @IsString() organizationId?: string | null;
}

/** One-shot creation: entry inbounds plus members imported from the chosen nodes. */
export class QuickBalancerDto {
  @IsString() @MaxLength(120) name: string;
  @IsOptional() @IsIn(['random', 'roundRobin', 'leastPing', 'leastLoad']) strategy?: string;
  /** Exit nodes: their inbounds become the balancer members. */
  @IsArray() @ArrayMaxSize(16) @IsString({ each: true }) nodeIds: string[];
  /** Where clients connect; defaults to every node above. */
  @IsOptional() @IsArray() @ArrayMaxSize(16) @IsString({ each: true }) entryNodeIds?: string[];
  @IsOptional() @IsString() organizationId?: string | null;
}

export class UpdateBalancerDto {
  @IsOptional() @IsIn(['observatory', 'burstObservatory']) observatoryMode?: string;
  @IsOptional() @IsString() @MaxLength(512) burstDestination?: string;
  @IsOptional() @IsInt() @Min(10) @Max(3600) burstIntervalSec?: number;
  @IsOptional() @IsInt() @Min(1) @Max(50) burstSampling?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) burstTimeoutSec?: number;
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsIn(['random', 'roundRobin', 'leastPing', 'leastLoad']) strategy?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsString() @MaxLength(80) fallbackTag?: string;
  @IsOptional() @IsString() @MaxLength(512) probeUrl?: string;
  @IsOptional() @IsInt() @Min(10) @Max(3600) probeIntervalSec?: number;
  @IsOptional() @IsObject() rule?: Record<string, unknown>;
  @IsArray() @ArrayMaxSize(32) @ValidateNested({ each: true }) @Type(() => BalancerMemberDto) members?: BalancerMemberDto[];
  @IsOptional() @IsString() organizationId?: string | null;
}

export class ValidateBalancerDto {
  @IsObject()
  balancer: Record<string, unknown>;
}

export class ParseBalancerSourceDto {
  @IsString()
  @MaxLength(20000)
  source: string;
}

export class BalancerNodeSelectionDto {
  @IsString()
  @MaxLength(64)
  nodeId: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  inboundId?: string;
}

export class ImportBalancerNodesDto {
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => BalancerNodeSelectionDto)
  selections: BalancerNodeSelectionDto[];
}
