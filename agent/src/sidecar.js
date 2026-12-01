// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
//
// Reusable sidecar process supervision template.
//
// Mirrors Lucx-ui's tunnel.Manager (Ensure/Reconcile) but as lightweight
// Node helpers: a sidecar is a long-running child process whose desired
// state is converged toward on every apply. New protocols register a spec
// here and implement an apply* function in index.js.
//
// Usage (see docs/sidecar-roadmap.md, Phase 1):
//
//   const sidecar = require('./sidecar');
//   const proc = await sidecar.startManaged({
//     bin: process.env.MY_BIN || 'mybin',
//     args: ['run', '-c', '/etc/xss-agent/my.conf'],
//     onStdout: (l) => console.log('[my]', l),
//     onStderr: (l) => console.error('[my]', l),
//     waitMs: 800,
//   });
//   // proc = { proc, ok }
//   sidecar.stopManaged(proc.proc);
//
//   const reload = await sidecar.reloadManaged({
//     managed: process.env.MY_MANAGED === 'true',
//     start: async () => (await sidecar.startManaged({...})).ok,
//     service: process.env.MY_SERVICE || 'my',
//   });
//
//   const hash = sidecar.configHash(configObject);
//
// Conventions for a new sidecar (checklist):
//   1. Binary in agent Docker image (arch-specific, via build-arg INCLUDE_*).
//   2. Env vars: *_BIN, *_CONFIG_PATH, *_MANAGED, *_SERVICE (whitelisted in
//      install.sh write_agent_env and .agent.env).
//   3. Process handle + status variable in index.js (e.g. myProcess, myStatus).
//   4. applyMyConfig(config, version): validate, hash-check, write file,
//      test (bin's test command), backup, reload, update status/hash/version.
//   5. Backend: config-generator entry + subscription link builder + DTO.
//   6. Frontend: form + docs + '?' hints.
//   7. Tests in agent/src/*.test.js using this module.

'use strict';

const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const crypto = require('crypto');

const run = promisify(execFile);

/**
 * Stop a managed child process (best-effort SIGTERM).
 * @param {import('child_process').ChildProcess|null} proc
 */
function stopManaged(proc) {
  if (!proc) return;
  try { proc.kill('SIGTERM'); } catch (e) { /* ignore */ }
}

/**
 * Spawn a managed child process and wait briefly to confirm it stayed alive.
 * @param {object} opts
 * @param {string} opts.bin
 * @param {string[]} opts.args
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {Array} [opts.stdio]
 * @param {(line:string)=>void} [opts.onStdout]
 * @param {(line:string)=>void} [opts.onStderr]
 * @param {number} [opts.waitMs]
 * @returns {Promise<{proc: ChildProcess, ok: boolean}>}
 */
async function startManaged(opts) {
  const {
    bin,
    args = [],
    env,
    stdio = ['ignore', 'pipe', 'pipe'],
    onStdout,
    onStderr,
    waitMs = 800,
  } = opts || {};

  const proc = spawn(bin, args, { stdio, env: env || process.env });

  if (onStdout && proc.stdout) {
    proc.stdout.on('data', (d) => {
      const line = String(d).trim();
      if (line) onStdout(line);
    });
  }
  if (onStderr && proc.stderr) {
    proc.stderr.on('data', (d) => {
      const line = String(d).trim();
      if (line) onStderr(line);
    });
  }

  await new Promise((resolve) => setTimeout(resolve, waitMs));
  const ok = proc.exitCode === null;
  return { proc, ok };
}

/**
 * Converge process state: managed mode restarts the child; otherwise use
 * systemctl reload-or-restart with a restart fallback.
 * @param {object} opts
 * @param {boolean} opts.managed
 * @param {()=>Promise<boolean>} opts.start  returns true on success
 * @param {string} opts.service             systemd unit name
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ok:boolean, stage:string, error:string|null}>}
 */
async function reloadManaged(opts) {
  const { managed, start, service, timeoutMs = 10000 } = opts || {};
  if (managed) {
    const ok = await start();
    return { ok, stage: 'managed', error: ok ? null : 'exited during startup' };
  }
  let reload;
  try {
    const r = await run('systemctl', ['reload-or-restart', service], timeoutMs);
    reload = { ok: r.code === 0 || r.code === undefined, stderr: r.stderr };
  } catch (e) {
    reload = { ok: false, stderr: String(e && e.message ? e.message : e) };
  }
  if (reload.ok) return { ok: true, stage: 'reload' };
  try {
    const r = await run('systemctl', ['restart', service], timeoutMs);
    const ok = r.code === 0 || r.code === undefined;
    return { ok, stage: 'restart', error: ok ? null : (r.stderr || String(r)) };
  } catch (e) {
    return { ok: false, stage: 'restart', error: String(e && e.message ? e.message : e) };
  }
}

/**
 * Stable SHA-256 fingerprint of a config object (for skip-if-unchanged).
 * @param {any} config
 * @returns {string}
 */
function configHash(config) {
  return crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

/**
 * Run a one-shot command (e.g. config validation) and return {ok, stdout, stderr}.
 * @param {string} cmd
 * @param {string[]} [args]
 * @param {number} [timeoutMs]
 * @returns {Promise<{ok:boolean, stdout:string, stderr:string, code:number}>}
 */
async function runCommand(cmd, args = [], timeoutMs = 8000) {
  try {
    const r = await run(cmd, args, { timeout: timeoutMs, encoding: 'utf8' });
    return { ok: true, stdout: r.stdout || '', stderr: r.stderr || '', code: 0 };
  } catch (e) {
    return {
      ok: false,
      stdout: (e && e.stdout) || '',
      stderr: (e && e.stderr) || String(e && e.message ? e.message : e),
      code: (e && typeof e.code === 'number') ? e.code : 1,
    };
  }
}

/**
 * Registry of known sidecars. New protocols add an entry here (metadata only;
 * the apply* function lives in index.js and uses the helpers above).
 *
 * Each entry: { name, bin, configPath, managedEnv, serviceEnv, defaultPort }
 */
const SIDECARS = {
  xray: {
    name: 'xray',
    binEnv: 'XRAY_BIN',
    binDefault: 'xray',
    configPathEnv: 'XRAY_CONFIG_PATH',
    configPathDefault: '/etc/xray/config.json',
    managedEnv: 'XRAY_MANAGED',
    serviceEnv: 'XRAY_SERVICE',
    serviceDefault: 'xray',
  },
  singbox: {
    name: 'singbox',
    binEnv: 'SINGBOX_BIN',
    binDefault: '/usr/local/bin/sing-box',
    configPathEnv: 'SINGBOX_CONFIG_PATH',
    configPathDefault: '/etc/sing-box/config.json',
    managedEnv: 'SINGBOX_MANAGED',
    serviceEnv: 'SINGBOX_SERVICE',
    serviceDefault: 'sing-box',
  },
  // Future (Phase 2+): amneziawg, naive, qwdtt, ...
};

function sidecarSpec(name) {
  const s = SIDECARS[name];
  if (!s) return null;
  return {
    name: s.name,
    bin: process.env[s.binEnv] || s.binDefault,
    configPath: process.env[s.configPathEnv] || s.configPathDefault,
    managed: process.env[s.managedEnv] === 'true',
    service: process.env[s.serviceEnv] || s.serviceDefault,
  };
}

module.exports = {
  stopManaged,
  startManaged,
  reloadManaged,
  configHash,
  runCommand,
  run,
  SIDECARS,
  sidecarSpec,
};
