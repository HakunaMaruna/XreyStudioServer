// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { timingSafeEqual, createHash, randomUUID } = require('crypto');
const si = require('systeminformation');
const sidecar = require('./sidecar');
const {
  applyRelays,
  loadRelays,
  saveRelays,
  getRelays,
  getRelayStatus,
  getRelaySummary,
} = require('./relay');

const PANEL_URL = (process.env.PANEL_URL || 'http://localhost:3000').replace(/\/$/, '');
const AGENT_TOKEN = process.env.AGENT_TOKEN || '';
const AGENT_SECRET = process.env.AGENT_SECRET || process.env.AGENT_TOKEN || '';
const NODE_ID = process.env.NODE_ID || '';
const PORT = Number(process.env.PORT || 9090);
const CONFIG_PATH = process.env.XRAY_CONFIG_PATH || '/etc/xray/config.json';
const XRAY_BIN = process.env.XRAY_BIN || 'xray';
const XRAY_SERVICE = process.env.XRAY_SERVICE || 'xray';
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(CONFIG_PATH), 'backups');
const SINGBOX_CONFIG_PATH = process.env.SINGBOX_CONFIG_PATH || '/etc/sing-box/config.json';
const SINGBOX_BIN = process.env.SINGBOX_BIN || '/usr/local/bin/sing-box';
const SINGBOX_SERVICE = process.env.SINGBOX_SERVICE || 'sing-box';
const NODE_STUB_PORT = Number(process.env.NODE_STUB_PORT || 18080);
const NODE_STUB_ENABLED = process.env.NODE_STUB_ENABLED !== 'false';
const DECOY_PORT = Number(process.env.DECOY_PORT || 8443);
const DECOY_TLS_DIR = process.env.DECOY_TLS_DIR || '/etc/xss-agent/decoy';
const DECOY_HTTP_PORT = Number(process.env.DECOY_HTTP_PORT || 80);
const ACME_WEBROOT = process.env.ACME_WEBROOT || '/var/www/certbot';
const ACME_EMAIL = process.env.LE_EMAIL || 'admin@example.com';
const DECOY_RENEW_INTERVAL = Math.max(3600000, Number(process.env.DECOY_RENEW_INTERVAL_MS || 86400000));
const XRAY_STATS_ENABLED = process.env.XRAY_STATS_ENABLED === 'true';
const XRAY_API_HOST = process.env.XRAY_API_HOST || '127.0.0.1';
const XRAY_API_PORT = Number(process.env.XRAY_API_PORT || 8080);
const TRAFFIC_INTERVAL = Math.max(15000, Number(process.env.TRAFFIC_REPORT_INTERVAL || 60000));
const GEOCHECK_URL = process.env.GEOCHECK_URL || 'https://ipinfo.io/json';
const GEOCHECK_INTERVAL = Math.max(3600000, Number(process.env.GEOCHECK_INTERVAL || 21600000));
// Версия агента: панель сравнивает её со своей и показывает устаревшие ноды.
const AGENT_VERSION = (() => {
  if (process.env.AGENT_VERSION) return String(process.env.AGENT_VERSION).trim();
  try {
    return String(require('../package.json').version || '').trim() || 'unknown';
  } catch {
    return 'unknown';
  }
})();

let xrayStatus = 'unknown';
let singboxStatus = 'unknown';
let lastGood = null;
let lastConfigVersion = 0;
// Last rejected config (xray -test output) so the panel can show why Xray is not running.
let configError = null;
let lastConfigHash = { xray: null, singbox: null, amneziawg: null };
let amneziawgProcess = null;
let amneziawgStatus = 'unknown';
let naiveProcess = null;
let naiveStatus = 'unknown';
let lastNet = null;
let lastAppliedConfig = null;
let activeServer = null;
let xrayProcess = null;
let singboxProcess = null;
let decoyServer = null;
let acmeServer = null;
let decoyHost = process.env.DECOY_HOST || '';
try {
  if (!decoyHost) decoyHost = fs.readFileSync(path.join(DECOY_TLS_DIR, 'host.txt'), 'utf8').trim();
} catch {}
let renewing = false;
const STUB_PAGE = (() => {
  const file = path.join(__dirname, '..', 'assets', 'decoy.html');
  try { return fs.readFileSync(file, 'utf8'); } catch {
    return '<!doctype html><title>Welcome</title><h1>Welcome</h1><p>This site is under construction.</p>';
  }
})();
const XRAY_MANAGED = process.env.XRAY_MANAGED === 'true';
const SINGBOX_MANAGED = process.env.SINGBOX_MANAGED === 'true' || (XRAY_MANAGED && process.env.SINGBOX_MANAGED !== 'false');
const AMNEZIAWG_MANAGED = process.env.AMNEZIAWG_MANAGED === 'true';
const NAIVE_MANAGED = process.env.NAIVE_MANAGED === 'true';
const NAIVE_BIN = process.env.NAIVE_BIN || 'caddy-naive';
const NAIVE_CONFIG_PATH = process.env.NAIVE_CONFIG_PATH || '/etc/xss-agent/naive/Caddyfile';
const AMNEZIAWG_BIN = process.env.AMNEZIAWG_BIN || 'amneziawg-go';
const AMNEZIAWG_CONFIG_PATH = process.env.AMNEZIAWG_CONFIG_PATH || '/etc/amneziawg/awg0.conf';
const AMNEZIAWG_SERVICE = process.env.AMNEZIAWG_SERVICE || 'amneziawg';
const AMNEZIAWG_IFACE = process.env.AMNEZIAWG_IFACE || 'awg0';
const AMNEZIAWG_TOOLS_BIN = process.env.AMNEZIAWG_TOOLS_BIN || 'awg';
const AMNEZIAWG_QUICK_BIN = process.env.AMNEZIAWG_QUICK_BIN || 'amneziawg-quick';
const TLS_DIR = process.env.AGENT_TLS_DIR || '/etc/xss-agent/tls';
const lastUserStats = new Map();
let lastFailedEntries = [];

const app = express();

