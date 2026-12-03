// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { Role } from '@prisma/client';
import { Response } from 'express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { randomBytes } from 'crypto';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CreateAgentGrantDto, CreateSupportMessageDto, CreateTicketDto, UpdateTicketDto } from './dto/support.dto';
import { SupportService } from './support.service';

@Controller('support')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.ADMIN, Role.OPERATOR)
export class SupportController {
  constructor(private readonly service: SupportService) {}

  @Get('tickets')
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.service.list(user, status);
  }

  @Post('tickets')
  create(@CurrentUser() user: AuthUser, @Body() body: CreateTicketDto) {
    return this.service.create(user, body);
  }

  @Get('tickets/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.get(user, id);
  }

  @Patch('tickets/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: UpdateTicketDto) {
    return this.service.update(user, id, body);
  }

  @Get('tickets/:id/messages')
  messages(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.messages(user, id);
  }

  @Post('tickets/:id/messages')
  postMessage(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: CreateSupportMessageDto) {
    return this.service.postMessage(user, id, body);
  }

  @Get('tickets/:id/grants')
  grants(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.listGrants(user, id);
  }

  @Post('tickets/:id/grants')
  createGrant(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: CreateAgentGrantDto) {
    return this.service.createGrant(user, id, body);
  }

  @Post('tickets/:id/grants/:grantId/revoke')
  revokeGrant(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('grantId') grantId: string) {
    return this.service.revokeGrant(user, id, grantId);
  }

  @Post('tickets/:id/attachments')
  @UseInterceptors(FileInterceptor('file', {
    storage: diskStorage({
      destination: (_req, _file, cb) => {
        const dir = join(process.env.APP_UPLOAD_DIR || '/app/uploads', 'support');
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        cb(null, dir);
      },
      filename: (_req, file, cb) => {
        const safeExt = extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) || '';
        cb(null, `${Date.now()}-${randomBytes(8).toString('hex')}${safeExt}`);
      },
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
  }))
  async uploadAttachment(@CurrentUser() user: AuthUser, @Param('id') id: string, @UploadedFile() file: any) {
    if (!file) throw new BadRequestException('File is required');
    await this.service.get(user, id); // access check
    return {
      name: String(file.originalname || file.filename).slice(0, 255),
      url: `/api/support/attachments/${file.filename}`,
      size: Number(file.size || 0),
      mime: String(file.mimetype || 'application/octet-stream').slice(0, 120),
    };
  }

  @Get('attachments/:file')
  async downloadAttachment(@CurrentUser() user: AuthUser, @Param('file') file: string, @Res() res: Response) {
    // any authenticated support user can download by filename; filenames are random
    const safe = String(file || '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!safe || safe !== file) throw new BadRequestException('Invalid file');
    const full = join(process.env.APP_UPLOAD_DIR || '/app/uploads', 'support', safe);
    if (!existsSync(full)) throw new BadRequestException('File not found');
    return res.sendFile(full);
  }
}
