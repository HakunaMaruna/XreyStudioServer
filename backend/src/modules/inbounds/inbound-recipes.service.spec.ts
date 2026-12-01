// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { InboundRecipesService } from './inbound-recipes.service';

const pluginRecipes = {
  listForInbounds: jest.fn(async () => []),
} as any;

const prisma = {
  nodeDomain: {
    findFirst: jest.fn(async () => ({ fqdn: 'abc123.node.h2onetwork.pro' })),
  },
  inbound: {
    findMany: jest.fn(async (): Promise<any[]> => []),
    findFirst: jest.fn(async (): Promise<any> => null),
  },
  proxyChainHop: { findMany: jest.fn(async () => []) },
} as any;

describe('InboundRecipesService', () => {
  const service = new InboundRecipesService(prisma, pluginRecipes);

  beforeEach(() => jest.clearAllMocks());

  it('lists built-in and plugin recipes', async () => {
    pluginRecipes.listForInbounds.mockResolvedValueOnce([{
      id: 'plugin-recipe', name: 'Plugin', description: '', source: 'plugin', pluginId: 'com.example.p',
      protocol: 'vless', transport: 'tcp', security: 'reality', port: 4443, flow: 'xtls-rprx-vision',
      path: '', sni: '', settings: {}, generateKeys: true,
    }]);
    const rows = await service.list();
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining([
      'vless-reality-selfsni', 'vless-reality-alt', 'vless-reality-4436', 'vless-plain', 'vmess-ws', 'plugin-recipe',
    ]));
  });

  it.each(['vless-reality-selfsni', 'vless-reality-alt', 'vless-reality-4436'])(
    'generates complete Reality settings for %s', async (id) => {
      const dto: any = await service.prepare(id, { nodeId: 'n1', tag: 'Helsinki' });
      expect(dto).toMatchObject({
        protocol: 'vless', security: 'reality', flow: 'xtls-rprx-vision',
        sni: 'abc123.node.h2onetwork.pro',
      });
      expect(dto.settings.realityDest).toBe('127.0.0.1:8443');
      expect(dto.settings.realityServerNames).toEqual(['abc123.node.h2onetwork.pro']);
      expect(dto.settings.realityPrivateKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
      expect(dto.settings.realityPublicKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
      expect(dto.settings.realityShortIds[0]).toMatch(/^[0-9a-f]{16}$/);
    },
  );

  it('prepares non-Reality recipes without keys', async () => {
    const dto: any = await service.prepare('vmess-ws', { nodeId: 'n1' });
    expect(dto).toMatchObject({ protocol: 'vmess', transport: 'ws', security: 'none', path: '/ws' });
    expect(dto.settings.realityPrivateKey).toBeUndefined();
  });

  it('rejects an unknown recipe', async () => {
    await expect(service.prepare('missing', {})).rejects.toThrow('not found');
  });

  it('picks the next free published port when the recipe port is taken', async () => {
    prisma.inbound.findMany.mockResolvedValueOnce([{ id: 'w', tag: 'wizard-abc', port: 443, listen: '0.0.0.0' }]);
    const dto: any = await service.prepare('vless-reality-selfsni', { nodeId: 'n1' });
    expect(dto).toMatchObject({ port: 2054, autoPort: true, recipePort: 443, portBusyBy: 'wizard-abc' });
  });

  it('suffixes the tag instead of colliding with an existing inbound', async () => {
    prisma.inbound.findFirst.mockResolvedValueOnce({ id: 'x' });
    const dto: any = await service.prepare('vmess-ws', { nodeId: 'n1' });
    expect(dto.tag).toBe('vmess-ws-2');
  });

  it('requires a node for Reality recipes', async () => {
    await expect(service.prepare('vless-reality-selfsni', {})).rejects.toThrow('Select a node');
  });

  it('marks recipes whose port is taken on the node', async () => {
    prisma.inbound.findMany.mockResolvedValueOnce([{ id: 'w', tag: 'wizard-abc', port: 443, listen: '0.0.0.0' }]);
    const rows = await service.list('n1');
    expect(rows.find((r) => r.id === 'vless-reality-selfsni')?.portBusyBy).toBe('wizard-abc');
    expect(rows.find((r) => r.id === 'vless-reality-alt')?.portBusyBy).toBeNull();
  });
});