function isAuthorized(req) {
  const header = String(req.headers['x-agent-secret'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const expected = String(AGENT_SECRET || '');
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return Boolean(expected) && a.length === b.length && timingSafeEqual(a, b);
}

// Authenticate before parsing the (large) JSON body: unauthenticated requests
// must not be able to make the agent buffer 20 MB. `/health` stays public.
// Optional source allowlist (comma-separated IPs), e.g. master IP plus jump nodes.
const AGENT_ALLOWED_IPS = new Set(
  String(process.env.AGENT_ALLOWED_IPS || '').split(',').map((v) => v.trim()).filter(Boolean),
);
function clientIp(req) {
  const ip = String(req.socket?.remoteAddress || '');
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}
app.use((req, res, next) => {
  if (AGENT_ALLOWED_IPS.size === 0 || req.path === '/health') return next();
  const ip = clientIp(req);
  if (ip === '127.0.0.1' || ip === '::1' || AGENT_ALLOWED_IPS.has(ip)) return next();
  return res.status(403).json({ error: 'Forbidden' });
});

app.use((req, res, next) => {
  if (req.path === '/health') return next();
  if (!isAuthorized(req)) return res.status(403).json({ error: 'Forbidden' });
  return next();
});
const jsonParser = express.json({ limit: '20mb' });
app.use((req, res, next) => (req.path === '/health' ? next() : jsonParser(req, res, next)));

function run(cmd, args, timeout = 5000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: stdout || '', stderr: stderr || '', error: error?.message });
    });
  });
}

// Hostnames are used in certificate paths and certbot arguments; reject
// path separators, shell metacharacters and traversal.
function normalizeHostname(value) {
  const host = String(value || '').trim();
  if (!host || host.length > 253 || host.includes('..')) return null;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)) return null;
  return host;
}

function auth(req, res, next) {
  if (!isAuthorized(req)) return res.status(403).json({ error: 'Forbidden' });
  next();
}

function ensureDirs() {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function backupCurrent() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  const target = path.join(BACKUP_DIR, `config-${Date.now()}.json`);
  fs.copyFileSync(CONFIG_PATH, target);
  lastGood = target;
  try {
    const old = fs.readdirSync(BACKUP_DIR)
      .filter((name) => /^config-\d+\.json$/.test(name))
      .sort()
      .slice(0, -10);
    for (const name of old) fs.unlinkSync(path.join(BACKUP_DIR, name));
  } catch {}
  return target;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function configHash(config) {
  return createHash('sha256').update(stableStringify(config)).digest('hex');
}

function validateConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('Config must be an object');
  if (!Array.isArray(config.inbounds)) throw new Error('inbounds must be an array');
  if (!Array.isArray(config.outbounds)) throw new Error('outbounds must be an array');
  for (const inbound of config.inbounds) {
    if (!inbound.tag || !inbound.port || !inbound.protocol) {
      throw new Error('Inbound must have tag, port and protocol');
    }
  }
}

function validateSingbox(config) {
  if (!config || typeof config !== 'object') throw new Error('Sing-box config must be an object');
  if (!Array.isArray(config.inbounds)) throw new Error('sing-box inbounds must be an array');
  if (!Array.isArray(config.outbounds)) throw new Error('sing-box outbounds must be an array');
}

// В контейнере нет systemd — sing-box (как и Xray) живёт как дочерний процесс агента.
function stopManagedSingbox() {
  if (!singboxProcess) return;
  try { singboxProcess.kill('SIGTERM'); } catch {}
  singboxProcess = null;
}

