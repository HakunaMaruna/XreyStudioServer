// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { Prisma, Role, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SnapshotsService } from '../snapshots/snapshots.service';
import { ConfigGeneratorService } from '../config/config-generator.service';
import { AgentClientService } from '../config/agent-client.service';
import { SettingsService } from '../settings/settings.service';

const PLAN_TTL_MS = 5 * 60 * 1000;
const MIN_APPROVAL_TOKEN_LENGTH = 16;

/** Identity established by McpGuard from the JWT — never from tool arguments. */
export type McpActor = {
  userId: string;
  email?: string;
  role: Role;
  organizationId?: string | null;
  // Only set for a remote-assist session; node tools require nodes=true.
  scope?: { panel?: boolean; nodes?: boolean; root?: boolean };
  remoteAssistSessionId?: string;
  /** False for remote-assist sessions: ADMIN role there is scoped to the tenant. */
  isOwner?: boolean;
};

export type UserStatusPlan = {
  id: string;
  actor: {
    userId: string;
    email?: string;
    role: Role;
  };
  email: string;
  oldStatus: UserStatus;
  newStatus: UserStatus;
  reason: string;
  plannedAt: string;
  expiresAt: string;
  status: 'pending' | 'used';
};

type StoredPlan = UserStatusPlan & {
  actorRole: Role;
  actorOrganizationId: string | null;
  expiresAtMs: number;
  status: 'pending' | 'used';
};

function getApprovalToken(): string | null {
  const token = process.env.MCP_APPROVAL_TOKEN;
  return token && token.length >= MIN_APPROVAL_TOKEN_LENGTH ? token : null;
}

export type McpWriteKind =
  | 'create_user' | 'update_user' | 'create_inbound' | 'update_inbound'
  | 'create_rule' | 'create_squad' | 'create_template'
  | 'node_apply' | 'node_restart' | 'create_plan' | 'create_host'
  | 'create_organization' | 'backup_settings' | 'create_payment'
  | 'plugin_set_status' | 'panel_settings';

export type McpWritePlan = {
  id: string;
  kind: McpWriteKind;
  actor: { userId: string; email?: string; role: Role; organizationId?: string | null };
  payload: Record<string, unknown>;
  preview: Record<string, unknown>;
  idempotencyKey?: string;
  plannedAt: string;
  expiresAt: string;
  status: 'pending' | 'used';
};

type StoredWritePlan = McpWritePlan & {
  actorRole: Role;
  isOwner: boolean;
  expiresAtMs: number;
  result?: unknown;
};

const WRITE_LIMITS = { maxPlansPerActor: 20 } as const;

const isOwnerActor = (actor: McpActor) => actor.isOwner !== false;
const isSyntheticActor = (actor: McpActor) => {
  const id = String(actor.userId || '');
  return id.startsWith('remote-assist:') || id.startsWith('mcp-token:') || id.startsWith('support-grant:');
};

const tenantScope = (actor: McpActor) => isOwnerActor(actor)
  ? {}
  : { organizationId: actor.organizationId || '__none__' };

