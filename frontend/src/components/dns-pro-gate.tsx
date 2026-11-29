// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { ProGate } from './pro-gate';

/** DNS is free by default; set NEXT_PUBLIC_DNS_PRO_GATING=true to restore the PRO gate. */
export function DnsProGate({ title, children }: { title: string; children: React.ReactNode }) {
  if (process.env.NEXT_PUBLIC_DNS_PRO_GATING !== 'true') return <>{children}</>;
  return <ProGate feature="DNS" title={title}>{children}</ProGate>;
}