async function startManagedSingbox() {
  stopManagedSingbox();
  const proc = spawn(SINGBOX_BIN, ['run', '-c', SINGBOX_CONFIG_PATH], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  singboxProcess = proc;
  proc.stdout.on('data', (d) => { const line = String(d).trim(); if (line) console.log('[sing-box]', line); });
  proc.stderr.on('data', (d) => { const line = String(d).trim(); if (line) console.error('[sing-box]', line); });
  proc.on('exit', (code, signal) => {
    if (singboxProcess !== proc) return;
    if (code && code !== 0) singboxStatus = 'error';
    else if (signal) singboxStatus = 'stopped';
    singboxProcess = null;
  });
  proc.on('error', (error) => {
    console.error(`sing-box spawn failed: ${error.message}`);
    if (singboxProcess === proc) { singboxStatus = 'error'; singboxProcess = null; }
  });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const ok = Boolean(singboxProcess === proc && proc.exitCode === null);
  singboxStatus = ok ? 'running' : 'error';
  return ok;
}

async function reloadSingboxService() {
  if (SINGBOX_MANAGED) {
    const ok = await startManagedSingbox();
    return { ok, stage: 'managed', error: ok ? null : 'sing-box exited during startup' };
  }
  const reload = await run('systemctl', ['reload-or-restart', SINGBOX_SERVICE], 10000);
  if (reload.ok) return { ok: true, stage: 'reload' };
  const restart = await run('systemctl', ['restart', SINGBOX_SERVICE], 10000);
  return { ok: restart.ok, stage: 'restart', error: restart.ok ? null : restart.stderr };
}

async function applySingboxConfig(config, version) {
  validateSingbox(config);
  const hash = configHash(config);
  if (hash === lastConfigHash.singbox) {
    console.log('sing-box config unchanged, skipping reload');
    return { engine: 'sing-box', applied: false, reloaded: false, skipped: true, version: lastConfigVersion };
  }
  fs.mkdirSync(path.dirname(SINGBOX_CONFIG_PATH), { recursive: true });
  const tmp = path.join(path.dirname(SINGBOX_CONFIG_PATH), `singbox-candidate-${Date.now()}.json`);
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  const test = await run(SINGBOX_BIN, ['check', '-c', tmp], 8000);
  if (!test.ok && !test.error?.includes('ENOENT')) {
    fs.unlinkSync(tmp);
    throw new Error(`sing-box config check failed: ${test.stderr || test.error}`);
  }
  fs.copyFileSync(tmp, SINGBOX_CONFIG_PATH);
  fs.unlinkSync(tmp);
  const reload = await reloadSingboxService();
  lastConfigHash.singbox = reload.ok ? hash : null;
  return { engine: 'sing-box', applied: true, reloaded: reload.ok, stage: reload.stage, error: reload.error || null, version: version || lastConfigVersion };
}

async function applyConfig(config, version) {
  lastAppliedConfig = config;
  if (config && (config.xray || config.singbox || config.amneziawg || config.naive)) {
    const results = [];
    if (config.xray) results.push(await applyXrayConfig(config.xray, version));
    if (config.singbox) results.push(await applySingboxConfig(config.singbox, version));
    if (config.amneziawg) results.push(await applyAmneziawgConfig(config.amneziawg, version));
    if (config.naive) results.push(await applyNaiveConfig(config.naive, version));
    const applied = results.every((r) => r.applied !== false || r.skipped === true);
    return { applied, engines: results, version: version || lastConfigVersion };
  }
  return applyXrayConfig(config, version);
}

// AmneziaWG userspace sidecar (amneziawg-go). Writes wg-quick .conf, then
// supervises the binary as a child process when AMNEZIAWG_MANAGED=true.
async function applyAmneziawgConfig(amneziawg, version) {
  const content = typeof amneziawg === 'string' ? amneziawg : (amneziawg && amneziawg.content) || '';
  const hash = sidecar.configHash(content);
  if (hash === lastConfigHash.amneziawg && amneziawgStatus === 'running') {
    return { applied: false, reloaded: false, skipped: true, version: lastConfigVersion };
  }
  try {
    const dir = require('path').dirname(AMNEZIAWG_CONFIG_PATH);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(AMNEZIAWG_CONFIG_PATH, content, { mode: 0o600 });
    let reload = { ok: true, stage: 'file', error: null };
    if (AMNEZIAWG_MANAGED) {
      // amneziawg-quick up reads the wg-quick .conf (incl. Address + AmneziaWG
      // params), starts amneziawg-go userspace, applies `awg setconf`, sets IP.
      const env = { ...process.env, WG_QUICK_USERSPACE_IMPLEMENTATION: AMNEZIAWG_BIN };
      // Bring down any previous interface, then up.
      await sidecar.runCommand(AMNEZIAWG_QUICK_BIN, ['down', AMNEZIAWG_CONFIG_PATH], 8000);
      const up = await sidecar.runCommand(AMNEZIAWG_QUICK_BIN, ['up', AMNEZIAWG_CONFIG_PATH], 15000);
      const ok = up.ok;
      reload = { ok, stage: 'managed', error: ok ? null : (up.stderr || up.output || 'amneziawg-quick up failed') };
      amneziawgStatus = ok ? 'running' : 'error';
      amneziawgProcess = null; // process supervised by amneziawg-quick/amneziawg-go
      void env; void AMNEZIAWG_TOOLS_BIN;
    } else {
      amneziawgStatus = 'ok';
    }
    lastConfigHash.amneziawg = reload.ok ? hash : null;
    return { applied: true, reloaded: reload.ok, version: version || lastConfigVersion, error: reload.error || null };
  } catch (e) {
    amneziawgStatus = 'error';
    lastConfigHash.amneziawg = null;
    return { applied: false, reloaded: false, error: String(e && e.message ? e.message : e).slice(0, 300) };
  }
}

// В контейнере нет systemd — Xray живёт как дочерний процесс агента.
function stopManagedXray() {
  if (!xrayProcess) return;
  try { xrayProcess.kill('SIGTERM'); } catch {}
  xrayProcess = null;
}

async function startManagedXray() {
  stopManagedXray();
  const proc = spawn(XRAY_BIN, ['run', '-c', CONFIG_PATH], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  xrayProcess = proc;
  proc.stdout.on('data', (d) => {
    const line = String(d).trim();
    if (line) console.log('[xray]', line);
  });
  proc.stderr.on('data', (d) => {
    const line = String(d).trim();
    if (line) console.error('[xray]', line);
  });
  proc.on('exit', (code, signal) => {
    // Старый процесс может испустить exit уже после того, как мы сохранили
    // ссылку на новый — не перетираем её.
    if (xrayProcess !== proc) return;
    if (code && code !== 0) xrayStatus = 'error';
    else if (signal) xrayStatus = 'stopped';
    xrayProcess = null;
  });
  proc.on('error', (error) => {
    console.error(`xray spawn failed: ${error.message}`);
    if (xrayProcess === proc) {
      xrayStatus = 'error';
      xrayProcess = null;
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const ok = Boolean(xrayProcess === proc && proc.exitCode === null);
  xrayStatus = ok ? 'running' : 'error';
  return ok;
}

async function reloadXrayService() {
  if (XRAY_MANAGED) {
    const ok = await startManagedXray();
    return { ok, stage: 'managed', error: ok ? null : 'xray exited during startup' };
  }
  const reload = await run('systemctl', ['reload-or-restart', XRAY_SERVICE], 10000);
  if (reload.ok) return { ok: true, stage: 'reload' };
  const restart = await run('systemctl', ['restart', XRAY_SERVICE], 10000);
  return { ok: restart.ok, stage: 'restart', error: restart.ok ? null : restart.stderr };
}

async function applyXrayConfig(config, version) {
  validateConfig(config);
  const hash = configHash(config);
  if (hash === lastConfigHash.xray && xrayStatus === 'running') {
    console.log('xray config unchanged, skipping reload');
    return { applied: false, reloaded: false, skipped: true, version: lastConfigVersion, managed: XRAY_MANAGED };
  }
  ensureDirs();
  const tmp = path.join(BACKUP_DIR, `candidate-${Date.now()}.json`);
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  const test = await run(XRAY_BIN, ['run', '-test', '-c', tmp], 8000);
  if (!test.ok) {
    fs.unlinkSync(tmp);
    throw new Error(`Xray config test failed: ${test.stderr || test.error}`);
  }
  backupCurrent();
  fs.copyFileSync(tmp, CONFIG_PATH);
  // Config holds Reality private keys; in managed mode xray runs as the agent user.
  if (XRAY_MANAGED) { try { fs.chmodSync(CONFIG_PATH, 0o600); } catch {} }
  fs.unlinkSync(tmp);
  lastConfigVersion = version || lastConfigVersion;
  const reload = await reloadXrayService();
  xrayStatus = reload.ok ? 'running' : 'error';
  lastConfigHash.xray = reload.ok ? hash : null;
  return {
    applied: true,
    reloaded: reload.ok,
    version: lastConfigVersion,
    managed: XRAY_MANAGED,
    error: reload.error || null,
  };
}

function parseStatValue(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw);
    const stats = parsed.stat || [];
    return stats.reduce((sum, item) => sum + Number(item.value || 0), 0);
  } catch {
    // Старые версии Xray печатали просто число.
    const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (/^\d+$/.test(lines[i])) return Number(lines[i]);
    }
    return 0;
  }
}

async function queryUserStat(email, direction) {
  const server = `${XRAY_API_HOST}:${XRAY_API_PORT}`;
  const name = `user>>>${email}>>>traffic>>>${direction}`;
  // В Xray 26 команда statsq переименована в statsquery и принимает -pattern.
  let result = await run(XRAY_BIN, ['api', 'statsquery', '--server', server, '-pattern', name], 3000);
  if (!result.ok && /unknown command/i.test(result.stderr || '')) {
    result = await run(XRAY_BIN, ['api', 'statsq', '--server', server, '--name', name], 3000);
  }
  return result.ok ? parseStatValue(result.stdout) : 0;
}

function parseStatsOutput(stdout) {
  const raw = String(stdout || '').trim();
  const result = new Map();
  if (!raw) return result;
  let stats;
  try {
    stats = JSON.parse(raw).stat || [];
  } catch {
    // Старые версии Xray печатают «имя значение» по строке.
    stats = raw.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
      const parts = line.split(/\s+/);
      return { name: parts[0], value: parts[1] };
    });
  }
  for (const item of stats) {
    const match = /^user>>>(.+)>>>traffic>>>(uplink|downlink)$/.exec(String(item?.name || ''));
    if (!match) continue;
    const value = Number(item.value);
    if (!Number.isFinite(value)) continue;
    const entry = result.get(match[1]) || { uplink: 0, downlink: 0 };
    entry[match[2]] = value;
    result.set(match[1], entry);
  }
  return result;
}

