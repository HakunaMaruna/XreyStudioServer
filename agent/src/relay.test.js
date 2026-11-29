// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { applyRelays, getRelayStatus } = require('./relay');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

test('direct relay keeps a connected idle socket beyond the 3s connect timeout', async (t) => {
  const targetPort = await freePort();
  const listenPort = await freePort();
  const target = net.createServer((socket) => socket.pipe(socket));
  await new Promise((resolve) => target.listen(targetPort, '127.0.0.1', resolve));

  t.after(() => {
    applyRelays([]);
    target.close();
  });

  const result = applyRelays([{
    id: 'idle-keepalive',
    listenPort,
    targetHost: '127.0.0.1',
    targetPort,
    enabled: true,
    mode: 'direct',
  }]);
  assert.equal(result.started, 1);

  for (let i = 0; i < 50; i += 1) {
    if (getRelayStatus().find((relay) => relay.id === 'idle-keepalive')?.listening) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  const client = net.createConnection({ host: '127.0.0.1', port: listenPort });
  t.after(() => client.destroy());
  await new Promise((resolve, reject) => {
    client.once('connect', resolve);
    client.once('error', reject);
  });

  // No traffic for longer than the 3s connection timeout: the established
  // session must survive, not be torn down as if the connect had stalled.
  await new Promise((resolve) => setTimeout(resolve, 3500));
  assert.equal(client.destroyed, false, 'idle relay connection was closed');

  const echoed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('echo timeout')), 2000);
    client.once('data', (chunk) => {
      clearTimeout(timer);
      resolve(chunk.toString());
    });
    client.once('error', reject);
  });
  client.write('ping');
  assert.equal(await echoed, 'ping');
});
