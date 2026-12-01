// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sidecar = require('./sidecar');

test('configHash is stable and differs for different input', () => {
  const a = sidecar.configHash({ foo: 1, bar: [2, 3] });
  const b = sidecar.configHash({ foo: 1, bar: [2, 3] });
  const c = sidecar.configHash({ foo: 2, bar: [2, 3] });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a.length, 64);
});

test('runCommand reports success for a trivial command', async () => {
  const r = await sidecar.runCommand(process.execPath, ['--version']);
  assert.equal(r.ok, true);
  assert.match(r.stdout, /v\d+/);
});

test('runCommand reports failure for a missing binary', async () => {
  const r = await sidecar.runCommand('/definitely/not/a/binary', []);
  assert.equal(r.ok, false);
});

test('startManaged + stopManaged: process stays alive then stops', async (t) => {
  const started = await sidecar.startManaged({
    bin: process.execPath,
    args: ['-e', 'setInterval(()=>{},1000)'],
    waitMs: 300,
  });
  assert.equal(started.ok, true);
  assert.ok(started.proc);
  assert.equal(started.proc.exitCode, null);
  sidecar.stopManaged(started.proc);
  await new Promise((resolve) => {
    if (started.proc.exitCode !== null) return resolve();
    started.proc.once('exit', resolve);
    setTimeout(resolve, 1000);
  });
  assert.ok(started.proc.exitCode !== null || started.proc.signalCode !== null);
});

test('sidecarSpec returns known sidecars and null for unknown', () => {
  const x = sidecar.sidecarSpec('xray');
  assert.ok(x);
  assert.equal(x.name, 'xray');
  assert.ok(x.bin);
  assert.ok(x.configPath);
  const none = sidecar.sidecarSpec('nope');
  assert.equal(none, null);
});

test('reloadManaged in managed mode calls start and reports stage', async () => {
  let called = 0;
  const r = await sidecar.reloadManaged({
    managed: true,
    start: async () => { called++; return true; },
    service: 'x',
  });
  assert.equal(called, 1);
  assert.equal(r.ok, true);
  assert.equal(r.stage, 'managed');
});