// Один запрос вместо двух процессов на каждого пользователя.
// Возвращает null, если pattern-запрос не поддержан — тогда вызывается старый путь.
async function collectTrafficEntriesPattern(emails) {
  if (!emails.size) return [];
  const server = `${XRAY_API_HOST}:${XRAY_API_PORT}`;
  let result = await run(XRAY_BIN, ['api', 'statsquery', '--server', server, '-pattern', 'user>>>'], 15000);
  if (!result.ok && /unknown command|unknown flag|flag provided but not defined/i.test(result.stderr || '')) {
    result = await run(XRAY_BIN, ['api', 'statsq', '--server', server, '--pattern', 'user>>>'], 15000);
  }
  if (!result.ok) return null;
  const all = parseStatsOutput(result.stdout);
  if (!all.size) return null;
  const entries = [];
  for (const email of emails) {
    const current = all.get(email);
    if (!current) continue;
    const uplink = Number(current.uplink || 0);
    const downlink = Number(current.downlink || 0);
    const previous = lastUserStats.get(email) || { uplink: 0, downlink: 0 };
    const up = Math.max(0, uplink - previous.uplink);
    const down = Math.max(0, downlink - previous.downlink);
    lastUserStats.set(email, { uplink, downlink });
    if (up || down) entries.push({ email, up, down });
  }
  return entries;
}

async function collectTrafficEntriesLegacy(emails) {
  const entries = [];
  for (const email of emails) {
    const uplink = await queryUserStat(email, 'uplink');
    const downlink = await queryUserStat(email, 'downlink');
    const previous = lastUserStats.get(email) || { uplink: 0, downlink: 0 };
    const up = Math.max(0, uplink - previous.uplink);
    const down = Math.max(0, downlink - previous.downlink);
    lastUserStats.set(email, { uplink, downlink });
    if (up || down) entries.push({ email, up, down });
  }
  return entries;
}

async function collectTrafficEntries() {
  if (!XRAY_STATS_ENABLED) return [];
  const config = lastAppliedConfig?.xray || lastAppliedConfig;
  const emails = new Set();
  for (const inbound of config?.inbounds || []) {
    for (const client of inbound.settings?.clients || []) {
      if (client.email) emails.add(client.email);
    }
  }

  let entries = await collectTrafficEntriesPattern(emails);
  if (entries === null) entries = await collectTrafficEntriesLegacy(emails);
  lastFailedEntries = entries;
  return entries;
}

async function sendTraffic() {
  try {
    const entries = await collectTrafficEntries();
    if (!entries.length) return;
    const res = await fetch(`${PANEL_URL}/api/nodes/${NODE_ID}/traffic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AGENT_TOKEN}` },
      body: JSON.stringify({ entries }),
    });
    if (!res.ok) throw new Error(`panel returned ${res.status}`);
  } catch (e) {
    // Дельта уже обнулена в collectTrafficEntries — возвращаем её,
    // чтобы неудачный отчёт не потерял трафик между опросами.
    for (const entry of lastFailedEntries || []) {
      const previous = lastUserStats.get(entry.email) || { uplink: 0, downlink: 0 };
      lastUserStats.set(entry.email, {
        uplink: Math.max(0, previous.uplink - entry.up),
        downlink: Math.max(0, previous.downlink - entry.down),
      });
    }
    lastFailedEntries = [];
    console.error('traffic report failed', e.message);
  }
}

function inboundPorts() {
  const ports = new Set();
  const collect = (config) => {
    for (const inbound of config?.inbounds || []) {
      if (inbound.port) ports.add(Number(inbound.port));
    }
  };
  if (lastAppliedConfig?.xray || lastAppliedConfig?.singbox) {
    collect(lastAppliedConfig.xray);
    collect(lastAppliedConfig.singbox);
  } else {
    collect(lastAppliedConfig);
  }
  return ports;
}

function countConnections() {
  const ports = inboundPorts();
  if (!ports.size) return 0;
  let count = 0;
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      // Local address is hex "IP:PORT", state 01 == TCP_ESTABLISHED.
      if (cols.length < 4 || cols[3] !== '01') continue;
      const port = parseInt((cols[1].split(':')[1] || ''), 16);
      if (ports.has(port)) count++;
    }
  }
  return count;
}

