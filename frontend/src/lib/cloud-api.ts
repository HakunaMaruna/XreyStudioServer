// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';

// Cloud (PRO) client. Talks to the master panel; credentials never leave the
// browser except to the cloud endpoint itself.

const CLOUD_BASE = (process.env.NEXT_PUBLIC_CLOUD_URL || '').replace(/\/$/, '');

export function cloudBase() {
  return CLOUD_BASE;
}

export function isCloudConfigured() {
  return Boolean(CLOUD_BASE);
}

function getToken() {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('xss_cloud_token') || '';
}

export function setCloudToken(token: string) {
  localStorage.setItem('xss_cloud_token', token);
}

export function clearCloudToken() {
  localStorage.removeItem('xss_cloud_token');
}

export function isCloudLoggedIn() {
  return Boolean(getToken());
}

async function request<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${CLOUD_BASE}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...((options.headers as Record<string, string>) || {}),
    },
  });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    const message = (data && (data.message || data.error)) || `Request failed (${res.status})`;
    const error = new Error(Array.isArray(message) ? message.join(', ') : message) as any;
    error.status = res.status;
    throw error;
  }
  return data as T;
}

export const cloudApi = {
  get: <T = any>(path: string) => request<T>(path),
  post: <T = any>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }),
};

/** Resolve the current installation id (generated once per browser/panel). */
export function installationId(): string {
  if (typeof window === 'undefined') return '';
  let id = localStorage.getItem('xss_installation_id');
  if (!id) {
    id = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    localStorage.setItem('xss_installation_id', id);
  }
  return id;
}
