// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { StoreModule } from './modules/store/store.module';

async function bootstrap() {
  const app = await NestFactory.create(StoreModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  const origins = (process.env.STORE_CORS_ORIGIN || '')
    .split(',').map((v) => v.trim().replace(/\/$/, '')).filter(Boolean);
  app.enableCors({
    origin: origins.length ? origins : process.env.NODE_ENV === 'production' ? false : true,
    credentials: false,
  });
  await app.listen(Number(process.env.STORE_PORT || 3012));
}
bootstrap();
