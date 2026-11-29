// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

export type CloudFeature = 'BILLING' | 'DNS' | 'DOMAINS' | 'ASSIST' | 'CLUSTER';

type FeatureStatus = { feature: CloudFeature; active: boolean; until: string | null };

type ProStatus = {
  loading: boolean;
  configured: boolean;
  features: FeatureStatus[];
  /** True when the feature is available (or cloud gating is off). */
  has: (feature: CloudFeature) => boolean;
};

let cache: { at: number; configured: boolean; features: FeatureStatus[] } | null = null;
const TTL = 60_000;

/** Reads the tenant's PRO status once and caches it for a minute. */
export function usePro(): ProStatus {
  const [configured, setConfigured] = useState(cache?.configured ?? false);
  const [features, setFeatures] = useState<FeatureStatus[]>(cache?.features ?? []);
  const [loading, setLoading] = useState(!cache);

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ configured: boolean; features: FeatureStatus[] }>('/api/billing/cloud/status');
      cache = { at: Date.now(), configured: data.configured, features: data.features || [] };
      setConfigured(data.configured);
      setFeatures(data.features || []);
    } catch {
      // Not an admin, or endpoint unavailable: behave as fully enabled.
      setConfigured(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (cache && Date.now() - cache.at < TTL) return;
    load();
  }, [load]);

  const has = (feature: CloudFeature) => {
    if (!configured) return true;
    const row = features.find((item) => item.feature === feature);
    return Boolean(row?.active);
  };

  return { loading, configured, features, has };
}

/** Feature labels shared by the overlay and the cabinet. */
export const PRO_FEATURE_LABEL: Record<CloudFeature, { ru: string; en: string }> = {
  BILLING: { ru: 'Биллинг и тарифы', en: 'Billing & plans' },
  DNS: { ru: 'Свой DNS-сервер (PowerDNS)', en: 'Own DNS server (PowerDNS)' },
  DOMAINS: { ru: 'Авто-домены нод', en: 'Node auto-domains' },
  ASSIST: { ru: 'Удалённый помощник', en: 'Remote assistant' },
  CLUSTER: { ru: 'Кластер и HA', en: 'Cluster & HA' },
};
