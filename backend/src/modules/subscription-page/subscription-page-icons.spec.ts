// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sharp from 'sharp';

describe('subscription page app icons', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xss-icons-'));
  let service: any;

  beforeAll(async () => {
    process.env.APP_UPLOAD_DIR = dir;
    jest.resetModules();
    const { SubscriptionPageService } = await import('./subscription-page.service');
    service = new SubscriptionPageService({} as any);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('resizes PNG/JPEG/WebP/GIF data URLs to a 128x128 WebP', async () => {
    const source = await sharp({
      create: { width: 300, height: 100, channels: 3, background: '#ff0000' },
    }).png().toBuffer();
    const url = await service.storeIcon(`data:image/png;base64,${source.toString('base64')}`);
    expect(url).toMatch(/^\/api\/subscription-page\/icons\/[0-9a-f-]+\.webp$/);
    const stored = await service.icon(url.split('/').pop());
    const meta = await sharp(stored.data).metadata();
    expect(meta.width).toBe(128);
    expect(meta.height).toBe(128);
    expect(meta.format).toBe('webp');
  });

  it('rejects SVG and oversized payloads', async () => {
    await expect(service.storeIcon('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).rejects.toThrow();
    await expect(service.storeIcon(`data:image/png;base64,${'A'.repeat(9 * 1024 * 1024)}`)).rejects.toThrow();
  });
});
