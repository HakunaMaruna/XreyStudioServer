// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { BadRequestException, Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { BillingSettingsService } from './billing-settings.service';

export type RollyPayPayment = {
  payment_id: string;
  order_id: string;
  status: string;
  pay_url: string;
  amount: string;
  payment_currency: string;
  expires_at?: string;
};

export type RollyPaySubscription = {
  id: string;
  state: string;
  billing_status: string;
  max_charge_amount_rub?: string;
  pay_url?: string;
};

export type RollyPayDebit = {
  id: string;
  status: string;
  amount_rub: string;
  failure_code?: string;
};

const DEFAULT_BASE = 'https://rollypay.io';
const REQUEST_TIMEOUT_MS = 10_000;
const WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Thin client for the RollyPay API (СБП / cards / crypto) plus webhook signature
 * verification. Credentials come from the panel settings (encrypted DB store,
 * falling back to env); the class is inert until an API key is present.
 */
@Injectable()
export class RollyPayClient {
  private readonly logger = new Logger(RollyPayClient.name);

  constructor(private readonly settings: BillingSettingsService) {}

  private async apiKey(): Promise<string> {
    const key = await this.settings.value('ROLLYPAY_API_KEY');
    if (!key) throw new InternalServerErrorException('ROLLYPAY_API_KEY is not configured');
    return key;
  }

  async isConfigured(): Promise<boolean> {
    return Boolean((await this.settings.value('ROLLYPAY_API_KEY')) && (await this.settings.value('ROLLYPAY_SIGNING_SECRET')));
  }

  async isTestMode(): Promise<boolean> {
    return (await this.settings.value('ROLLYPAY_TEST')) === 'true';
  }

  private async base(): Promise<string> {
    return ((await this.settings.value('ROLLYPAY_BASE_URL')) || DEFAULT_BASE).replace(/\/+$/, '');
  }

  private async request<T>(path: string, init: RequestInit, idempotencyKey?: string): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        'X-API-Key': await this.apiKey(),
        'X-Nonce': randomUUID(),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        ...((init.headers as Record<string, string>) || {}),
      };
      const res = await fetch(`${await this.base()}${path}`, { ...init, headers, signal: controller.signal });
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      if (!res.ok) {
        const message = data?.error || data?.message || `RollyPay request failed (${res.status})`;
        this.logger.warn(`RollyPay ${path} -> ${res.status}: ${message}`);
        throw new BadRequestException(message);
      }
      return data as T;
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        throw new InternalServerErrorException('RollyPay request timed out');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Create a one-off payment and return the checkout URL for the customer. */
  async createPayment(input: {
    amount: string;
    orderId: string;
    description?: string;
    successUrl?: string;
    failUrl?: string;
    metadata?: Record<string, unknown>;
  }): Promise<RollyPayPayment> {
    const terminalId = await this.settings.value('ROLLYPAY_TERMINAL_ID');
    return this.request<RollyPayPayment>('/api/v1/payments', {
      method: 'POST',
      body: JSON.stringify({
        amount: input.amount,
        payment_currency: 'RUB',
        order_id: input.orderId,
        ...(terminalId ? { terminal_id: terminalId } : {}),
        ...(input.description ? { description: input.description } : {}),
        ...(input.successUrl ? { success_redirect_url: input.successUrl } : {}),
        ...(input.failUrl ? { fail_redirect_url: input.failUrl } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...((await this.isTestMode()) ? { test: true } : {}),
      }),
    });
  }

  /** Create a reusable subscription whose account the customer binds in their bank. */
  async createSubscription(input: {
    payerId: string;
    displayAmountRub: string;
    displayInterval: 'month' | 'quarter' | 'half_year' | 'year';
    merchantRef?: string;
    description?: string;
    idempotencyKey: string;
  }): Promise<RollyPaySubscription> {
    const terminalId = await this.settings.value('ROLLYPAY_TERMINAL_ID');
    return this.request<RollyPaySubscription>('/api/v1/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        ...(terminalId ? { terminal_id: terminalId } : {}),
        payer_id: input.payerId,
        display_amount_rub: input.displayAmountRub,
        display_interval: input.displayInterval,
        ...(input.merchantRef ? { merchant_subscription_ref: input.merchantRef } : {}),
        ...(input.description ? { description: input.description } : {}),
      }),
    }, input.idempotencyKey);
  }

  getSubscription(id: string): Promise<RollyPaySubscription> {
    return this.request<RollyPaySubscription>(`/api/v1/subscriptions/${encodeURIComponent(id)}`, { method: 'GET' });
  }

  /** Full payment object; used to resolve the subscription behind a recurring debit. */
  getSubscriptionPayment(paymentId: string): Promise<{ payment_id: string; subscription_id?: string; status: string }> {
    return this.request(`/api/v1/payments/${encodeURIComponent(paymentId)}`, { method: 'GET' });
  }

  /** Request a charge against a bound subscription. */
  debit(id: string, amount: string, idempotencyKey: string): Promise<RollyPayDebit> {
    return this.request<RollyPayDebit>(`/api/v1/subscriptions/${encodeURIComponent(id)}/debits`, {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }, idempotencyKey);
  }

  stopSubscription(id: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/api/v1/subscriptions/${encodeURIComponent(id)}/stop`, { method: 'POST' });
  }

  /**
   * Verify the X-Signature header: HMAC-SHA256 of `${timestamp}.${body}` with the
   * signing secret, compared in constant time. Rejects stale timestamps.
   */
  async verifyWebhook(rawBody: Buffer | undefined, signature?: string, timestamp?: string): Promise<boolean> {
    const secret = await this.settings.value('ROLLYPAY_SIGNING_SECRET');
    if (!secret) throw new InternalServerErrorException('ROLLYPAY_SIGNING_SECRET is not configured');
    if (!rawBody || !signature || !timestamp) return false;
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > WEBHOOK_TOLERANCE_SECONDS) return false;
    const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
    let provided: Buffer;
    try { provided = Buffer.from(signature, 'hex'); } catch { return false; }
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  }
}
