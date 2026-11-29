// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { assertNotPanelHost, isPanelHost } from './panel-host';

describe('panel host guard', () => {
  afterEach(() => {
    delete process.env.ALLOW_PANEL_SELF_AGENT;
    delete process.env.PANEL_URL;
  });

  it('rejects loopback and the panel host address', async () => {
    expect(await isPanelHost('127.0.0.1')).toBe(true);
    expect(await isPanelHost('localhost')).toBe(true);
    expect(await isPanelHost('http://127.0.0.1:9090')).toBe(true);
    delete process.env.PANEL_URL;
    process.env.PANEL_URL = 'https://panel.example.com';
    expect(await isPanelHost('panel.example.com')).toBe(true);
  });

  it('allows unrelated public addresses', async () => {
    expect(await isPanelHost('203.0.113.10')).toBe(false);
    await expect(assertNotPanelHost('203.0.113.10')).resolves.toBeUndefined();
  });

  it('can be relaxed for local development', async () => {
    process.env.ALLOW_PANEL_SELF_AGENT = 'true';
    expect(await isPanelHost('127.0.0.1')).toBe(false);
    await expect(assertNotPanelHost('127.0.0.1')).resolves.toBeUndefined();
  });
});
