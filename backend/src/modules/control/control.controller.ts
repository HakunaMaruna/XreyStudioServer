// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiTokenGuard, ApiTokenUser, RequireScope } from '../api-tokens/api-token.guard';
import { ApiTokenScope } from '@prisma/client';
import type { ApiTokenContext } from '../api-tokens/api-tokens.service';
import { CloudFeatureGuard, RequireFeature } from '../cloud/cloud-feature.guard';
import { ControlService } from './control.service';
import { PluginCatalogService } from '../plugins/plugin-catalog.service';
import { AllocateDomainDto, AllocatePanelDomainDto, BindDomainDto, IssueCertificateDto } from './dto/control.dto';

@Controller('control')
@UseGuards(ApiTokenGuard)
@RequireScope('NODE_DOMAIN' as any)
export class ControlController {
  constructor(
    private readonly service: ControlService,
    private readonly catalog: PluginCatalogService,
  ) {}

  @Get('plugins/catalog')
  pluginCatalog() {
    return this.catalog.masterCatalog();
  }

  @Get('plugins/ratings/:slug')
  pluginRatings(@Param('slug') slug: string) {
    return this.catalog.storeRatings(slug);
  }

  @Post('plugins/ratings/:slug')
  pluginRate(@Param('slug') slug: string, @Body() body: { userId?: string; rating?: number; text?: string }) {
    return this.catalog.storeRate(slug, {
      userId: String(body.userId || ''),
      rating: Number(body.rating),
      text: body.text,
    });
  }

  @Get('plugins/revocations')
  pluginRevocations() {
    return this.catalog.revocations();
  }

  @Get('plugins/download/:id')
  pluginDownload(@Param('id') id: string) {
    return this.catalog.downloadUrl(id);
  }

  @Post('domains')
  @UseGuards(CloudFeatureGuard)
  @RequireFeature('DOMAINS')
  allocate(@Body() body: AllocateDomainDto, @ApiTokenUser() token: ApiTokenContext) {
    return this.service.allocate(body, token);
  }

  @Post('panel-domains')
  @RequireScope(ApiTokenScope.PANEL_DOMAIN)
  @UseGuards(CloudFeatureGuard)
  @RequireFeature('DOMAINS')
  allocatePanelDomain(@Body() body: AllocatePanelDomainDto, @ApiTokenUser() token: ApiTokenContext) {
    return this.service.allocatePanel(body, token);
  }

  @Patch('panel-domains/:id/address')
  @RequireScope(ApiTokenScope.PANEL_DOMAIN)
  @UseGuards(CloudFeatureGuard)
  @RequireFeature('DOMAINS')
  updatePanelDomainAddress(
    @Param('id') id: string,
    @Body() body: AllocatePanelDomainDto,
    @ApiTokenUser() token: ApiTokenContext,
  ) {
    return this.service.updatePanelAddress(id, body, token);
  }

  @Get('domains')
  @UseGuards(CloudFeatureGuard)
  @RequireFeature('DOMAINS')
  list(@ApiTokenUser() token: ApiTokenContext) {
    return this.service.list(token);
  }

  @Delete('domains/:id')
  @UseGuards(CloudFeatureGuard)
  @RequireFeature('DOMAINS')
  release(@Param('id') id: string, @ApiTokenUser() token: ApiTokenContext) {
    return this.service.release(id, token);
  }

  @Patch('domains/:id/bind')
  @UseGuards(CloudFeatureGuard)
  @RequireFeature('DOMAINS')
  bind(@Param('id') id: string, @Body() body: BindDomainDto, @ApiTokenUser() token: ApiTokenContext) {
    return this.service.bindNode(id, body.nodeId, token);
  }

  @Post('certificates')
  @UseGuards(CloudFeatureGuard)
  @RequireFeature('DOMAINS')
  issue(@Body() body: IssueCertificateDto, @ApiTokenUser() token: ApiTokenContext) {
    return this.service.issueCertificate(body.domainId, token);
  }
}
