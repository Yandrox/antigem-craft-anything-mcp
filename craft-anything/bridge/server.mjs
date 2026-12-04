#!/usr/bin/env node
// Puente HTTP local entre AntiGem y el servidor MCP (stdio) de Craft Anything.
//
// El worker de un plugin AntiGem no puede lanzar procesos, pero sí hacer fetch. Este programa
// mantiene vivo `craft-anything-cli mcp`, habla JSON-RPC por stdio y lo expone en 127.0.0.1 con
// un token obligatorio.
//
// Uso:  node server.mjs [opciones]     (--help muestra todas)

import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRIDGE_VERSION = '1.0.0';
const PROTOCOL_VERSION = '2025-06-18';
const MAX_BODY = 8 * 1024 * 1024;
const MAX_TIMEOUT = 10 * 60 * 1000;

function homeDir() {
  return process.env.HOME || os.homedir();
}

function defaultConfigPath() {
  return path.join(homeDir(), '.config', 'craft-anything', 'bridge.json');
}

function defaultCliPath() {
  return path.join(homeDir(), '.local', 'bin', 'craft-anything-cli');
}

function logLine(verbose, ...parts) {
  if (verbose) process.stderr.write(`[bridge] ${parts.join(' ')}\n`);
}

// --- Configuración y token -----------------------------------------------------

function readConfig(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`no se pudo leer ${file}: ${err.message}`);
  }
}

function writeConfig(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export function loadOrCreateToken(file) {
  const cfg = readConfig(file);
  if (typeof cfg.token === 'string' && cfg.token.length >= 32) return { token: cfg.token, created: false };
  const token = randomBytes(32).toString('hex');
  writeConfig(file, { ...cfg, token, createdAt: cfg.createdAt || new Date().toISOString() });
  return { token, created: true };
}

// --- Cliente MCP por stdio -----------------------------------------------------

class McpChild {
  constructor({ cliPath, childArgs = [], requestTimeoutMs = 120000, verbose = false }) {
    this.cliPath = cliPath;
    this.childArgs = childArgs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.verbose = verbose;
    this.child = null;
    this.ready = false;
    this.serverInfo = null;
    this.starting = null;
    this.stopping = false;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderrTail = [];
    this.restarts = 0;
    this.failures = 0;
    this.restartTimer = null;
    this.lastError = null;
  }

  isElf() {
    try {
      const fd = fs.openSync(this.cliPath, 'r');
      const buf = Buffer.alloc(4);
      fs.readSync(fd, buf, 0, 4, 0);
      fs.closeSync(fd);
      return buf[0] === 0x7f && buf.toString('ascii', 1, 4) === 'ELF';
    } catch {
      return false;
    }
  }

  command() {
    if (this.isElf()) {
      const runner = process.env.GLIBC_RUNNER || 'glibc-runner';
      return { file: runner, args: [this.cliPath, 'mcp', ...this.childArgs] };
    }
    return { file: this.cliPath, args: ['mcp', ...this.childArgs] };
  }

  async start() {
    if (this.stopping) throw new Error('el puente se está cerrando');
    if (this.ready && this.child) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      if (!fs.existsSync(this.cliPath)) {
        throw new Error(`no existe el CLI: ${this.cliPath}. Instálalo con craft-anything/scripts/install.sh`);
      }
      // Si quedó un hijo a medio arrancar, se descarta para no duplicarlo.
      if (this.child) {
        const stale = this.child;
        this.child = null;
        try { stale.kill('SIGKILL'); } catch { /* ya terminó */ }
      }
      const { file, args } = this.command();
      logLine(this.verbose, 'iniciando', file, args.join(' '));
      const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
      this.child = child;

      child.on('error', (err) => {
        if (this.child !== child) return;
        this.lastError = err.message;
        this.ready = false;
        this.rejectAll(new Error(`no se pudo lanzar el CLI: ${err.message}`));
      });
      child.on('close', (code, signal) => {
        if (this.child !== child) return;
        this.ready = false;
        this.child = null;
        this.rejectAll(new Error(`el CLI terminó (${signal || code})`));
        if (!this.stopping) this.scheduleRestart();
      });
      child.stdout.on('data', (chunk) => this.onData(chunk));
      child.stderr.on('data', (chunk) => this.onStderr(chunk));

      const init = await this.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'antigem-craft-anything-bridge', version: BRIDGE_VERSION },
        capabilities: {},
      }, 30000);
      this.notify('notifications/initialized', {});
      this.serverInfo = init.serverInfo || null;
      this.ready = true;
      this.failures = 0;
      this.lastError = null;
      logLine(this.verbose, 'CLI listo:', init.serverInfo?.name, init.serverInfo?.version);
      return init;
    })();

    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    this.restarts += 1;
    this.failures += 1;
    if (this.failures > 5) {
      this.lastError = 'el CLI se reinició demasiadas veces; reinicia el puente';
      return;
    }
    const delay = Math.min(1000 * 2 ** (this.failures - 1), 15000);
    logLine(this.verbose, `el CLI se cerró; reintento en ${delay} ms`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start().catch((err) => {
        this.lastError = err.message;
        this.scheduleRestart();
      });
    }, delay);
  }

  onData(chunk) {
    this.buffer += chunk.toString('utf8');
    let index;
    while ((index = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        logLine(this.verbose, 'stdio no JSON:', line.slice(0, 200));
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(Object.assign(new Error(msg.error.message || 'error MCP'), { code: msg.error.code, data: msg.error.data }));
        else entry.resolve(msg.result);
      } else if (msg.method) {
        logLine(this.verbose, 'notificación del CLI:', msg.method);
      }
    }
  }

  onStderr(chunk) {
    const text = chunk.toString('utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      this.stderrTail.push(line);
      if (this.stderrTail.length > 50) this.stderrTail.shift();
    }
  }

  rejectAll(error) {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  send(message) {
    if (!this.child || !this.child.stdin.writable) throw new Error('el CLI no está en marcha');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  notify(method, params) {
    try {
      this.send({ jsonrpc: '2.0', method, params });
    } catch {
      // Si el hijo aún no está listo, la notificación no es imprescindible.
    }
  }

  request(method, params = {}, timeoutMs = this.requestTimeoutMs) {
    return new Promise((resolve, reject) => {
      let id;
      try {
        id = this.nextId++;
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`tiempo agotado esperando ${method} (${timeoutMs} ms)`));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        if (id !== undefined) this.pending.delete(id);
        reject(err);
      }
    });
  }

  async stop() {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.rejectAll(new Error('el puente se está cerrando'));
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3000);
      child.once('close', () => { clearTimeout(timer); resolve(); });
    });
  }
}