async function collectMetrics() {
  const [cpu, mem, fsSize, net] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.fsSize(),
    si.networkStats(),
  ]);
  let up = 0;
  let down = 0;
  for (const iface of net || []) {
    up += iface.tx_bytes || 0;
    down += iface.rx_bytes || 0;
  }
  let trafficUp = 0;
  let trafficDown = 0;
  if (lastNet) {
    trafficUp = Math.max(0, up - lastNet.up);
    trafficDown = Math.max(0, down - lastNet.down);
  }
  lastNet = { up, down };
  return {
    cpu: Number(cpu.currentLoad?.toFixed(2) || 0),
    ram: Number((((mem.used || 0) / (mem.total || 1)) * 100).toFixed(2)),
    disk: Number(fsSize?.[0]?.use || 0),
    trafficUp,
    trafficDown,
    connections: countConnections(),
    xray: xrayStatus,
    singbox: singboxStatus,
    configError: configError ? configError.message : null,
  };
}

async function sendMetrics() {
  try {
    const metrics = await collectMetrics();
    await fetch(`${PANEL_URL}/api/nodes/${NODE_ID}/metrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AGENT_TOKEN}` },
      body: JSON.stringify({ ...metrics, agentVersion: AGENT_VERSION }),
    });
  } catch (e) {
    console.error('metrics failed', e.message);
  }
}

// Геолокация исходящего IP ноды — чтобы в панели было видно, откуда выходит трафик.
async function checkGeo() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let data;
    try {
      const res = await fetch(GEOCHECK_URL, { signal: controller.signal });
      if (!res.ok) throw new Error(`geo service returned ${res.status}`);
      data = await res.json();
    } finally {
      clearTimeout(timer);
    }
    const org = String(data.org || '');
    const asn = org.match(/^AS\d+/)?.[0] || '';
    const payload = JSON.stringify({
      ip: data.ip || '',
      countryCode: data.country || '',
      city: data.city || '',
      asn,
      org,
    });
    // Панель может ещё подниматься сразу после docker compose up — повторяем.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const res = await fetch(`${PANEL_URL}/api/nodes/${NODE_ID}/geo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AGENT_TOKEN}` },
        body: payload,
      });
      if (res.ok) break;
      if (attempt === 3) throw new Error(`geo report failed: ${res.status}`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    console.log(`geo updated: ${data.country || '??'} ${data.city || ''} ${data.ip || ''}`);
  } catch (e) {
    console.error('geocheck failed', e.message);
  }
}

async function register() {
  try {
    const res = await fetch(`${PANEL_URL}/api/nodes/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AGENT_TOKEN}` },
      body: JSON.stringify({ nodeId: NODE_ID, address: process.env.NODE_ADDRESS, agentVersion: AGENT_VERSION }),
    });
    console.log(`register: ${res.status} (agent ${AGENT_VERSION})`, await res.text());
    if (!res.ok && res.status !== 404) console.error(`register: panel returned ${res.status}`);
  } catch (e) {
    console.error('register failed', e.message);
  }
}

async function pullConfig() {
  try {
    const res = await fetch(`${PANEL_URL}/api/nodes/${NODE_ID}/config`, {
      headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
    });
    if (!res.ok) {
      console.error(`pull config failed: panel returned ${res.status}`);
      return;
    }
    const data = await res.json();
    if (!data.config || data.version <= lastConfigVersion) return;
    let result;
    try {
      result = await applyConfig(data.config, data.version);
    } catch (e) {
      configError = { version: data.version, message: String(e.message || e).slice(-1500) };
      throw e;
    }
    configError = null;
    console.log('pulled config', result);
  } catch (e) {
    console.error('pull config failed', e.message);
  }
}

