// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
import { Injectable } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { APP_VERSION } from '../../version';
import { McpActor, McpPlanService } from './mcp-plan.service';

const isOwnerActor = (actor: McpActor) => actor.isOwner !== false;
import { AgentClientService } from '../config/agent-client.service';

const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const toolError = (error: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Unexpected MCP error' }],
});

@Injectable()
export class McpService {
  constructor(
    private prisma: PrismaService,
    private plans: McpPlanService,
    private agentClient: AgentClientService,
  ) {}

  createServer(actor: McpActor) {
    const server = new McpServer(
      { name: 'xreystudio', version: APP_VERSION },
      {
        capabilities: { tools: {} },
        instructions:
          'Bridge to the XreyStudio control panel. Most tools are read-only. plan_user_status_change only prepares a plan (no data changes); approve_plan applies a pending plan only with an explicit owner approval token (MCP_APPROVAL_TOKEN). Plans expire after 5 minutes and are single-use.',
      },
    );

    // Обходим глубокую типизацию registerTool с zod-схемами (TS2589):
    // конфигурацию проверяет сам SDK во время выполнения.
    const tool = (name: string, config: any, cb: any) => (server as any).registerTool(name, config, cb);

    tool(
      'panel_status',
      { description: 'Panel version and high-level counts of users, nodes and subscriptions' },
      async () => {
        const org = isOwnerActor(actor) ? undefined : actor.organizationId || '__none__';
        const tenantWhere = org ? { organizationId: org } : {};
        const [users, nodes, templates, checks] = await Promise.all([
          this.prisma.user.count({ where: tenantWhere }),
          this.prisma.node.count({ where: tenantWhere }),
          this.prisma.subscriptionTemplate.count({ where: tenantWhere }),
          this.prisma.healthCheck.count({ where: org ? { node: { organizationId: org } } : {} }),
        ]);
        return text({ version: APP_VERSION, users, nodes, templates, healthChecks: checks });
      },
    );

    tool(
      'list_users',
      {
        description: 'List users with status, traffic and expiry (no passwords or tokens)',
        inputSchema: {
          search: z.string().optional().describe('Filter by email (case-insensitive)'),
          limit: z.number().int().min(1).max(100).optional().describe('Max rows, default 20'),
        },
      },
      async ({ search, limit }) => {
        const rows = await this.prisma.user.findMany({
          where: {
            ...(search ? { email: { contains: search, mode: 'insensitive' } } : {}),
            ...(isOwnerActor(actor) ? {} : { organizationId: actor.organizationId || '__none__' }),
          },
          select: {
            id: true,
            email: true,
            role: true,
            status: true,
            expiresAt: true,
            trafficUsed: true,
            trafficLimit: true,
            deviceLimit: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: limit ?? 20,
        });
        return text(rows);
      },
    );

    tool(
      'health_summary',
      {
        description: 'Latest client-eye check per inbound, with success rate and latency',
        inputSchema: { nodeId: z.string().optional().describe('Restrict to one node id') },
      },
      async ({ nodeId }) => {
        const checks = await this.prisma.healthCheck.findMany({
          where: {
            ...(nodeId ? { nodeId } : {}),
            ...(isOwnerActor(actor) ? {} : { node: { organizationId: actor.organizationId || '__none__' } }),
          },
          orderBy: { checkedAt: 'desc' },
          take: 500,
        });
        const latest = new Map<string, (typeof checks)[number]>();
        for (const check of checks) {
          const key = check.inboundId || `${check.nodeId}:${check.tag}`;
          if (!latest.has(key)) latest.set(key, check);
        }
        const rows = Array.from(latest.values()).map((c) => ({
          nodeId: c.nodeId,
          tag: c.tag,
          protocol: c.protocol,
          target: `${c.host}:${c.port}`,
          success: c.success,
          latencyMs: c.latencyMs,
          checkedAt: c.checkedAt,
        }));
        return text({
          total: rows.length,
          passed: rows.filter((r) => r.success).length,
          avgLatencyMs: rows.length
            ? Math.round(rows.reduce((sum, r) => sum + (r.latencyMs || 0), 0) / rows.length)
            : 0,
          checks: rows,
        });
      },
    );

    tool(
      'list_inbounds',
      {
        description: 'List configured inbounds (protocol, port, node, enabled)',
        inputSchema: { limit: z.number().int().min(1).max(200).optional() },
      },
      async ({ limit }) => {
        const rows = await this.prisma.inbound.findMany({
          where: isOwnerActor(actor) ? {} : { node: { organizationId: actor.organizationId || '__none__' } },
          select: {
            id: true,
            tag: true,
            protocol: true,
            port: true,
            enabled: true,
            node: { select: { id: true, name: true } },
          },
          orderBy: { tag: 'asc' },
          take: limit ?? 100,
        });
        return text(rows);
      },
    );

    tool(
      'list_subscription_templates',
      { description: 'List subscription templates and how many users use each one' },
      async () => {
        const rows = await this.prisma.subscriptionTemplate.findMany({
          where: isOwnerActor(actor) ? {} : { organizationId: actor.organizationId || '__none__' },
          select: {
            id: true,
            name: true,
            title: true,
            accent: true,
            enabled: true,
            _count: { select: { users: true } },
          },
          orderBy: { createdAt: 'desc' },
        });
        return text(rows);
      },
    );

    tool(
      'geodata_search',
      {
        description: 'Search the geosite/geoip routing catalog',
        inputSchema: {
          query: z.string().min(1).describe('Code, name or description fragment'),
          type: z.enum(['geosite', 'geoip']).optional(),
        },
      },
      async ({ query, type }) => {
        const q = query.toLowerCase();
        const rows = await this.prisma.geodataCategory.findMany({
          where: {
            ...(type ? { type } : {}),
            OR: [
              { code: { contains: q, mode: 'insensitive' } },
              { name: { contains: q, mode: 'insensitive' } },
              { description: { contains: q, mode: 'insensitive' } },
            ],
          },
          take: 30,
        });
        return text(
          rows.map((r) => ({ type: r.type, code: r.code, name: r.name, rule: `"${r.type}:${r.code}"` })),
        );
      },
    );

    tool(
      'plan_user_status_change',
      {
        description:
          'Create a plan to change a user status (email, status, reason). Does NOT modify data: saves a pending plan for 5 minutes and returns its id, the actor, old/new status and reason as text. Applying requires approve_plan with a separate owner token.',
        inputSchema: {
          email: z.string().email().max(320),
          status: z.enum([UserStatus.ACTIVE, UserStatus.DISABLED, UserStatus.EXPIRED]),
          reason: z.string().min(1).max(500),
        },
      },
      async (args: { email: string; status: UserStatus; reason: string }) => {
        try {
          const plan = await this.plans.createUserStatusPlan(actor, args);
          return text({
            message:
              'Plan created. No data was changed. To apply it, call approve_plan with the plan id and the owner approval token.',
            plan,
          });
        } catch (error) {
          return toolError(error);
        }
      },
    );

    const planTool = (name: string, description: string, schema: Record<string, any>, kind: string) => {
      tool(name, { description, inputSchema: schema }, async (args: Record<string, unknown>) => {
        try {
          const plan = await this.plans.createWritePlan(actor, {
            kind: kind as any,
            payload: { ...args },
            idempotencyKey: args.idempotencyKey as string | undefined,
          });
          return text({ message: 'Plan created. No data was changed. Approve with approve_plan and the owner token.', plan });
        } catch (error) {
          return toolError(error);
        }
      });
    };

    const idempotencyField = z.string().min(1).max(128).optional().describe('Optional key to deduplicate identical plans');
    const orgField = z.string().uuid().optional().nullable().describe('Organization UUID (owner scope only)');

    planTool('plan_create_user', 'Prepare creation of a VPN user (password is generated, subscription key is never returned)', {
      email: z.string().email().max(320),
      deviceLimit: z.number().int().min(0).max(1000).optional(),
      organizationId: orgField,
      idempotencyKey: idempotencyField,
    }, 'create_user');

    planTool('plan_update_user', 'Prepare status/limit changes for a user. Never changes role or password.', {
      email: z.string().email().max(320),
      status: z.enum([UserStatus.ACTIVE, UserStatus.DISABLED, UserStatus.EXPIRED]).optional(),
      deviceLimit: z.number().int().min(0).max(1000).optional(),
      expiresAt: z.string().datetime().optional().nullable(),
      idempotencyKey: idempotencyField,
    }, 'update_user');

    planTool('plan_create_inbound', 'Prepare a new VPN inbound (no secrets are accepted)', {
      tag: z.string().min(1).max(120),
      protocol: z.enum(['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http', 'mixed', 'dokodemo-door']),
      port: z.number().int().min(1).max(65535),
      nodeId: z.string().uuid().optional(),
      enabled: z.boolean().optional(),
      idempotencyKey: idempotencyField,
    }, 'create_inbound');

    planTool('plan_update_inbound', 'Prepare enabling or disabling an inbound', {
      id: z.string().uuid(),
      enabled: z.boolean(),
      idempotencyKey: idempotencyField,
    }, 'update_inbound');

    planTool('plan_create_rule', 'Prepare a routing rule', {
      name: z.string().min(1).max(120),
      type: z.enum(['domain', 'ip', 'port', 'network', 'inboundTag', 'protocol']),
      value: z.string().min(1).max(512),
      organizationId: orgField,
      idempotencyKey: idempotencyField,
    }, 'create_rule');

    planTool('plan_create_squad', 'Prepare a client squad', {
      name: z.string().min(1).max(120),
      enabled: z.boolean().optional(),
      organizationId: orgField,
      idempotencyKey: idempotencyField,
    }, 'create_squad');

    planTool('plan_create_template', 'Prepare a subscription page template', {
      name: z.string().min(1).max(120),
      title: z.string().min(1).max(200).optional(),
      organizationId: orgField,
      idempotencyKey: idempotencyField,
    }, 'create_template');

    planTool('plan_create_plan', 'Prepare a subscription plan (safe numeric fields only)', {
      name: z.string().min(1).max(120),
      price: z.number().min(0).max(1000000),
      currency: z.string().min(3).max(3).optional(),
      trafficGb: z.number().int().min(0).max(100000).optional(),
      durationDays: z.number().int().min(1).max(3650).optional(),
      deviceLimit: z.number().int().min(0).max(1000).optional(),
      enabled: z.boolean().optional(),
      idempotencyKey: idempotencyField,
    }, 'create_plan');

    planTool('plan_create_host', 'Prepare a routing host entry', {
      address: z.string().min(1).max(253),
      port: z.number().int().min(1).max(65535),
      sni: z.string().max(253).optional(),
      note: z.string().max(500).optional(),
      enabled: z.boolean().optional(),
      idempotencyKey: idempotencyField,
    }, 'create_host');

    if (isOwnerActor(actor)) {
      planTool('plan_create_organization', 'Prepare a new tenant organization (admin only)', {
        name: z.string().min(1).max(120),
        slug: z.string().min(1).max(120).regex(/^[a-z0-9-]+$/),
        idempotencyKey: idempotencyField,
      }, 'create_organization');
    }

    planTool('plan_create_payment', 'Prepare a payment record (does not mark it paid unless explicitly requested)', {
      userId: z.string().uuid(),
      amount: z.number().min(0).max(100000000),
      currency: z.string().min(3).max(3).optional(),
      status: z.enum(['PENDING', 'PAID']).optional(),
      provider: z.string().min(1).max(64).optional(),
      planId: z.string().uuid().optional(),
      idempotencyKey: idempotencyField,
    }, 'create_payment');

    if (isOwnerActor(actor)) {
      planTool('plan_plugin_set_status', 'Prepare a plugin status change (admin only)', {
        pluginId: z.string().uuid(),
        status: z.enum(['INSTALLED', 'ENABLED', 'DISABLED', 'QUARANTINED', 'FAILED']),
        idempotencyKey: idempotencyField,
      }, 'plugin_set_status');
    }

    planTool('plan_panel_settings', 'Prepare changes to non-secret panel settings', {
      language: z.enum(['ru', 'en']).optional(),
      theme: z.enum(['dark', 'light']).optional(),
      alertsEnabled: z.boolean().optional(),
      notifyOnNodeOffline: z.boolean().optional(),
      notifyOnBackup: z.boolean().optional(),
      metricsEnabled: z.boolean().optional(),
      rateLimit: z.number().int().min(1).max(10000).optional(),
      sessionMinutes: z.number().int().min(1).max(1440).optional(),
      updateCheckEnabled: z.boolean().optional(),
      updateChannel: z.enum(['stable', 'dev']).optional(),
      remoteAssistEnabled: z.boolean().optional(),
      remoteAssistTtlMs: z.number().int().min(900000).max(86400000).optional(),
      remoteAssistChannel: z.enum(['telegram', 'chat', 'email', 'webhook']).optional(),
      remoteAssistPlanRequired: z.boolean().optional(),
      idempotencyKey: idempotencyField,
    }, 'panel_settings');

    planTool('plan_backup_settings', 'Prepare safe backup schedule/retention changes', {
      enabled: z.boolean().optional(),
      intervalHours: z.number().int().min(1).max(720).optional(),
      retention: z.number().int().min(1).max(365).optional(),
      idempotencyKey: idempotencyField,
    }, 'backup_settings');

    if (actor.scope?.nodes === true) {
      planTool('plan_node_apply', 'Prepare applying a config revision to a node (requires nodes scope)', {
        nodeId: z.string().uuid(),
        idempotencyKey: idempotencyField,
      }, 'node_apply');
      planTool('plan_node_restart', 'Prepare restarting a node (requires nodes scope)', {
        nodeId: z.string().uuid(),
        idempotencyKey: idempotencyField,
      }, 'node_restart');
    }

    tool(
      'approve_plan',
      {
        description:
          'Apply a previously created user status plan using its planId and the explicit owner approvalToken from MCP_APPROVAL_TOKEN. Plans expire after 5 minutes and are single-use. Refuses to change the actor or an ADMIN account.',
        inputSchema: {
          planId: z.string().uuid(),
          approvalToken: z.string().min(1),
        },
      },
      async (args: { planId: string; approvalToken: string }) => {
        try {
          if (this.plans.isWritePlan(args.planId)) {
            const result = await this.plans.approveWritePlan(actor, args);
            return text({ message: 'Plan approved and applied.', ...result });
          }
          const result = await this.plans.approveUserStatusPlan(actor, args);
          return text({ message: 'Plan approved and applied.', ...result });
        } catch (error) {
          return toolError(error);
        }
      },
    );

    // Node diagnostics are available only when the owner explicitly granted
    // nodes=true for this remote-assist session. All calls go through the panel's
    // agent client: no SSH credentials or agent secrets are exposed to MCP.
    if (actor.scope?.nodes === true) {
      const nodeWhere = () => (actor.organizationId ? { organizationId: actor.organizationId } : {});
      const findNode = async (nodeId: string) => {
        const node = await this.prisma.node.findFirst({ where: { id: nodeId, ...nodeWhere() } });
        if (!node) throw new Error('Node not found in your organization');
        return node;
      };

      tool(
        'list_nodes',
        { description: 'List nodes in your organization with status, version and last error (no secrets)' },
        async () => {
          const nodes = await this.prisma.node.findMany({
            where: nodeWhere(),
            select: {
              id: true, name: true, address: true, status: true, agentVersion: true,
              lastError: true, lastSeenAt: true, organizationId: true,
            },
            take: 100,
          });
          return text(nodes);
        },
      );

      tool(
        'node_health',
        {
          description: 'Live health of one node through the panel agent client',
          inputSchema: { nodeId: z.string().uuid() },
        },
        async ({ nodeId }: { nodeId: string }) => {
          try {
            const node = await findNode(nodeId);
            const health = await this.agentClient.health(node);
            return text({ node: { id: node.id, name: node.name, status: node.status }, health });
          } catch (error) {
            return toolError(error);
          }
        },
      );

      tool(
        'node_logs',
        {
          description: 'Recent logs from a node (read-only)',
          inputSchema: {
            nodeId: z.string().uuid(),
            service: z.enum(['xray', 'singbox']),
            lines: z.number().int().min(1).max(200).optional(),
          },
        },
        async ({ nodeId, service, lines }: { nodeId: string; service: 'xray' | 'singbox'; lines?: number }) => {
          try {
            const node = await findNode(nodeId);
            const logs = await this.agentClient.getLogs(node, service, lines ?? 50);
            return text(logs);
          } catch (error) {
            return toolError(error);
          }
        },
      );

      tool(
        'node_revisions',
        {
          description: 'Recent applied config revisions for a node (read-only)',
          inputSchema: { nodeId: z.string().uuid() },
        },
        async ({ nodeId }: { nodeId: string }) => {
          try {
            await findNode(nodeId);
            const revisions = await this.prisma.configRevision.findMany({
              where: { nodeId }, orderBy: { version: 'desc' }, take: 20,
              select: { id: true, version: true, createdAt: true, applied: true },
            });
            return text(revisions);
          } catch (error) {
            return toolError(error);
          }
        },
      );
    }

    return server;
  }
}
