#!/usr/bin/env node
// Prueba de humo del puente contra el CLI real.
// Uso: node bridge/test/smoke.mjs --cli /ruta/a/craft-anything-cli

import assert from 'node:assert/strict';
import { createBridge } from '../server.mjs';

const argv = process.argv.slice(2);
const cliIndex = argv.indexOf('--cli');
const cliPath = cliIndex !== -1 ? argv[cliIndex + 1] : process.env.CRAFT_ANYTHING_CLI;
if (!cliPath) {
  process.stderr.write('falta --cli /ruta/a/craft-anything-cli\n');
  process.exit(2);
}

const deep = process.env.SMOKE_DEEP === '1';
const token = 'test-token-0123456789abcdef0123456789abcdef';
const bridge = createBridge({
  host: '127.0.0.1',
  port: 0,
  token,
  cliPath,
  childArgs: ['--all-tools', ...(deep ? ['--deep'] : [])],
  verbose: Boolean(process.env.VERBOSE),
});

let base = '';
let passed = 0;

async function request(path, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (auth) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* texto plano */ }
  return { status: response.status, json, text };
}

function ok(name) {
  passed += 1;
  process.stdout.write(`  ok ${passed} - ${name}\n`);
}

try {
  const address = await bridge.start();
  base = `http://127.0.0.1:${address.port}`;

  const health = await request('/health', { auth: false });
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.cli.exists, true);
  assert.equal(health.json.child.ready, true, 'el CLI no llegó a estar listo');
  ok('health sin token');

  const denied = await request('/tools', { auth: false });
  assert.equal(denied.status, 401);
  ok('token obligatorio');

  const tools = await request('/tools?limit=5');
  assert.equal(tools.status, 200, tools.text);
  assert.ok(tools.json.total > 100, `solo ${tools.json.total} herramientas`);
  assert.equal(tools.json.tools.length, 5);
  assert.ok(tools.json.tools.every((tool) => tool.name && tool.description));
  ok(`catálogo paginado (${tools.json.total} herramientas)`);

  const filtered = await request(`/tools?q=${deep ? 'frida' : 'adb'}&limit=3&schema=1`);
  assert.equal(filtered.status, 200, filtered.text);
  assert.ok(filtered.json.total >= 1);
  assert.ok(filtered.json.tools[0].inputSchema);
  ok(`${deep ? 'modo profundo' : 'modo normal'}: filtro por texto y esquema`);

  const call = await request('/call', {
    method: 'POST',
    body: { tool: 'list_toolsets', arguments: {} },
  });
  assert.equal(call.status, 200, call.text);
  assert.equal(call.json.ok, true);
  assert.ok(call.json.text.length > 0);
  ok('llamada a list_toolsets');

  const init = await request('/mcp', {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
  });
  assert.equal(init.status, 200, init.text);
  assert.equal(init.json.result.serverInfo.name, 'craft-anything-bridge');
  ok('initialize por /mcp');

  const list = await request('/mcp', {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  });
  assert.equal(list.status, 200, list.text);
  assert.ok(list.json.result.tools.length > 100);
  ok('tools/list por /mcp');

  const note = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(note.status, 202);
  ok('notificación MCP');

  const missing = await request('/call', {
    method: 'POST',
    body: { tool: 'esta_herramienta_no_existe', arguments: {} },
  });
  assert.equal(missing.status, 200, missing.text);
  assert.equal(missing.json.ok, false);
  assert.ok(missing.json.text.length > 0);
  ok('herramienta inexistente marcada como error MCP');

  process.stdout.write(`\n${passed} pruebas superadas\n`);
} catch (err) {
  process.stderr.write(`\nFALLO: ${err.message}\n`);
  process.exitCode = 1;
} finally {
  await bridge.stop().catch(() => {});
}
