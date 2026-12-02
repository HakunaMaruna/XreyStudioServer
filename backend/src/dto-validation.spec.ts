// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateBalancerDto } from './modules/balancers/dto/balancer.dto';
import { AddDeviceDto, BindDeviceDto } from './modules/devices/dto/device.dto';
import { CreateNodeDto, UpdateNodeDto } from './modules/nodes/dto/node.dto';
import { CreateSquadDto, SquadMembersDto, UpdateSquadDto } from './modules/squads/dto/squad.dto';
import { CreateTemplateDto } from './modules/subscription-templates/dto/template.dto';
import { PublishPluginDto } from './modules/plugins/dto/publish-plugin.dto';
import { StorePublishDto } from './modules/store/dto/store-publish.dto';
import { TrafficReportDto } from './modules/traffic/dto/traffic.dto';
import { RemoteAssistRequestDto } from './modules/remote-assist/dto/remote-assist.dto';

function errors(dto: new () => object, value: unknown) {
  return validateSync(plainToInstance(dto, value, { enableImplicitConversion: false }));
}

describe('DTO validation for user-supplied payloads', () => {
  it('allows a balancer toggle without resending members', () => {
    expect(errors(UpdateBalancerDto, { enabled: false })).toHaveLength(0);
    expect(errors(UpdateBalancerDto, { members: [{ protocol: 'vless' }] })).toHaveLength(0);
    expect(errors(UpdateBalancerDto, { members: [{ protocol: 'invalid' }] })).toHaveLength(1);
  });

  it('rejects malformed device bindings', () => {
    expect(errors(AddDeviceDto, { userId: 'not-a-uuid', hwid: 'abc' })).toHaveLength(1);
    expect(errors(AddDeviceDto, { userId: 'eb07edf8-5fdd-450d-8a28-276cf0064ee5', hwid: '  ' })).toHaveLength(1);
    expect(errors(AddDeviceDto, { userId: 'eb07edf8-5fdd-450d-8a28-276cf0064ee5', hwid: 'abc' })).toHaveLength(0);
    expect(errors(BindDeviceDto, { token: '', hwid: 'abc' })).toHaveLength(1);
  });

  it('rejects malformed squad payloads but accepts a full update', () => {
    expect(errors(CreateSquadDto, {})).toHaveLength(1);
    expect(errors(CreateSquadDto, { name: 'x', trafficLimit: -1 })).toHaveLength(1);
    expect(errors(CreateSquadDto, { name: 'x', expiresAt: 'tomorrow' })).toHaveLength(1);
    expect(errors(CreateSquadDto, { name: 'x', expiresAt: '2030-01-02T03:04:05.000Z', trafficLimit: 1000 })).toHaveLength(0);
    expect(errors(UpdateSquadDto, { enabled: false, expiresAt: null, subscriptionTemplateId: null })).toHaveLength(0);
    expect(errors(SquadMembersDto, { userIds: ['nope'] })).toHaveLength(1);
  });

  it('requires template name and title', () => {
    expect(errors(CreateTemplateDto, { name: 'x' })).toHaveLength(1);
    expect(errors(CreateTemplateDto, { name: 'x', title: 'y', instructions: { a: 1 } })).toHaveLength(0);
  });

  it('requires a package object when publishing a plugin', () => {
    expect(errors(PublishPluginDto, {})).toHaveLength(1);
    expect(errors(PublishPluginDto, { pkg: {} })).toHaveLength(0);
    expect(errors(StorePublishDto, { slug: 'x', name: 'x', author: 'x' })).toHaveLength(2);
  });

  it('validates node addresses, ports and agent URLs on update', () => {
    expect(errors(UpdateNodeDto, { address: 'http://evil.test' })).toHaveLength(1);
    expect(errors(UpdateNodeDto, { agentUrl: 'ftp://evil.test' })).toHaveLength(1);
    expect(errors(UpdateNodeDto, { port: 70000 })).toHaveLength(1);
    expect(errors(UpdateNodeDto, { address: '203.0.113.10', port: 9090, agentUrl: 'http://203.0.113.10:9090' })).toHaveLength(0);
    expect(errors(CreateNodeDto, { name: 'n', address: '127.0.0.1' })).toHaveLength(0);
  });

  it('requires a signed HTTPS request body for remote assist', () => {
    const valid = {
      requestId: 'eb07edf8-5fdd-450d-8a28-276cf0064ee5',
      sessionId: 'b300ae4a-0ce9-4fee-8182-37c74b776105',
      callbackUrl: 'https://panel.example/api/mcp',
      tenantPanelUrl: 'https://panel.example',
      scope: { panel: true, nodes: false, root: false },
      requestedBy: { userId: 'eb07edf8-5fdd-450d-8a28-276cf0064ee5', email: 'admin@example.com', organizationId: null },
      expiresAt: '2030-01-01T00:00:00.000Z',
      nonce: 'abc',
      timestamp: 1795889000000,
      signature: 'aa'.repeat(32),
    };
    expect(errors(RemoteAssistRequestDto, valid)).toHaveLength(0);
    expect(errors(RemoteAssistRequestDto, { ...valid, callbackUrl: 'http://panel.example/api/mcp' })).toHaveLength(1);
    expect(errors(RemoteAssistRequestDto, { ...valid, timestamp: 0 })).toHaveLength(1);
  });

  it('validates traffic report periods and bounds', () => {
    expect(errors(TrafficReportDto, { entries: [], period: '2026-13' })).toHaveLength(1);
    expect(errors(TrafficReportDto, { entries: [], period: '2026-11' })).toHaveLength(0);
    expect(errors(TrafficReportDto, { entries: Array.from({ length: 10001 }, () => ({ email: 'a@b.c', up: 1 })) })).toHaveLength(1);
  });
});