@Injectable()
export class McpPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly snapshots: SnapshotsService,
    private readonly configGenerator: ConfigGeneratorService,
    private readonly agentClient: AgentClientService,
    private readonly panelSettings: SettingsService,
  ) {}

  private readonly plans = new Map<string, StoredPlan>();

  private toPublicPlan(plan: StoredPlan): UserStatusPlan {
    return {
      id: plan.id,
      actor: { ...plan.actor },
      email: plan.email,
      oldStatus: plan.oldStatus,
      newStatus: plan.newStatus,
      reason: plan.reason,
      plannedAt: plan.plannedAt,
      expiresAt: plan.expiresAt,
      status: plan.status,
    };
  }

  /**
   * Build and store a plan. Reads the target only to report its current status — no writes.
   * The database stays untouched even when the target does not exist.
   */
  async createUserStatusPlan(
    actor: McpActor,
    input: { email: string; status: UserStatus; reason: string },
  ): Promise<UserStatusPlan> {
    if (!actor?.userId || !actor.role) {
      throw new UnauthorizedException('MCP actor is not authenticated');
    }

    const email = input.email.trim().toLowerCase();
    const reason = input.reason.trim();
    if (reason.length < 1 || reason.length > 500) {
      throw new ForbiddenException('Plan reason must be 1..500 characters');
    }

    const target = await this.prisma.user.findFirst({
      where: { email, ...tenantScope(actor) },
      select: { status: true },
    });
    if (!target) throw new NotFoundException('Plan target user not found');

    const plannedAtMs = Date.now();
    const plan: StoredPlan = {
      id: randomUUID(),
      actor: {
        userId: actor.userId,
        email: actor.email,
        role: actor.role,
      },
      actorRole: actor.role,
      actorOrganizationId: actor.organizationId || null,
      email,
      oldStatus: target.status,
      newStatus: input.status,
      reason,
      plannedAt: new Date(plannedAtMs).toISOString(),
      expiresAt: new Date(plannedAtMs + PLAN_TTL_MS).toISOString(),
      expiresAtMs: plannedAtMs + PLAN_TTL_MS,
      status: 'pending',
    };
    this.plans.set(plan.id, plan);
    return this.toPublicPlan(plan);
  }

  /** Apply a plan after explicit owner approval. Plans are single-use. */
  async approveUserStatusPlan(
    actor: McpActor,
    input: { planId: string; approvalToken: string },
  ): Promise<{ success: true; plan: UserStatusPlan; user: { id: string; email: string; status: UserStatus } }> {
    if (!actor?.userId || !actor.role) {
      throw new UnauthorizedException('MCP actor is not authenticated');
    }

    // The owner token is valid only when it was explicitly configured by the server operator.
    const configuredToken = getApprovalToken();
    if (!configuredToken) {
      throw new ServiceUnavailableException({
        message: 'MCP_APPROVAL_TOKEN must be set and at least 16 characters long to approve plans',
        code: 'MCP_APPROVAL_TOKEN_MISSING',
      });
    }
    const supplied = Buffer.from(input.approvalToken ?? '', 'utf8');
    const expected = Buffer.from(configuredToken, 'utf8');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new UnauthorizedException('Invalid approval token');
    }
    // The approval token itself must never end up in a plan, response or audit record.

    const plan = this.plans.get(input.planId);
    if (!plan || plan.status !== 'pending') {
      throw new NotFoundException('Plan not found or already used');
    }
    if (plan.expiresAtMs <= Date.now()) {
      plan.status = 'used';
      throw new ForbiddenException('Plan expired');
    }
    if (plan.actor.userId !== actor.userId || plan.actorRole !== actor.role) {
      throw new ForbiddenException('Plan belongs to a different MCP actor');
    }

    // Mark used synchronously before awaits; concurrent approvals must not execute twice.
    plan.status = 'used';
    try {
    // Re-read current data before applying: the plan is a proposal, not a snapshot to trust.
    const target = await this.prisma.user.findFirst({
      where: { email: plan.email, ...(isOwnerActor(actor) ? {} : { organizationId: plan.actorOrganizationId || '__none__' }) },
      select: { id: true, email: true, status: true, role: true, organizationId: true },
    });
    if (!target) throw new NotFoundException('Plan target user not found');
    if (target.status !== plan.oldStatus) {
      throw new ForbiddenException('Target status changed since the plan was created; create a new plan');
    }
    if (target.id === actor.userId) {
      throw new ForbiddenException('An actor cannot change their own account via MCP');
    }
    if (target.role === Role.ADMIN) {
      throw new ForbiddenException('ADMIN accounts cannot be status-changed via MCP');
    }
    // The plan carries no role field: only status changes are possible, so a role downgrade
    // of the actor is structurally impossible. The checks above also protect actor and ADMINs.
    if (!isOwnerActor(actor)) {
      const actorOrganizationId = actor.organizationId ?? null;
      if ((plan.actorOrganizationId ?? null) !== actorOrganizationId ||
          (target.organizationId ?? null) !== actorOrganizationId) {
        throw new ForbiddenException('Plan target is outside the actor organization');
      }
    }
    const updated = await this.prisma.user.update({
      where: { id: target.id },
      data: { status: plan.newStatus },
      select: { id: true, email: true, status: true },
    });

    await this.prisma.auditLog.create({
      data: {
        userId: isSyntheticActor(actor) ? null : actor.userId,
        action: 'MCP_APPROVE_USER_STATUS',
        entity: 'User',
        entityId: target.id,
        metadata: {
          planId: plan.id,
          email: plan.email,
          oldStatus: target.status,
          newStatus: plan.newStatus,
          reason: plan.reason,
          approvedByRole: actor.role,
        } as Prisma.InputJsonValue,
      },
    });
    return { success: true, plan: this.toPublicPlan(plan), user: updated };
    } catch (error) {
      plan.status = 'pending';
      throw error;
    }
  }

  private readonly writePlans = new Map<string, StoredWritePlan>();

  isWritePlan(id: string): boolean { return this.writePlans.has(id); }
  private readonly idempotency = new Map<string, { result: unknown; at: number }>();

  private safePayload(payload: Record<string, unknown>): Record<string, unknown> {
    const secretKeys = /pass(word)?|token|secret|key|hash|private/i;
    return Object.fromEntries(
      Object.entries(payload).map(([key, value]) => [key, secretKeys.test(key) ? '<redacted>' : value]),
    );
  }

  private assertActor(actor: McpActor) {
    if (!actor?.userId || !actor.role) throw new UnauthorizedException('MCP actor is not authenticated');
  }

  private assertOrganization(actor: McpActor, payload: Record<string, unknown>) {
    if (isOwnerActor(actor)) return;
    const organizationId = payload.organizationId ?? null;
    if (actor.organizationId && organizationId && organizationId !== actor.organizationId) {
      throw new ForbiddenException('Plan target is outside the actor organization');
    }
  }

  /** Build a dry-run plan. Nothing is written to the database here. */
  async createWritePlan(
    actor: McpActor,
    input: { kind: McpWriteKind; payload: Record<string, unknown>; idempotencyKey?: string },
  ): Promise<McpWritePlan> {
    this.assertActor(actor);
    this.assertOrganization(actor, input.payload);
    const allowed: McpWriteKind[] = [
      'create_user', 'update_user', 'create_inbound', 'update_inbound',
      'create_rule', 'create_squad', 'create_template', 'node_apply', 'node_restart',
      'create_plan', 'create_host', 'create_organization', 'backup_settings',
      'create_payment', 'plugin_set_status', 'panel_settings',
    ];
    if (!allowed.includes(input.kind)) throw new ForbiddenException('Unsupported plan kind');
    const pending = [...this.writePlans.values()].filter((plan) => plan.status === 'pending' && plan.actor.userId === actor.userId);
    if (pending.length >= WRITE_LIMITS.maxPlansPerActor) {
      throw new ForbiddenException('Too many pending plans; approve or wait for expiry');
    }
    const idempotencyKey = input.idempotencyKey?.trim().slice(0, 128) || undefined;
    if (idempotencyKey) {
      const seen = this.idempotency.get(`${actor.userId}:${idempotencyKey}`);
      if (seen && Date.now() - seen.at < 5 * 60 * 1000) {
        return { ...this.toWritePublic(seen.result as StoredWritePlan), status: 'used' };
      }
    }

    const preview = await this.previewWrite(input.kind, input.payload, actor);
    const now = Date.now();
    const plan: StoredWritePlan = {
      id: randomUUID(),
      kind: input.kind,
      actor: { userId: actor.userId, email: actor.email, role: actor.role, organizationId: actor.organizationId ?? null },
      actorRole: actor.role,
      isOwner: isOwnerActor(actor),
      payload: input.payload,
      preview,
      idempotencyKey,
      plannedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + PLAN_TTL_MS).toISOString(),
      expiresAtMs: now + PLAN_TTL_MS,
      status: 'pending',
    };
    this.writePlans.set(plan.id, plan);
    return this.toWritePublic(plan);
  }

  private toWritePublic(plan: StoredWritePlan): McpWritePlan {
    return {
      id: plan.id, kind: plan.kind, actor: { ...plan.actor },
      payload: this.safePayload(plan.payload), preview: plan.preview,
      idempotencyKey: plan.idempotencyKey,
      plannedAt: plan.plannedAt, expiresAt: plan.expiresAt, status: plan.status,
    };
  }

  /** Read-only preview of the planned operation, with no secrets. */
  private async previewWrite(kind: McpWriteKind, payload: Record<string, unknown>, actor: McpActor) {
    switch (kind) {
      case 'create_user':
        return { action: 'create user', email: String(payload.email || ''), organizationId: payload.organizationId ?? null };
      case 'update_user': {
        const select = { id: true, status: true, deviceLimit: true, trafficLimit: true, role: true };
        const user = isOwnerActor(actor)
          ? await this.prisma.user.findUnique({
              where: { email: String(payload.email || '') }, select,
            })
          : await this.prisma.user.findFirst({
              where: {
                email: String(payload.email || ''),
                organizationId: actor.organizationId ?? null,
              },
              select: { ...select, organizationId: true },
            });
        if (!user) throw new NotFoundException('Plan target user not found');
        if (user.role === Role.ADMIN) throw new ForbiddenException('ADMIN accounts cannot be changed via MCP');
        return { action: 'update user', email: payload.email, current: { status: user.status, deviceLimit: user.deviceLimit }, changes: this.safePayload(payload) };
      }
      case 'create_inbound':
        return { action: 'create inbound', tag: payload.tag, protocol: payload.protocol, port: payload.port };
      case 'update_inbound': {
        const inbound = await this.prisma.inbound.findUnique({
          where: { id: String(payload.id || '') },
          select: { id: true, tag: true, enabled: true, nodeId: true },
        });
        if (!inbound) throw new NotFoundException('Plan target inbound not found');
        return { action: 'update inbound', tag: inbound.tag, changes: this.safePayload(payload) };
      }
      case 'create_rule':
        return { action: 'create rule', name: payload.name, type: payload.type, inboundTag: payload.inboundTag ?? null };
      case 'create_squad':
        return { action: 'create squad', name: payload.name, enabled: payload.enabled ?? true };
      case 'create_template':
        return { action: 'create subscription template', name: payload.name, title: payload.title };
      case 'create_plan':
        return { action: 'create subscription plan', name: payload.name, price: payload.price, currency: payload.currency ?? 'RUB' };
      case 'create_host':
        return { action: 'create host', address: payload.address, port: payload.port, sni: payload.sni ?? null };
      case 'create_organization':
        if (!isOwnerActor(actor)) throw new ForbiddenException('Only the panel owner can create organizations');
        return { action: 'create organization', name: payload.name, slug: payload.slug };
      case 'create_payment': {
        const user = await this.prisma.user.findFirst({
          where: { id: String(payload.userId || ''), ...tenantScope(actor) },
          select: { id: true, email: true },
        });
        if (!user) throw new NotFoundException('Payment target user not found');
        return { action: 'create payment', user: user.email, amount: payload.amount, currency: payload.currency ?? 'RUB', status: payload.status ?? 'PENDING' };
      }
      case 'plugin_set_status':
        if (!isOwnerActor(actor)) throw new ForbiddenException('Only the panel owner can change plugin status');
        return { action: 'set plugin status', pluginId: payload.pluginId, status: payload.status };
      case 'panel_settings':
        return {
          action: 'update panel settings',
          changes: this.safePayload(Object.fromEntries(Object.entries(payload).filter(([key]) => key !== 'idempotencyKey'))),
        };
      case 'backup_settings':
        return {
          action: 'update backup settings',
          changes: {
            enabled: payload.enabled,
            intervalHours: payload.intervalHours,
            retention: payload.retention,
          },
        };
      case 'node_apply':
      case 'node_restart': {
        if (actor.scope?.nodes !== true) throw new ForbiddenException('nodes scope is required');
        const node = await this.prisma.node.findFirst({
          where: {
            id: String(payload.nodeId || ''),
            ...tenantScope(actor),
          },
          select: { id: true, name: true, status: true, organizationId: true },
        });
        if (!node) throw new NotFoundException('Plan target node not found');
        return {
          action: kind === 'node_apply' ? 'apply node config' : 'restart node',
          node: { id: node.id, name: node.name, organizationId: node.organizationId ?? null },
        };
      }
    }
  }

  /** Apply an approved plan: snapshot first, then execute, then audit. */
  async approveWritePlan(
    actor: McpActor,
    input: { planId: string; approvalToken: string },
    ownerOverride = false,
  ): Promise<{ success: true; plan: McpWritePlan; result: Record<string, unknown> }> {
    this.assertActor(actor);
    const configuredToken = getApprovalToken();
    if (!configuredToken) {
      throw new ServiceUnavailableException({
        message: 'MCP_APPROVAL_TOKEN must be set and at least 16 characters long to approve plans',
        code: 'MCP_APPROVAL_TOKEN_MISSING',
      });
    }
    const supplied = Buffer.from(input.approvalToken ?? '', 'utf8');
    const expected = Buffer.from(configuredToken, 'utf8');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new UnauthorizedException('Invalid approval token');
    }
    const plan = this.writePlans.get(input.planId);
    if (!plan || plan.status !== 'pending') throw new NotFoundException('Plan not found or already used');
    if (plan.expiresAtMs <= Date.now()) { plan.status = 'used'; throw new ForbiddenException('Plan expired'); }
    if (!ownerOverride && (plan.actor.userId !== actor.userId || plan.actorRole !== actor.role)) {
      throw new ForbiddenException('Plan belongs to a different MCP actor');
    }
    if (ownerOverride && !isOwnerActor(actor)) {
      throw new ForbiddenException('Only the panel owner can approve another actor’s plan');
    }
    this.assertOrganization(actor, plan.payload);

    // Mark used synchronously before any await: concurrent approvals must not execute twice.
    plan.status = 'used';
    let snapshot: unknown;
    let result: Record<string, unknown>;
    try {
      // Snapshot before any change; a failed snapshot blocks the operation.
      snapshot = await this.snapshots.create({
        label: `MCP plan ${plan.kind}`,
        reason: `Remote assistant plan ${plan.id}`,
        actorId: isSyntheticActor(actor) ? null : actor.userId,
      });
      result = await this.executeWrite(plan);
    } catch (error) {
      plan.status = 'pending';
      throw error;
    }
    if (plan.idempotencyKey) {
      this.idempotency.set(`${actor.userId}:${plan.idempotencyKey}`, { result: plan, at: Date.now() });
    }
    await this.prisma.auditLog.create({
      data: {
        userId: isSyntheticActor(actor) ? null : actor.userId,
        action: `MCP_APPROVE_${plan.kind.toUpperCase()}`,
        entity: plan.kind.split('_')[1] || 'Panel',
        entityId: String(result.id || plan.id),
        metadata: {
          planId: plan.id,
          kind: plan.kind,
          preview: plan.preview,
          snapshotId: (snapshot as any)?.id || null,
          actor: actor.remoteAssistSessionId ? `support:${actor.remoteAssistSessionId}` : String(actor.userId),
        } as Prisma.InputJsonValue,
      },
    });
    return { success: true, plan: this.toWritePublic(plan), result: this.safePayload(result) };
  }

  private async executeWrite(plan: StoredWritePlan): Promise<Record<string, unknown>> {
    const payload = plan.payload;
    const organizationId = (payload.organizationId ?? null) as string | null;
    switch (plan.kind) {
      case 'create_user': {
        const user = await this.prisma.user.create({
          data: {
            email: String(payload.email).toLowerCase(),
            passwordHash: randomBytes(32).toString('base64url'),
            role: Role.USER,
            status: 'ACTIVE',
            organizationId,
            deviceLimit: Number(payload.deviceLimit || 0),
          },
          select: { id: true, email: true, status: true },
        });
        return { ...user, subscriptionToken: '<redacted>' };
      }
      case 'update_user': {
        const data: Record<string, unknown> = {};
        for (const key of ['status', 'deviceLimit', 'trafficLimit']) {
          if (payload[key] !== undefined) data[key] = payload[key];
        }
        if (payload.expiresAt !== undefined) data.expiresAt = payload.expiresAt ? new Date(String(payload.expiresAt)) : null;
        if (!plan.isOwner) {
          const tenantUser = await this.prisma.user.findFirst({
            where: {
              email: String(payload.email).toLowerCase(),
              organizationId: plan.actor.organizationId ?? null,
            },
            select: { id: true },
          });
          if (!tenantUser) throw new ForbiddenException('Plan target is outside the actor organization');
          return this.prisma.user.update({
            where: { id: tenantUser.id },
            data: data as Prisma.UserUpdateInput,
            select: { id: true, email: true, status: true, deviceLimit: true },
          });
        }
        return this.prisma.user.update({
          where: { email: String(payload.email).toLowerCase() },
          data: data as Prisma.UserUpdateInput,
          select: { id: true, email: true, status: true, deviceLimit: true },
        });
      }
      case 'create_inbound': {
        const inbound = await this.prisma.inbound.create({
          data: {
            tag: String(payload.tag),
            protocol: String(payload.protocol || 'vless'),
            port: Number(payload.port),
            nodeId: payload.nodeId ? String(payload.nodeId) : null,
            enabled: payload.enabled !== false,
            settings: {},
          },
          select: { id: true, tag: true, port: true, protocol: true },
        });
        return inbound;
      }
      case 'update_inbound': {
        const inbound = await this.prisma.inbound.update({
          where: { id: String(payload.id) },
          data: { enabled: payload.enabled !== false },
          select: { id: true, tag: true, enabled: true },
        });
        return inbound;
      }
      case 'create_rule': {
        const rule = await this.prisma.rule.create({
          data: {
            name: String(payload.name || 'MCP rule'),
            type: String(payload.type || 'domain'),
            payload: { [String(payload.type || 'domain')]: [String(payload.value || '')] } as Prisma.InputJsonValue,
            enabled: payload.enabled !== false,
            organizationId,
          },
          select: { id: true, name: true, type: true },
        });
        return rule;
      }
      case 'create_squad': {
        const squad = await this.prisma.squad.create({
          data: { name: String(payload.name), enabled: payload.enabled !== false, organizationId },
          select: { id: true, name: true, enabled: true },
        });
        return squad;
      }
      case 'create_template': {
        const template = await this.prisma.subscriptionTemplate.create({
          data: {
            name: String(payload.name),
            title: String(payload.title || payload.name),
            enabled: payload.enabled !== false,
            organizationId,
          },
          select: { id: true, name: true, title: true },
        });
        return template;
      }
      case 'create_plan': {
        const plan = await this.prisma.subscriptionPlan.create({
          data: {
            name: String(payload.name),
            price: Number(payload.price),
            currency: String(payload.currency || 'RUB'),
            trafficGb: Number(payload.trafficGb || 0),
            durationDays: Number(payload.durationDays || 30),
            deviceLimit: Number(payload.deviceLimit || 0),
            enabled: payload.enabled !== false,
          },
          select: { id: true, name: true, price: true, currency: true },
        });
        return plan;
      }
      case 'create_host': {
        const host = await this.prisma.host.create({
          data: {
            address: String(payload.address),
            port: Number(payload.port),
            sni: payload.sni ? String(payload.sni) : null,
            note: payload.note ? String(payload.note) : null,
            enabled: payload.enabled !== false,
          },
          select: { id: true, address: true, port: true },
        });
        return host;
      }
      case 'create_organization': {
        if (!plan.isOwner) throw new ForbiddenException('Only the panel owner can create organizations');
        const organization = await this.prisma.organization.create({
          data: { name: String(payload.name), slug: String(payload.slug) },
          select: { id: true, name: true, slug: true },
        });
        return organization;
      }
      case 'backup_settings': {
        const data: Record<string, unknown> = {};
        if (payload.enabled !== undefined) data.enabled = Boolean(payload.enabled);
        if (payload.intervalHours !== undefined) data.intervalHours = Math.min(720, Math.max(1, Number(payload.intervalHours)));
        if (payload.retention !== undefined) data.retention = Math.min(365, Math.max(1, Number(payload.retention)));
        const updated = await this.prisma.backupSettings.upsert({
          where: { id: 'default' },
          create: { id: 'default', enabled: Boolean(payload.enabled ?? true), intervalHours: Number(payload.intervalHours ?? 24), retention: Number(payload.retention ?? 7) },
          update: data as Prisma.BackupSettingsUpdateInput,
          select: { id: true, enabled: true, intervalHours: true, retention: true },
        });
        return updated;
      }
      case 'create_payment': {
        if (!plan.isOwner) {
          const tenantUser = await this.prisma.user.findFirst({
            where: {
              id: String(payload.userId),
              organizationId: plan.actor.organizationId ?? null,
            },
            select: { id: true },
          });
          if (!tenantUser) throw new ForbiddenException('Plan target is outside the actor organization');
        }
        const payment = await this.prisma.payment.create({
          data: {
            userId: String(payload.userId),
            amount: Number(payload.amount),
            currency: String(payload.currency || 'RUB'),
            status: String(payload.status || 'PENDING'),
            provider: String(payload.provider || 'manual'),
            planId: payload.planId ? String(payload.planId) : null,
          },
          select: { id: true, userId: true, amount: true, status: true },
        });
        return payment;
      }
      case 'plugin_set_status': {
        if (!plan.isOwner) throw new ForbiddenException('Only the panel owner can change plugin status');
        const plugin = await this.prisma.plugin.update({
          where: { id: String(payload.pluginId) },
          data: { status: String(payload.status) as any },
          select: { id: true, pluginId: true, version: true, status: true },
        });
        return plugin;
      }
      case 'panel_settings': {
        const allowed = ['language', 'theme', 'alertsEnabled', 'notifyOnNodeOffline', 'notifyOnBackup', 'metricsEnabled', 'rateLimit', 'sessionMinutes', 'updateCheckEnabled', 'updateChannel', 'remoteAssistEnabled', 'remoteAssistTtlMs', 'remoteAssistChannel', 'remoteAssistPlanRequired'];
        const patch: Record<string, unknown> = {};
        for (const key of allowed) if (payload[key] !== undefined) patch[key] = payload[key];
        const updated = await this.panelSettings.update(patch as any);
        return { updated: Object.keys(patch) };
      }
      case 'node_apply': {
        const node = await this.prisma.node.findFirst({
          where: {
            id: String(payload.nodeId),
            ...(plan.isOwner ? {} : { organizationId: plan.actor.organizationId ?? null }),
          },
          select: { id: true },
        });
        if (!node) throw new ForbiddenException('Plan target is outside the actor organization');
        const result = await this.configGenerator.applyRevision(String(payload.nodeId));
        return { applied: true, nodeId: payload.nodeId, version: (result as any)?.version ?? null };
      }
      case 'node_restart': {
        const node = await this.prisma.node.findFirst({
          where: {
            id: String(payload.nodeId),
            ...(plan.isOwner ? {} : { organizationId: plan.actor.organizationId ?? null }),
          },
          select: { address: true, agentUrl: true, agentSecret: true, jumpNodeId: true, organizationId: true },
        });
        if (!node) throw new ForbiddenException('Plan target is outside the actor organization');
        const result = await this.agentClient.restart(node);
        return { restarted: true, nodeId: payload.nodeId, result: result as any };
      }
    }
  }


  /** Owner view of pending plans (panel UI), without secrets. */
  listPlansForOwner(): McpWritePlan[] {
    return [...this.writePlans.values()]
      .filter((plan) => plan.status === 'pending' && plan.expiresAtMs > Date.now())
      .map((plan) => this.toWritePublic(plan));
  }

  /** Approve a remotely created plan from the panel UI with the owner token. */
  async approvePlanAsOwner(actor: McpActor, planId: string, approvalToken: string) {
    if (!actor?.userId || !isOwnerActor(actor)) {
      throw new ForbiddenException('Panel owner role required to approve plans');
    }
    return this.approveWritePlan(actor, { planId, approvalToken }, true);
  }

}
