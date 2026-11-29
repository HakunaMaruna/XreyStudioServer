// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Type } from 'class-transformer';
import {
  IsBoolean, IsEmail, IsInt, IsNotEmpty, IsObject, IsOptional,
  IsString, IsUrl, IsUUID, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { RemoteAssistSignedPayload } from '../signature';

export class RemoteAssistScopeDto {
  @IsOptional()
  @IsBoolean()
  panel?: boolean;

  @IsOptional()
  @IsBoolean()
  nodes?: boolean;

  @IsOptional()
  @IsBoolean()
  root?: boolean;
}

export class ApproveRequestDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => RemoteAssistScopeDto)
  scope?: RemoteAssistScopeDto;
}

export class SendMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  text: string;
}

export class AssistantMessageDto extends SendMessageDto {
  @IsUUID('4')
  sessionId: string;
}

export class CreateRemoteAssistSessionDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => RemoteAssistScopeDto)
  scope?: RemoteAssistScopeDto;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @IsOptional()
  @IsInt()
  @Min(15 * 60 * 1000)
  ttlMs?: number;
}

export class RemoteAssistRequesterDto {
  @IsUUID('4')
  userId: string;

  @IsEmail()
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  organizationId: string | null;
}

/** Тело, которое tenant подписывает и отправляет на master. */
export class RemoteAssistRequestDto implements RemoteAssistSignedPayload {
  @IsUUID('4')
  requestId: string;

  @IsUUID('4')
  sessionId: string;

  @IsUrl({ require_tld: false, require_protocol: true, protocols: ['https'] })
  callbackUrl: string;

  @IsUrl({ require_tld: false, require_protocol: true, protocols: ['https'] })
  tenantPanelUrl: string;

  @IsObject()
  scope: { panel: boolean; nodes: boolean; root: boolean };

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  @ValidateNested()
  @Type(() => RemoteAssistRequesterDto)
  requestedBy: RemoteAssistRequesterDto;

  @IsString()
  @IsNotEmpty()
  expiresAt: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  nonce: string;

  @IsInt()
  @Min(1)
  timestamp: number;

  @IsString()
  @MaxLength(128)
  signature: string;
}

export class ApprovePlanDto {
  // Owner-only MCP_APPROVAL_TOKEN, entered explicitly in the panel UI.
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  approvalToken: string;
}
