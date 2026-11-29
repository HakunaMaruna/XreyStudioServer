// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Role, UserStatus } from '@prisma/client';
import { McpActor, McpPlanService } from './mcp-plan.service';

describe('McpPlanService', () => {
  const APPROVAL_TOKEN = 'owner-approval-token-0123456789';
  const admin: McpActor = { userId: 'actor-admin', email: 'admin@example.com', role: Role.ADMIN };
  const target = {
    id: 'user-1',
    email: 'user@example.com',
    status: UserStatus.ACTIVE,
    role: Role.USER,
    organizationId: null,
  };

  const prisma: any = {
    user: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    node: { findFirst: jest.fn(), findUnique: jest.fn() },
    payment: { create: jest.fn() },
    plugin: { update: jest.fn() },
    auditLog: { create: jest.fn() },
    subscriptionPlan: { create: jest.fn() },
    backupSettings: { upsert: jest.fn() },
  };
  let service: McpPlanService;

  beforeEach(() => {
    process.env.MCP_APPROVAL_TOKEN = APPROVAL_TOKEN;
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({ ...target });
    prisma.user.findFirst.mockResolvedValue({ ...target });
    prisma.node.findFirst.mockResolvedValue(null);
    prisma.node.findUnique.mockResolvedValue(null);
    prisma.user.update.mockResolvedValue({ id: target.id, email: target.email, status: UserStatus.DISABLED });
    prisma.auditLog.create.mockResolvedValue({ id: 'audit-1' });
    service = new McpPlanService(prisma, { create: jest.fn(async () => ({ id: 'snap-1' })) } as any, { applyRevision: jest.fn() } as any, { restart: jest.fn() } as any, { update: jest.fn(async () => ({})) } as any);
  });

  const input = {
    email: target.email,
    status: UserStatus.DISABLED,
    reason: 'Suspicious activity, temporary suspension',
  };

  it('creates a pending plan without modifying the database', async () => {
    const plan = await service.createUserStatusPlan(admin, input);

    expect(plan).toMatchObject({
      id: expect.any(String),
      status: 'pending',
      actor: { userId: admin.userId, role: Role.ADMIN },
      email: target.email,
      oldStatus: UserStatus.ACTIVE,
      newStatus: UserStatus.DISABLED,
      reason: input.reason,
      plannedAt: expect.any(String),
      expiresAt: expect.any(String),
    });
    expect(new Date(plan.expiresAt).getTime() - new Date(plan.plannedAt).getTime()).toBe(5 * 60 * 1000);
    expect((plan as any).approvalToken).toBeUndefined();
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: target.email },
      select: { status: true },
    });
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects approval without the correct owner token', async () => {
    const plan = await service.createUserStatusPlan(admin, input);

    await expect(
      service.approveUserStatusPlan(admin, { planId: plan.id, approvalToken: 'wrong-token-0123456789' }),
    ).rejects.toThrow(/Invalid approval token/);
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: target.email },
      select: { status: true },
    });
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('applies an approved plan once, writes an audit record, and rejects a second approval', async () => {
    const plan = await service.createUserStatusPlan(admin, input);

    const result = await service.approveUserStatusPlan(admin, {
      planId: plan.id,
      approvalToken: APPROVAL_TOKEN,
    });
    expect(result.success).toBe(true);
    expect(result.user).toMatchObject({ id: target.id, status: UserStatus.DISABLED });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: target.id },
      data: { status: UserStatus.DISABLED },
      select: { id: true, email: true, status: true },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: admin.userId,
        action: 'MCP_APPROVE_USER_STATUS',
        entity: 'User',
        entityId: target.id,
        metadata: expect.objectContaining({ planId: plan.id, reason: input.reason }),
      }),
    });
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(APPROVAL_TOKEN);

    await expect(
      service.approveUserStatusPlan(admin, { planId: plan.id, approvalToken: APPROVAL_TOKEN }),
    ).rejects.toThrow(/already used/);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('rejects an expired plan', async () => {
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const plan = await service.createUserStatusPlan(admin, input);
      clock.mockReturnValue(now + 5 * 60 * 1000 + 1);

      await expect(
        service.approveUserStatusPlan(admin, { planId: plan.id, approvalToken: APPROVAL_TOKEN }),
      ).rejects.toThrow(/expired/);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('refuses to let the actor change their own account or an admin account', async () => {
    const selfPlan = await service.createUserStatusPlan(admin, { ...input, email: admin.email! });
    prisma.user.findFirst.mockResolvedValue({ ...target, id: admin.userId, email: admin.email });
    await expect(
      service.approveUserStatusPlan(admin, { planId: selfPlan.id, approvalToken: APPROVAL_TOKEN }),
    ).rejects.toThrow(/own account/);

    const adminPlan = await service.createUserStatusPlan(admin, input);
    prisma.user.findFirst.mockResolvedValue({ ...target, role: Role.ADMIN });
    await expect(
      service.approveUserStatusPlan(admin, { planId: adminPlan.id, approvalToken: APPROVAL_TOKEN }),
    ).rejects.toThrow(/ADMIN accounts/);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('creates a dry-run write plan without touching data, then applies it with a snapshot', async () => {
    const plan = await service.createWritePlan(admin, {
      kind: 'update_user',
      payload: { email: target.email, deviceLimit: 3, idempotencyKey: 'fix-device-limit' },
      idempotencyKey: 'fix-device-limit',
    });
    expect(plan.kind).toBe('update_user');
    expect(plan.status).toBe('pending');
    expect(plan.preview).toMatchObject({ action: 'update user', email: target.email });
    expect(prisma.user.update).not.toHaveBeenCalled();

    const approved = await service.approveWritePlan(admin, { planId: plan.id, approvalToken: APPROVAL_TOKEN });
    expect(approved.success).toBe(true);
    expect(prisma.user.update).toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'MCP_APPROVE_UPDATE_USER' }),
    }));

    // Idempotency key returns the already-used plan instead of a duplicate.
    const again = await service.createWritePlan(admin, {
      kind: 'update_user', payload: { email: target.email }, idempotencyKey: 'fix-device-limit',
    });
    expect(again.id).toBe(plan.id);
    expect(again.status).toBe('used');
  });

  it('rejects a write plan outside the actor organization', async () => {
    const operator: McpActor = { userId: 'op', role: Role.OPERATOR, organizationId: 'org-1', isOwner: false };
    await expect(service.createWritePlan(operator, {
      kind: 'create_user', payload: { email: 'x@example.com', organizationId: 'org-2' },
    })).rejects.toThrow(/outside the actor organization/);
  });

  it('requires nodes scope for node write plans', async () => {
    await expect(service.createWritePlan(admin, {
      kind: 'node_apply', payload: { nodeId: '44c3b3b7-1b17-4303-bb58-77031aa42861' },
    })).rejects.toThrow(/nodes scope/);
  });


  it('lets the panel owner approve an assistant plan with the owner token', async () => {
    const assistant: McpActor = {
      userId: 'remote-assist:sess-1', email: 'assistant@example.com', role: Role.ADMIN,
      remoteAssistSessionId: 'sess-1', scope: { panel: true, nodes: false, root: false },
    };
    const plan = await service.createWritePlan(assistant, {
      kind: 'create_plan',
      payload: { name: 'Basic', price: 100, trafficGb: 50, durationDays: 30 },
      idempotencyKey: 'owner-approve-1',
    });
    expect(prisma.subscriptionPlan.create).not.toHaveBeenCalled();

    prisma.subscriptionPlan.create.mockResolvedValue({ id: 'plan-row-1', name: 'Basic', price: 100, currency: 'RUB' });
    const approved = await service.approvePlanAsOwner(admin, plan.id, APPROVAL_TOKEN);
    expect(approved.success).toBe(true);
    expect(prisma.subscriptionPlan.create).toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'MCP_APPROVE_CREATE_PLAN' }),
    }));
  });

  it('creates a snapshot before applying and blocks the plan when snapshot fails', async () => {
    const failing = new McpPlanService(
      prisma,
      { create: jest.fn(async () => { throw new Error('pg_dump failed'); }) } as any,
      { applyRevision: jest.fn() } as any,
      { restart: jest.fn() } as any,
      { update: jest.fn() } as any,
    );
    const plan = await failing.createWritePlan(admin, {
      kind: 'backup_settings', payload: { enabled: true, intervalHours: 12 },
    });
    await expect(failing.approveWritePlan(admin, { planId: plan.id, approvalToken: APPROVAL_TOKEN }))
      .rejects.toThrow(/pg_dump failed/);
    expect(prisma.backupSettings.upsert).not.toHaveBeenCalled();
  });


  it('approves an owner-created payment plan and never accepts secret settings', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'user-1', email: target.email });
    const paymentPlan = await service.createWritePlan(admin, {
      kind: 'create_payment', payload: { userId: 'user-1', amount: 100 },
    });
    expect(prisma.payment.create).not.toHaveBeenCalled();
    prisma.payment.create.mockResolvedValue({ id: 'pay-1', userId: 'user-1', amount: 100, status: 'PENDING' });
    const approved = await service.approveWritePlan(admin, { planId: paymentPlan.id, approvalToken: APPROVAL_TOKEN });
    expect(approved.success).toBe(true);

    const settingsPlan = await service.createWritePlan(admin, {
      kind: 'panel_settings', payload: { JWT_SECRET: 'must-not-pass', metricsEnabled: false },
    });
    expect(JSON.stringify(settingsPlan.preview)).not.toContain('must-not-pass');
    await service.approveWritePlan(admin, { planId: settingsPlan.id, approvalToken: APPROVAL_TOKEN });
    expect(jest.mocked((service as any).panelSettings.update)).toHaveBeenCalledWith({ metricsEnabled: false });
  });

  const tenantAssistant: McpActor = {
    userId: 'remote-assist:sess-tenant',
    email: 'assistant@tenant.example.com',
    role: Role.ADMIN,
    organizationId: 'org-1',
    isOwner: false,
    scope: { panel: true, nodes: true },
  };

  it('blocks a tenant admin from planning a node change on another organization node', async () => {
    prisma.node.findFirst.mockImplementation(async ({ where }: any) =>
      where.organizationId === 'org-1' ? null : {
        id: 'node-2', name: 'other-node', organizationId: 'org-2', status: 'ONLINE',
      });

    await expect(service.createWritePlan(tenantAssistant, {
      kind: 'node_apply', payload: { nodeId: 'node-2' },
    })).rejects.toThrow(/Plan target node not found/);
  });

  it('re-checks node ownership when the panel owner approves a tenant plan', async () => {
    prisma.node.findFirst.mockResolvedValue({ id: 'node-1', name: 'own-node', organizationId: 'org-1' });
    const plan = await service.createWritePlan(tenantAssistant, {
      kind: 'node_restart', payload: { nodeId: 'node-1' },
    });
    expect(plan.status).toBe('pending');

    prisma.node.findFirst.mockResolvedValue(null);
    await expect(service.approvePlanAsOwner(admin, plan.id, APPROVAL_TOKEN))
      .rejects.toThrow(/outside the actor organization/);
    expect((service as any).agentClient.restart).not.toHaveBeenCalled();
  });

  it('blocks a tenant admin from planning a user update in another organization', async () => {
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.createWritePlan(tenantAssistant, {
      kind: 'update_user', payload: { email: target.email, deviceLimit: 3 },
    })).rejects.toThrow(/Plan target user not found/);
  });

  it('blocks a tenant admin from planning a payment for another organization user', async () => {
    prisma.user.findFirst.mockImplementation(async ({ where }: any) =>
      where.organizationId === 'org-1' ? null : { id: 'user-2', email: 'other@tenant.example.com' });

    await expect(service.createWritePlan(tenantAssistant, {
      kind: 'create_payment', payload: { userId: 'user-2', amount: 100 },
    })).rejects.toThrow(/Payment target user not found/);
  });

  it('blocks a tenant admin from approving a status plan for another organization user', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...target, organizationId: 'org-2' });
    prisma.user.findFirst.mockResolvedValue({ ...target, organizationId: 'org-2' });
    const plan = await service.createUserStatusPlan(tenantAssistant, input);

    await expect(service.approveUserStatusPlan(tenantAssistant, {
      planId: plan.id, approvalToken: APPROVAL_TOKEN,
    })).rejects.toThrow(/outside the actor organization/);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

});
