// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'crypto';
import { PasswordService } from '../../common/password.service';
import { TokenRevocationService } from './token-revocation.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { getJwtSecret } from '../../common/env';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private passwords: PasswordService,
    private revocation: TokenRevocationService,
  ) {}

  async hashPassword(password: string) {
    return this.passwords.hash(password);
  }

  async verifyPassword(password: string, stored: string) {
    return this.passwords.verify(password, stored);
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private async issueTokens(user: {
    id: string;
    email: string;
    role: string;
    organizationId: string | null;
  }) {
    const payload = {
      sub: user.id,
      role: user.role,
      orgId: user.organizationId,
    };
    const accessJti = randomBytes(16).toString('hex');
    const accessToken = await this.jwt.signAsync({ ...payload, jti: accessJti }, { expiresIn: '5m' });
    const refreshToken = await this.jwt.signAsync(
      { ...payload, type: 'refresh', jti: randomBytes(16).toString('hex') },
      { expiresIn: '7d' },
    );
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: this.hashToken(refreshToken),
        expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      },
    });
    return {
      accessToken,
      refreshToken,
      user: { id: user.id, email: user.email, role: user.role, organizationId: user.organizationId },
    };
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!user || !(await this.verifyPassword(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException('User is not active');
    }
    if (user.expiresAt && user.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Subscription expired');
    }
    return this.issueTokens(user);
  }

  async refresh(refreshToken: string) {
    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (payload.type !== 'refresh') throw new UnauthorizedException('Invalid token type');

    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.hashToken(refreshToken) },
    });
    if (!stored || stored.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Refresh token expired');
    }
    // Single use: two parallel refreshes must not both mint a new session.
    const revoked = await this.prisma.refreshToken.deleteMany({ where: { id: stored.id } });
    if (revoked.count !== 1) {
      throw new UnauthorizedException('Refresh token already used');
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('User unavailable');
    if (user.expiresAt && user.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Subscription expired');
    }
    return this.issueTokens(user);
  }

  async logout(refreshToken: string, accessToken?: string) {
    const hash = this.hashToken(refreshToken);
    await this.prisma.refreshToken.deleteMany({ where: { tokenHash: hash } });
    if (accessToken) {
      try {
        const decoded: any = await this.jwt.verifyAsync(accessToken, {
          secret: getJwtSecret(),
          issuer: 'xreystudio',
          audience: 'xrey-panel',
          algorithms: ['HS256'],
        });
        if (decoded && typeof decoded.jti === 'string' && Number.isFinite(decoded.exp)) {
          await this.revocation.revoke(decoded.jti, Number(decoded.exp) * 1000);
        }
      } catch {
        // An invalid access token cannot revoke another session's jti.
      }
    }
    return { success: true };
  }

  async me(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        trafficLimit: true,
        trafficUsed: true,
        expiresAt: true,
        organizationId: true,
        createdAt: true,
      },
    });
  }
}