// --- Utilidades HTTP -----------------------------------------------------------

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
}

function cors(res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('cuerpo demasiado grande'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('JSON inválido'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req, token) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const given = Buffer.from(match[1]);
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function resultText(result) {
  if (!result || !Array.isArray(result.content)) return '';
  return result.content
    .map((item) => (item && item.type === 'text' ? item.text : `[${item?.type || 'contenido'}]`))
    .join('\n');
}

// --- Puente --------------------------------------------------------------------

export function createBridge(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = Number.isInteger(options.port) ? options.port : 8787;
  const token = options.token;
  if (!token || token.length < 32) throw new Error('el puente necesita un token de al menos 32 caracteres');
  const cliPath = options.cliPath || defaultCliPath();
  const verbose = Boolean(options.verbose);
  const requestTimeoutMs = options.requestTimeoutMs || 120000;

  const mcp = new McpChild({ cliPath, childArgs: options.childArgs || [], requestTimeoutMs, verbose });
  let toolsCache = null;
  let toolsCachedAt = 0;

  async function allTools(refresh = false) {
    if (!refresh && toolsCache && Date.now() - toolsCachedAt < 60000) return toolsCache;
    const tools = [];
    let cursor;
    do {
      const page = await mcp.request('tools/list', cursor ? { cursor } : {});
      if (Array.isArray(page.tools)) tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    toolsCache = tools;
    toolsCachedAt = Date.now();
    return tools;
  }

  async function ensureReady() {
    if (mcp.ready) return;
    await mcp.start();
  }

  async function handleMcp(message) {
    const { id, method, params } = message || {};
    if (!method) return { jsonrpc: '2.0', id, error: { code: -32600, message: 'falta method' } };

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'craft-anything-bridge', version: BRIDGE_VERSION },
          instructions: 'Puente local hacia Craft Anything. Usa tools/list y tools/call.',
        },
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

    try {
      let result;
      if (method === 'tools/list') {
        result = { tools: await allTools(Boolean(params?.refresh)) };
      } else if (method === 'tools/call') {
        result = await mcp.request('tools/call', {
          name: params?.name,
          arguments: params?.arguments || {},
        }, Math.min(params?.timeoutMs || requestTimeoutMs, MAX_TIMEOUT));
        if (['enable_toolset', 'disable_toolset', 'list_toolsets'].includes(params?.name)) toolsCache = null;
      } else {
        result = await mcp.request(method, params || {});
      }
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      return { jsonrpc: '2.0', id, error: { code: err.code || -32603, message: err.message, data: err.data } };
    }
  }

  const server = http.createServer(async (req, res) => {
    cors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const authed = isAuthorized(req, token);

    if (req.method === 'GET' && url.pathname === '/health') {
      const base = {
        ok: true,
        name: 'craft-anything-bridge',
        version: BRIDGE_VERSION,
        cli: { exists: fs.existsSync(cliPath) },
        child: { ready: mcp.ready, pid: mcp.child?.pid || null, restarts: mcp.restarts },
        engine: mcp.serverInfo ? { name: mcp.serverInfo.name, version: mcp.serverInfo.version } : null,
      };
      if (authed) {
        base.cli.path = cliPath;
        base.child.stderrTail = mcp.stderrTail;
      }
      sendJson(res, 200, base);
      return;
    }

    if (!authed) {
      sendJson(res, 401, { error: 'falta el token: usa Authorization: Bearer <token>' });
      return;
    }

    try {
      if (req.method === 'GET' && url.pathname === '/tools') {
        await ensureReady();
        const q = (url.searchParams.get('q') || '').toLowerCase();
        const toolset = (url.searchParams.get('toolset') || '').toLowerCase();
        const withSchema = url.searchParams.get('schema') === '1';
        const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '40', 10) || 40, 1), 200);
        const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);
        const refresh = url.searchParams.get('refresh') === '1';
        const tools = await allTools(refresh);
        const filtered = tools.filter((tool) => {
          if (toolset && String(tool.toolset || '').toLowerCase() !== toolset) return false;
          if (!q) return true;
          return [tool.name, tool.title, tool.description, tool.toolset]
            .some((value) => String(value || '').toLowerCase().includes(q));
        });
        sendJson(res, 200, {
          total: filtered.length,
          offset,
          limit,
          tools: filtered.slice(offset, offset + limit).map((tool) => {
            const item = {
              name: tool.name,
              title: tool.title || tool.name,
              description: tool.description || '',
              toolset: tool.toolset || null,
            };
            if (withSchema) item.inputSchema = tool.inputSchema;
            return item;
          }),
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/call') {
        const body = await readJson(req);
        if (typeof body.tool !== 'string' || !body.tool.trim()) {
          sendJson(res, 400, { error: 'falta tool' });
          return;
        }
        await ensureReady();
        const timeout = Math.min(Number(body.timeoutMs) || requestTimeoutMs, MAX_TIMEOUT);
        const result = await mcp.request('tools/call', {
          name: body.tool,
          arguments: body.arguments || {},
        }, timeout);
        if (['enable_toolset', 'disable_toolset', 'list_toolsets'].includes(body.tool)) toolsCache = null;
        sendJson(res, 200, { ok: !result.isError, text: resultText(result), result });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/mcp') {
        const body = await readJson(req);
        if (Array.isArray(body)) {
          sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'no se admiten lotes' } });
          return;
        }
        if (String(body.method || '').startsWith('notifications/')) {
          res.writeHead(202);
          res.end();
          return;
        }
        await ensureReady();
        sendJson(res, 200, await handleMcp(body));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/') {
        sendJson(res, 200, {
          name: 'craft-anything-bridge',
          version: BRIDGE_VERSION,
          endpoints: ['/health', '/tools', '/call', '/mcp'],
        });
        return;
      }

      sendJson(res, 404, { error: 'ruta no encontrada' });
    } catch (err) {
      const status = err.status || (mcp.ready ? 502 : 503);
      sendJson(res, status, {
        error: err.message,
        ...(mcp.lastError ? { hint: mcp.lastError } : {}),
      });
    }
  });

  return {
    server,
    mcp,
    token,
    cliPath,
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
      });
      try {
        await mcp.start();
      } catch (err) {
        mcp.lastError = err.message;
        logLine(verbose, 'el CLI no arrancó:', err.message);
      }
      return server.address();
    },
    async stop() {
      await mcp.stop();
      await new Promise((resolve) => server.close(resolve));
    },
    address() {
      return server.address();
    },
  };
}

