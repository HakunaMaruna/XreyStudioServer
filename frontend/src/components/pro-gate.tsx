// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { ReactNode } from 'react';

/**
 * PRO gating removed in the open-core edition: every feature is available, so
 * this component just renders its children.
 */
export function ProGate({
  children,
}: {
  feature?: string;
  title?: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return <>{children}</>;
}
