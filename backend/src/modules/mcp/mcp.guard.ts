// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { createHash, timingSafeEqual } from 'crypto';
import { getJwtSecret } from '../../common/env';
import { McpActor } from './mcp-plan.service';
import { hashRemoteAssistToken } from '../remote-assist/signature';

@Injectable()
export class McpGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const bearer = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '');
    const mcpToken = String(req.headers?.['x-mcp-token'] || '');
    const expected = process.env.MCP_TOKEN || '';

    if (expected) {
      for (const candidate of [mcpToken, bearer]) {
        if (candidate && this.matches(candidate, expected)) {
          req.mcpActor = await this.actorFromMcpToken(candidate);
          return true;
        }
      }
    }

    // Короткоживущий токен удалённого помощника: не JWT и не пароль пользователя.
    if (bearer) {
      const session = await this.prisma.remoteAssistSession.findUnique({
        where: { tokenHash: hashRemoteAssistToken(bearer) },
        select: { id: true, actorEmail: true, organizationId: true, scope: true, status: true, expiresAt: true },
      });
      if (session && session.status === 'ACTIVE' && session.expiresAt.getTime() > Date.now()) {
        const scope = (session.scope || {}) as { panel?: boolean; nodes?: boolean; root?: boolean };
        if (scope.panel !== false) {
          req.mcpActor = {
            userId: `remote-assist:${session.id}`,
            email: session.actorEmail,
            role: Role.ADMIN,
            organizationId: session.organizationId,
            isOwner: false,
          };
          req.remoteAssistSessionId = session.id;
          req.remoteAssistScope = scope;
          return true;
        }
      }
    }

    // Support ticket agent grant (MCP): scoped, revocable, ticket-bound.
    if (bearer.startsWith('xssg_')) {
      const grant = await this.prisma.supportAgentGrant.findUnique({
        where: { tokenHash: createHash('sha256').update(bearer).digest('hex') },
        include: { ticket: { select: { id: true, organizationId: true, status: true } } },
      });
      if (grant && !grant.revokedAt && grant.expiresAt.getTime() > Date.now() && grant.ticket.status !== 'CLOSED') {
        const scope = (grant.scope || {}) as { panel?: boolean; nodes?: boolean; root?: boolean };
        if (scope.panel !== false) {
          await this.prisma.supportAgentGrant.update({ where: { id: grant.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
          req.mcpActor = {
            userId: `support-grant:${grant.id}`,
            email: `agent:${grant.name}`,
            role: Role.ADMIN,
            organizationId: grant.ticket.organizationId,
            isOwner: false,
          };
          req.remoteAssistSessionId = grant.ticketId;
          req.remoteAssistScope = scope;
          return true;
        }
      }
    }

    if (bearer) {
      let payload: { type?: string; sub?: string; email?: string; role?: string; orgId?: string | null } | undefined;
      try {
        payload = await this.jwt.verifyAsync(bearer, {
          secret: getJwtSecret(),
          issuer: 'xreystudio',
          audience: 'xrey-panel',
          algorithms: ['HS256'],
        });
      } catch {
        // fall through to 401
      }
      if (payload && payload.type !== 'refresh' && payload.role === Role.ADMIN) {
        const userId = String(payload.sub ?? '');
        if (!userId) throw new UnauthorizedException('MCP JWT has no subject');
        const actor = await this.prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, role: true, organizationId: true, status: true, expiresAt: true },
        });
        if (!actor || actor.status !== 'ACTIVE' || actor.role !== Role.ADMIN ||
            (actor.expiresAt && actor.expiresAt.getTime() < Date.now())) {
          throw new UnauthorizedException('MCP admin account is unavailable');
        }
        req.mcpActor = {
          userId: actor.id,
          email: actor.email,
          role: actor.role,
          organizationId: actor.organizationId,
          isOwner: true,
        };
        return true;
      }
    }
    throw new UnauthorizedException('MCP token or admin JWT required');
  }

  /** An MCP token is an owner credential: derive a stable, non-impersonated actor id from it. */
  private async actorFromMcpToken(token: string): Promise<McpActor> {
    const fingerprint = createHash('sha256').update(token, 'utf8').digest('hex');
    return {
      userId: `mcp-token:${fingerprint}`,
      role: Role.ADMIN,
      email: 'mcp-token',
      isOwner: true,
    };
  }

  private matches(actual: string, expected: string) {
    const a = Buffer.from(actual);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
