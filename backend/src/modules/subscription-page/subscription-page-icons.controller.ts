// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Controller, Get, Header, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { SubscriptionPageService } from './subscription-page.service';

/** Public icon bytes for the subscription page; no JWT, no user data. */
@Controller('subscription-page')
export class SubscriptionPageIconsController {
  constructor(private readonly service: SubscriptionPageService) {}

  @Get('icons/:name')
  @Header('Content-Type', 'image/webp')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @Header('X-Content-Type-Options', 'nosniff')
  async icon(@Param('name') name: string, @Res() res: Response) {
    const icon = await this.service.icon(name);
    res.send(icon.data);
  }
}