// --- CLI -----------------------------------------------------------------------

function usage() {
  return `Uso: node bridge/server.mjs [opciones]

Expone el MCP de Craft Anything en http://127.0.0.1:8787 con token obligatorio.

Opciones:
  --port N            Puerto (por defecto 8787; 0 elige uno libre).
  --host H            Interfaz (por defecto 127.0.0.1).
  --cli PATH          Ruta al CLI (por defecto ~/.local/bin/craft-anything-cli).
  --config PATH       Archivo del token (por defecto ~/.config/craft-anything/bridge.json).
  --timeout MS        Tiempo máximo por petición (por defecto 120000).
  --project PATH      Proyecto .cany para el motor (si se repite, gana el último).
  --inbox PATH        Carpeta de preguntas/aprobaciones del motor.
  --deep              Modo profundo: expone las 323 herramientas (lee dentro del objetivo).
  --restricted        Modo restringido para hosts compartidos.
  --allow-run         Permite herramientas que ejecutan código o cambian el dispositivo.
  --allow-web         Permite herramientas web en modo restringido.
  --allow-capture     Permite capturas web en modo restringido.
  --no-all-tools      No pasa --all-tools al motor.
  --print-token       Muestra el token por stdout (útil para emparejar una vez).
  --verbose           Registra el tráfico del puente en stderr.
  -h, --help          Muestra esta ayuda.

Por defecto el motor arranca en Clean room: 108 herramientas visibles. Con --deep
expone las 323 declaradas, incluidas las que leen dentro del objetivo.`;
}

