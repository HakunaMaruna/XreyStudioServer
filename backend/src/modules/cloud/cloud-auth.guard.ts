// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  CanActivate, ExecutionContext, Injectable, SetMetadata, UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../prisma/prisma.service';

export type CloudUser = {
  accountId: string;
  email: string;
};

export const CurrentCloudUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CloudUser => ctx.switchToHttp().getRequest().cloudUser,
);

const PUBLIC_KEY = 'cloud-public';
/** Marks a cloud route as reachable without a cloud session. */
export const CloudPublic = () => SetMetadata(PUBLIC_KEY, true);

@Injectable()
export class CloudAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw new UnauthorizedException('Cloud token is required');

    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(token, { audience: 'xrey-cloud' });
    } catch {
      throw new UnauthorizedException('Invalid cloud token');
    }
    if (payload?.typ !== 'cloud' || !payload?.sub) throw new UnauthorizedException('Invalid cloud token');

    const account = await this.prisma.cloudAccount.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, status: true },
    });
    if (!account || account.status !== 'ACTIVE') throw new UnauthorizedException('Cloud account unavailable');

    req.cloudUser = { accountId: account.id, email: account.email } satisfies CloudUser;
    return true;
  }
}
