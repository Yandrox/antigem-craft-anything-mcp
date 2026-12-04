#!/usr/bin/env node
// Comprueba que el puente reinicia el CLI si el proceso muere.
// Uso: node bridge/test/restart.mjs --cli /ruta/a/craft-anything-cli

import assert from 'node:assert/strict';
import { createBridge } from '../server.mjs';

const argv = process.argv.slice(2);
const cliIndex = argv.indexOf('--cli');
const cliPath = cliIndex !== -1 ? argv[cliIndex + 1] : process.env.CRAFT_ANYTHING_CLI;
if (!cliPath) {
  process.stderr.write('falta --cli /ruta/a/craft-anything-cli\n');
  process.exit(2);
}

const token = 'restart-token-0123456789abcdef0123456789abcdef';
const bridge = createBridge({ host: '127.0.0.1', port: 0, token, cliPath, childArgs: ['--all-tools'] });

async function health() {
  const response = await fetch(`http://127.0.0.1:${bridge.address().port}/health`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  return response.json();
}

try {
  await bridge.start();
  const first = await health();
  assert.equal(first.child.ready, true);
  assert.ok(first.child.pid);
  process.stdout.write(`  CLI inicial: pid ${first.child.pid}\n`);

  process.kill(first.child.pid, 'SIGKILL');

  const deadline = Date.now() + 15000;
  let second = null;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const current = await health();
    if (current.child.ready && current.child.pid && current.child.pid !== first.child.pid) {
      second = current;
      break;
    }
  }
  assert.ok(second, 'el CLI no se reinició en 15 s');
  assert.ok(second.child.restarts >= 1);
  process.stdout.write(`  CLI reiniciado: pid ${second.child.pid} (intentos: ${second.child.restarts})\n`);

  const response = await fetch(`http://127.0.0.1:${bridge.address().port}/call`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'list_toolsets', arguments: {} }),
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  process.stdout.write('  llamada tras reinicio: ok\n');
  process.stdout.write('\nreinicio verificado\n');
} catch (err) {
  process.stderr.write(`\nFALLO: ${err.message}\n`);
  process.exitCode = 1;
} finally {
  await bridge.stop().catch(() => {});
}