function parseArgs(argv) {
  const opts = {
    host: '127.0.0.1',
    port: 8787,
    cliPath: defaultCliPath(),
    config: process.env.CRAFT_ANYTHING_BRIDGE_CONFIG || defaultConfigPath(),
    childArgs: ['--all-tools'],
    timeout: 120000,
    verbose: false,
    printToken: false,
    help: false,
  };

  const need = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} necesita un valor`);
    return argv[i + 1];
  };

  const setPair = (flag, value) => {
    const index = opts.childArgs.indexOf(flag);
    if (index !== -1) opts.childArgs.splice(index, 2);
    opts.childArgs.push(flag, value);
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--help': case '-h': opts.help = true; break;
      case '--port': opts.port = parseInt(need(i, arg), 10); i += 1; break;
      case '--host': opts.host = need(i, arg); i += 1; break;
      case '--cli': opts.cliPath = need(i, arg); i += 1; break;
      case '--config': opts.config = need(i, arg); i += 1; break;
      case '--timeout': opts.timeout = parseInt(need(i, arg), 10); i += 1; break;
      case '--project': setPair('--project', need(i, arg)); i += 1; break;
      case '--inbox': setPair('--inbox', need(i, arg)); i += 1; break;
      case '--no-all-tools': opts.childArgs = opts.childArgs.filter((v) => v !== '--all-tools'); break;
      case '--restricted': case '--allow-web': case '--allow-capture': case '--allow-run': case '--deep':
        opts.childArgs.push(arg);
        break;
      case '--print-token': opts.printToken = true; break;
      case '--verbose': opts.verbose = true; break;
      default: throw new Error(`opción desconocida: ${arg} (usa --help)`);
    }
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error('puerto inválido');
  if (!Number.isInteger(opts.timeout) || opts.timeout < 1000) throw new Error('timeout inválido');
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`error: ${err.message}\n`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(usage() + '\n');
    return;
  }

  const { token, created } = loadOrCreateToken(opts.config);
  const bridge = createBridge({
    host: opts.host,
    port: opts.port,
    token,
    cliPath: opts.cliPath,
    childArgs: opts.childArgs,
    requestTimeoutMs: opts.timeout,
    verbose: opts.verbose,
  });

  const address = await bridge.start();
  writeConfig(opts.config, {
    ...readConfig(opts.config),
    port: address.port,
    pid: process.pid,
    updatedAt: new Date().toISOString(),
  });
  const shown = `http://${opts.host}:${address.port}`;
  process.stdout.write(`Craft Anything bridge ${BRIDGE_VERSION}\n`);
  process.stdout.write(`  escuchando: ${shown}\n`);
  process.stdout.write(`  token: ${opts.config}${created ? ' (creado, 0600)' : ' (0600)'}\n`);
  if (opts.printToken) process.stdout.write(`  valor: ${token}\n`);
  process.stdout.write(`  CLI: ${opts.cliPath}${fs.existsSync(opts.cliPath) ? '' : ' (no instalado)'}\n`);
  if (!fs.existsSync(opts.cliPath)) {
    process.stdout.write('  instala el CLI con craft-anything/scripts/install.sh y reinicia el puente\n');
  }
  process.stdout.write(`  herramientas: ${shown}/tools (Authorization: Bearer <token>)\n`);

  const shutdown = async () => {
    process.stdout.write('\ncerrando…\n');
    await bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    process.stderr.write(`error: ${err.message}\n`);
    process.exit(1);
  });
}