app.post('/decoy-certificate', auth, (req, res) => {
  const { payload, ...root } = req.body || {};
  const { certificate, privateKey, hostname } = { ...root, ...(payload || {}) };
  const host = normalizeHostname(hostname);
  if (!certificate || !privateKey || !host) {
    return res.status(400).json({ error: 'certificate, privateKey and a valid hostname are required' });
  }
  try {
    decoyHost = host;
    saveDecoyCertificate(certificate, privateKey, decoyHost);
    startDecoyServer();
    res.json({ installed: true, hostname: decoyHost, port: DECOY_PORT, https: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/decoy/renew', auth, async (_req, res) => {
  try {
    const result = await renewDecoyCertificate();
    res.json(result);
  } catch (error) {
    res.status(502).json({ renewed: false, error: error.message });
  }
});

/** Globally routable IPv6 addresses assigned to this host (for the panel's IPv6 entry). */
function globalIPv6Addresses() {
  const out = [];
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const item of addresses || []) {
      if (item.family !== 'IPv6' || item.internal) continue;
      const address = item.address.split('%')[0];
      if (!address || /^(fe80|fc|fd|::1)/i.test(address)) continue;
      if (!out.includes(address)) out.push(address);
    }
  }
  return out;
}

/**
 * One-off connectivity/auth probe through an arbitrary Xray outbound.
 * Used by the panel to check balancer members without touching the live config.
 */
app.post('/probe', auth, async (req, res) => {
  const url = String(req.body?.url || '');
  const outbound = req.body?.outbound;
  const timeoutSec = Math.min(30, Math.max(2, Number(req.body?.timeoutSec) || 10));
  if (!/^https?:\/\//i.test(url) || !outbound || typeof outbound !== 'object') {
    return res.status(400).json({ ok: false, error: 'url and outbound are required' });
  }
  const id = randomUUID();
  const port = 22000 + Math.floor(Math.random() * 20000);
  const file = path.join(os.tmpdir(), `xss-probe-${id}.json`);
  const config = {
    log: { loglevel: 'none' },
    inbounds: [{ tag: 'probe-in', listen: '127.0.0.1', port, protocol: 'http', settings: {} }],
    outbounds: [
      { ...outbound, tag: 'probe-out' },
      { protocol: 'freedom', tag: 'direct' },
    ],
    routing: { rules: [{ type: 'field', inboundTag: ['probe-in'], outboundTag: 'probe-out' }] },
  };
  let child = null;
  try {
    fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
    child = spawn(XRAY_BIN, ['run', '-c', file], { stdio: 'ignore' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (child.exitCode !== null) throw new Error(`xray exited with ${child.exitCode}`);
    const stdout = await new Promise((resolve) => {
      execFile('curl', [
        '-s', '-o', '/dev/null', '-w', '%{http_code} %{time_total}',
        '--max-time', String(timeoutSec), '--proxy', `http://127.0.0.1:${port}`, url,
      ], { timeout: (timeoutSec + 2) * 1000 }, (error, out, err) => resolve({ error, out: String(out || ''), stderr: String(err || '') }));
    });
    if (stdout.error) throw new Error(`${stdout.error.message || stdout.error} ${stdout.stderr}`.slice(0, 300));
    const [codeRaw, timeRaw] = stdout.out.trim().split(/\s+/);
    const status = Number(codeRaw) || 0;
    res.json({ ok: status >= 200 && status < 400, status, latencyMs: Math.round(Number(timeRaw || 0) * 1000) });
  } catch (e) {
    res.status(400).json({ ok: false, error: String(e.message || e).slice(0, 300) });
  } finally {
    if (child && child.exitCode === null) child.kill('SIGTERM');
    try { fs.unlinkSync(file); } catch {}
  }
});

app.get('/health', (req, res) => {
  const base = { status: 'ok', nodeId: NODE_ID, xray: xrayStatus, singbox: singboxStatus, version: lastConfigVersion, agentVersion: AGENT_VERSION };
  // The error text may include config details, so only the panel sees it.
  if (isAuthorized(req) && configError) base.configError = configError;
  // Relay targets and node addresses are only for the panel.
  if (!isAuthorized(req)) return res.json(base);
  res.json({ ...base, relays: getRelaySummary(), ipv6Addresses: globalIPv6Addresses() });
});

app.get('/metrics', auth, async (req, res) => {
  res.json(await collectMetrics());
});

app.post('/config', auth, async (req, res) => {
  try {
    const body = req.body || {};
    const hasRelays = Object.prototype.hasOwnProperty.call(body, 'relays');
    const hasConfig = body.config != null;
    let result = {};
    if (hasConfig || !hasRelays) {
      try {
        result = await applyConfig(body.config || body, body.version || 0);
      } catch (e) {
        configError = { version: body.version || 0, message: String(e.message || e).slice(-1500) };
        throw e;
      }
      configError = null;
    }
    // A panel "apply" can push Xray config and relays in one request.
    if (hasRelays) {
      const relays = Array.isArray(body.relays) ? body.relays : [];
      result.relays = applyRelays(relays);
      saveRelays(relays);
      result.applied = result.applied !== false;
    }
    res.json(result);
  } catch (e) {
    xrayStatus = 'error';
    res.status(400).json({ applied: false, error: e.message });
  }
});

app.post('/relays', auth, (req, res) => {
  try {
    if (!Array.isArray(req.body?.relays)) {
      return res.status(400).json({ applied: false, error: 'relays must be an array' });
    }
    const relays = req.body.relays;
    const counts = applyRelays(relays);
    saveRelays(relays);
    res.json({ applied: true, ...counts });
  } catch (e) {
    res.status(400).json({ applied: false, error: e.message });
  }
});

app.get('/relays', auth, (req, res) => {
  res.json({ relays: getRelays(), status: getRelayStatus() });
});

function buildShapingScript(rules) {
  const safe = (rules || []).map((r) => ({
    port: Math.max(1, Math.min(65535, parseInt(r.port, 10) || 0)),
    up: Math.max(0, Math.min(100000, parseInt(r.speedUpMbps, 10) || 0)),
    down: Math.max(0, Math.min(100000, parseInt(r.speedDownMbps, 10) || 0)),
  })).filter((r) => r.port > 0);
  const lines = [
    'set -e',
    'command -v tc >/dev/null 2>&1 || { echo NO_TC; exit 2; }',
    'command -v iptables >/dev/null 2>&1 || { echo NO_IPTABLES; exit 2; }',
    "IFACE=$(ip route show default | awk '/default/{print $5; exit}')",
    '[ -n "$IFACE" ] || { echo NO_IFACE; exit 3; }',
    'tc qdisc replace dev "$IFACE" root handle 1: htb default 9999 2>/dev/null || tc qdisc add dev "$IFACE" root handle 1: htb default 9999',
    'tc class replace dev "$IFACE" parent 1: classid 1:9999 htb rate 10gbit ceil 10gbit 2>/dev/null || true',
  ];
  for (const r of safe) {
    const markDown = 10000 + r.port;
    const markUp = 20000 + r.port;
    const hexDown = markDown.toString(16);
    const hexUp = markUp.toString(16);
    lines.push(
      `tc filter del dev "$IFACE" parent 1: protocol ip prio 1 handle 0x${hexDown} fw 2>/dev/null || true`,
      `tc filter del dev "$IFACE" parent 1: protocol ip prio 1 handle 0x${hexUp} fw 2>/dev/null || true`,
      `tc class del dev "$IFACE" classid 1:${markDown} 2>/dev/null || true`,
      `tc class del dev "$IFACE" classid 1:${markUp} 2>/dev/null || true`,
      `iptables -t mangle -D OUTPUT -p tcp --sport ${r.port} -j MARK --set-mark ${markDown} 2>/dev/null || true`,
      `iptables -t mangle -D OUTPUT -p udp --sport ${r.port} -j MARK --set-mark ${markDown} 2>/dev/null || true`,
      `iptables -t mangle -D PREROUTING -p tcp --dport ${r.port} -j MARK --set-mark ${markUp} 2>/dev/null || true`,
      `iptables -t mangle -D PREROUTING -p udp --dport ${r.port} -j MARK --set-mark ${markUp} 2>/dev/null || true`,
    );
    if (r.down > 0) {
      lines.push(
        `tc class replace dev "$IFACE" parent 1: classid 1:${markDown} htb rate ${r.down}mbit ceil ${r.down}mbit`,
        `tc filter replace dev "$IFACE" parent 1: protocol ip prio 1 handle 0x${hexDown} fw flowid 1:${markDown}`,
        `iptables -t mangle -A OUTPUT -p tcp --sport ${r.port} -j MARK --set-mark ${markDown}`,
        `iptables -t mangle -A OUTPUT -p udp --sport ${r.port} -j MARK --set-mark ${markDown}`,
      );
    }
    if (r.up > 0) {
      lines.push(
        `tc class replace dev "$IFACE" parent 1: classid 1:${markUp} htb rate ${r.up}mbit ceil ${r.up}mbit`,
        `tc filter replace dev "$IFACE" parent 1: protocol ip prio 1 handle 0x${hexUp} fw flowid 1:${markUp}`,
        `iptables -t mangle -A PREROUTING -p tcp --dport ${r.port} -j MARK --set-mark ${markUp}`,
        `iptables -t mangle -A PREROUTING -p udp --dport ${r.port} -j MARK --set-mark ${markUp}`,
      );
    }
  }
  lines.push('echo OK');
  return lines.join('\n');
}

app.post('/shaping', auth, async (req, res) => {
  const rules = Array.isArray(req.body?.rules) ? req.body.rules : [];
  if (rules.length === 0) return res.status(400).json({ error: 'rules must be a non-empty array' });
  if (rules.length > 200) return res.status(400).json({ error: 'too many rules' });
  const script = buildShapingScript(rules);
  const result = await run('sh', ['-c', script], 30000);
  if (!result.ok || !String(result.stdout).includes('OK')) {
    return res.status(500).json({ applied: false, error: result.stderr || result.error || result.stdout || 'failed' });
  }
  res.json({ applied: true, count: rules.length });
});

app.post('/rollback', auth, async (req, res) => {
  if (!lastGood || !fs.existsSync(lastGood)) {
    return res.status(400).json({ error: 'No backup available' });
  }
  fs.copyFileSync(lastGood, CONFIG_PATH);
  lastConfigHash = { xray: null, singbox: null };
  lastConfigVersion = 0;
  const result = await reloadXrayService();
  res.json({ rolledBack: true, reloaded: result.ok, managed: XRAY_MANAGED });
});

app.post('/restart-xray', auth, async (req, res) => {
  const result = await reloadXrayService();
  xrayStatus = result.ok ? 'running' : 'error';
  res.json({ restarted: result.ok, managed: XRAY_MANAGED, error: result.error || null });
});

app.get('/logs', auth, async (req, res) => {
  const singbox = req.query.service === 'singbox';
  const service = singbox ? SINGBOX_SERVICE : XRAY_SERVICE;
  const lines = Math.min(1000, Math.max(1, Number(req.query.lines) || 200));
  const result = await run('journalctl', ['-u', service, '-n', String(lines), '--no-pager', '-o', 'cat'], 10000);
  let output = result.ok ? result.stdout : '';
  const logPath = singbox ? process.env.SINGBOX_LOG_PATH : process.env.XRAY_LOG_PATH;
  if (!output && logPath && fs.existsSync(logPath)) {
    output = fs.readFileSync(logPath, 'utf8').split('\n').slice(-lines).join('\n');
  }
  res.json({
    service,
    lines,
    output: String(output || '').slice(-200000),
    source: result.ok ? 'journalctl' : logPath ? 'file' : 'unavailable',
    error: result.ok || output ? null : result.stderr || result.error || null,
  });
});

app.post('/certificate', auth, (req, res) => {
  const { payload, ...root } = req.body || {};
  const { certificate, privateKey, hostname } = { ...root, ...(payload || {}) };
  const host = normalizeHostname(hostname);
  if (!certificate || !privateKey || !host) {
    return res.status(400).json({ error: 'certificate, privateKey and a valid hostname are required' });
  }
  try {
    fs.mkdirSync(TLS_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(TLS_DIR, 'fullchain.pem'), certificate, { mode: 0o600 });
    fs.writeFileSync(path.join(TLS_DIR, 'privkey.pem'), privateKey, { mode: 0o600 });
    startServer({
      cert: fs.readFileSync(path.join(TLS_DIR, 'fullchain.pem')),
      key: fs.readFileSync(path.join(TLS_DIR, 'privkey.pem')),
    });
    console.log(`installed TLS certificate for ${host}`);
    res.json({ installed: true, hostname: host, https: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/** Local TLS site used as a Reality destination. Never bound to a public interface. */
function startDecoyServer() {
  if (decoyServer) {
    try { decoyServer.close(); } catch {}
    decoyServer = null;
  }
  const certPath = path.join(DECOY_TLS_DIR, 'fullchain.pem');
  const keyPath = path.join(DECOY_TLS_DIR, 'privkey.pem');
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    // Reality需要一个可达的本地dest。自动安装自带的自签名证书，避免新节点在
    // wizard 未能及时下发 ACME 证书时完全无法建立连接。
    try {
      fs.mkdirSync(DECOY_TLS_DIR, { recursive: true, mode: 0o700 });
      fs.copyFileSync(path.join(__dirname, '..', 'assets', 'decoy-selfsigned.pem'), certPath);
      fs.copyFileSync(path.join(__dirname, '..', 'assets', 'decoy-selfsigned.key'), keyPath);
      fs.chmodSync(certPath, 0o600);
      fs.chmodSync(keyPath, 0o600);
      console.log('installed bundled self-signed decoy certificate');
    } catch (error) {
      console.error(`decoy certificate setup failed: ${error.message}`);
      return;
    }
  }
  const server = https.createServer(
    { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) },
    (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(STUB_PAGE);
    },
  );
  server.on('error', (error) => console.error(`decoy server error: ${error.message}`));
  decoyServer = server;
  server.listen(DECOY_PORT, '127.0.0.1', () => {
    console.log(`decoy site listening on 127.0.0.1:${DECOY_PORT}`);
  });
}

/** HTTP-01 responder for ACME; no default site is exposed on the public IP. */
function startAcmeServer() {
  const server = http.createServer((req, res) => {
    let pathname = '';
    try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch {}
    if (pathname.startsWith('/.well-known/acme-challenge/')) {
      const token = path.basename(pathname);
      const file = path.join(ACME_WEBROOT, '.well-known', 'acme-challenge', token);
      if (/^[A-Za-z0-9_-]+$/.test(token) && fs.existsSync(file)) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(fs.readFileSync(file, 'utf8'));
        return;
      }
    }
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (decoyHost && host && host !== decoyHost.toLowerCase()) {
      res.socket?.destroy();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(STUB_PAGE);
  });
  server.on('error', (error) => console.error(`ACME server error: ${error.message}`));
  acmeServer = server;
  server.listen(DECOY_HTTP_PORT, '0.0.0.0', () => {
    console.log(`ACME HTTP-01 responder listening on :${DECOY_HTTP_PORT}`);
  });
}

function saveDecoyCertificate(certificate, privateKey, hostname) {
  fs.mkdirSync(DECOY_TLS_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(DECOY_TLS_DIR, 'fullchain.pem'), certificate, { mode: 0o600 });
  fs.writeFileSync(path.join(DECOY_TLS_DIR, 'privkey.pem'), privateKey, { mode: 0o600 });
  if (hostname) fs.writeFileSync(path.join(DECOY_TLS_DIR, 'host.txt'), hostname, { mode: 0o600 });
}

async function renewDecoyCertificate() {
  const host = normalizeHostname(decoyHost);
  if (!host || renewing) return { renewed: false, reason: host ? 'busy' : 'no decoy host' };
  renewing = true;
  try {
    fs.mkdirSync(ACME_WEBROOT, { recursive: true });
    const result = await run('certbot', [
      'certonly', '--webroot', '-w', ACME_WEBROOT, '-d', host,
      '--email', ACME_EMAIL, '--agree-tos', '--non-interactive', '--keep-until-expiring',
      '--cert-name', host,
    ], 120000);
    if (!result.ok) throw new Error(result.stderr || result.error || 'certbot failed');
    const live = `/etc/letsencrypt/live/${host}`;
    saveDecoyCertificate(fs.readFileSync(path.join(live, 'fullchain.pem'), 'utf8'),
      fs.readFileSync(path.join(live, 'privkey.pem'), 'utf8'), host);
    startDecoyServer();
    return { renewed: true };
  } finally {
    renewing = false;
  }
}

function startServer(tlsOptions) {
  if (activeServer) {
    try { activeServer.close(); } catch {}
  }
  const server = tlsOptions ? https.createServer(tlsOptions, app) : http.createServer(app);
  server.on('error', (error) => {
    console.error(`agent server error: ${error.message}`);
  });
  activeServer = server;
  server.listen(PORT, () => console.log(`XSS agent listening on ${PORT}${tlsOptions ? ' (https)' : ''}`));
}

register();
setInterval(sendMetrics, 15000);
setInterval(pullConfig, 30000);
if (XRAY_STATS_ENABLED) {
  setInterval(sendTraffic, TRAFFIC_INTERVAL);
  setTimeout(sendTraffic, 5000);
}
setTimeout(sendMetrics, 1000);
setTimeout(pullConfig, 3000);
setTimeout(checkGeo, 10000);
setInterval(checkGeo, GEOCHECK_INTERVAL);

const tlsCert = process.env.AGENT_TLS_CERT;
const tlsKey = process.env.AGENT_TLS_KEY;
let tlsOptions = null;
if (tlsCert && tlsKey) {
  try {
    tlsOptions = {
      cert: fs.readFileSync(tlsCert),
      key: fs.readFileSync(tlsKey),
      ca: process.env.AGENT_TLS_CA ? fs.readFileSync(process.env.AGENT_TLS_CA) : undefined,
      requestCert: Boolean(process.env.AGENT_TLS_CA),
      rejectUnauthorized: Boolean(process.env.AGENT_TLS_CA),
    };
  } catch (error) {
    console.error(`agent TLS setup failed, falling back to HTTP: ${error.message}`);
  }
}
startServer(tlsOptions);

// Loopback decoy site for Xray fallbacks. It is never exposed on a public
// interface; only Xray's local fallback can reach it.
if (NODE_STUB_ENABLED && Number.isInteger(NODE_STUB_PORT) && NODE_STUB_PORT > 0 && NODE_STUB_PORT < 65536) {
  http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(STUB_PAGE);
  }).listen(NODE_STUB_PORT, '127.0.0.1', () => {
    console.log(`legacy decoy site listening on 127.0.0.1:${NODE_STUB_PORT}`);
  }).on('error', (error) => {
    console.error(`legacy decoy site failed on 127.0.0.1:${NODE_STUB_PORT}: ${error.message}`);
  });
}
startDecoyServer();
startAcmeServer();
setInterval(() => {
  renewDecoyCertificate().catch((error) => console.error(`decoy renewal failed: ${error.message}`));
}, DECOY_RENEW_INTERVAL);

// При перезапуске контейнера конфиг уже лежит на диске — поднимаем Xray сразу,
// не дожидаясь следующего pullConfig (панель может быть временно недоступна).
if (XRAY_MANAGED && fs.existsSync(CONFIG_PATH)) {
  setTimeout(async () => {
    try {
      const ok = await startManagedXray();
      console.log(`managed xray restored from ${CONFIG_PATH}: ${ok ? 'ok' : 'failed'}`);
      lastConfigVersion = lastConfigVersion || 1;
    } catch (error) {
      console.error('managed xray start failed', error.message);
    }
  }, 1500);
}

// Persisted relays are restored on startup so they survive agent restarts.
try {
  const savedRelays = loadRelays();
  if (savedRelays.length) {
    const counts = applyRelays(savedRelays);
    console.log(`relays restored: ${counts.configured} configured, ${counts.started} started`);
  }
} catch (error) {
  console.error(`relay restore failed: ${error.message}`);
}

// NaiveProxy sidecar: caddy-naive with forward_proxy. config can be a raw
// Caddyfile string or {caddyfile}/{content}.
async function applyNaiveConfig(naive, version) {
  const caddyfile = typeof naive === 'string' ? naive : (naive && (naive.caddyfile || naive.content)) || '';
  const hash = sidecar.configHash(caddyfile);
  try {
    const dir = require('path').dirname(NAIVE_CONFIG_PATH);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(NAIVE_CONFIG_PATH, caddyfile, { mode: 0o600 });
    let reload = { ok: true, stage: 'file', error: null };
    if (NAIVE_MANAGED) {
      sidecar.stopManaged(naiveProcess);
      naiveProcess = null;
      const started = await sidecar.startManaged({
        bin: NAIVE_BIN,
        args: ['run', '-c', NAIVE_CONFIG_PATH],
        env: { ...process.env },
        onStdout: (l) => console.log('[naive]', l),
        onStderr: (l) => console.error('[naive]', l),
        waitMs: 1500,
      });
      naiveProcess = started.proc;
      reload = { ok: started.ok, stage: 'managed', error: started.ok ? null : 'caddy-naive exited during startup' };
      naiveStatus = started.ok ? 'running' : 'error';
    } else {
      naiveStatus = 'ok';
    }
    return { applied: true, reloaded: reload.ok, version: version || lastConfigVersion, error: reload.error || null };
  } catch (e) {
    naiveStatus = 'error';
    return { applied: false, reloaded: false, error: String(e && e.message ? e.message : e).slice(0, 300) };
  }
}
