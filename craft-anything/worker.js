// Herramientas MCP del plugin Craft Anything.
// El worker no puede lanzar procesos: habla por HTTP con el puente local, que a su vez mantiene
// vivo `craft-anything-cli mcp`. El token se lee del archivo que crea el puente.

const CONFIG_PATH = '~/.config/craft-anything/bridge.json';
const HOOK_PATH = '~/.config/craft-anything/autostart.sh';
const JOB_STATE_PATH = '~/.config/craft-anything/boot-job.state';
const DEFAULT_PORT = 8787;
const MAX_TOOL_TIMEOUT = 170000; // el host corta a los 180 s
const DEFAULT_PROJECTS = ['~/Documents/Craft Anything', '/sdcard/Documents/Craft Anything'];

async function autostartState() {
  const lines = [];
  let hook = false;
  try {
    await chrome.antigem.readFile({path: HOOK_PATH});
    hook = true;
  } catch { /* sin gancho */ }
  let rc = false;
  for (const file of ['~/.bashrc', '~/.profile']) {
    try {
      const text = await chrome.antigem.readFile({path: file});
      if (text.includes('craft-anything autostart')) rc = true;
    } catch { /* archivo ausente */ }
  }
  let job = false;
  try {
    await chrome.antigem.readFile({path: JOB_STATE_PATH});
    job = true;
  } catch { /* sin tarea persistente */ }
  if (hook && rc && job) lines.push('Autoarranque: activo (terminal, ~/.bashrc y tarea de Android)');
  else if (hook && rc) lines.push('Autoarranque: activo (terminal y ~/.bashrc)');
  else if (hook || rc) lines.push('Autoarranque: parcial · ejecuta scripts/autostart.sh install');
  else lines.push('Autoarranque: no instalado · bash scripts/autostart.sh install');
  return lines;
}

function textResult(text) {
  return {content: [{type: 'text', text}]};
}

function errorResult(text) {
  return {content: [{type: 'text', text}], isError: true};
}

async function readBridgeConfig() {
  try {
    const raw = await chrome.antigem.readFile({path: CONFIG_PATH});
    return JSON.parse(raw);
  } catch (err) {
    if (err && /no such|not found|ENOENT/i.test(String(err.message))) return null;
    throw new Error(`No se pudo leer ${CONFIG_PATH}: ${err.message}`);
  }
}

function baseFor(config, portArg) {
  const port = Number.isInteger(portArg) ? portArg : Number(config?.port) || DEFAULT_PORT;
  return `http://127.0.0.1:${port}`;
}

async function bridgeJson(pathname, options = {}) {
  const config = options.config === undefined ? await readBridgeConfig() : options.config;
  if (!config?.token && pathname !== '/health') {
    throw new Error(requireTokenMessage());
  }
  const base = baseFor(config, options.port);
  const timeout = Math.max(1000, options.timeoutMs || 30000);
  const headers = {};
  if (config?.token) headers.authorization = `Bearer ${config.token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response;
  try {
    response = await fetch(base + pathname, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`El puente no respondió en ${timeout} ms (${base}).`);
    }
    throw new Error(
      `No se pudo conectar con el puente en ${base}. ` +
      'Arráncalo con: ' +
      'craft-anything-bridge ensure (o ~/.local/bin/craft-anything-bridge start)',
    );
  } finally {
    clearTimeout(timer);
  }

  const body = await response.text();
  let json = null;
  try { json = body ? JSON.parse(body) : null; } catch { /* texto plano */ }
  if (!response.ok) {
    const message = json?.error || body || `HTTP ${response.status}`;
    const hint = json?.hint ? ` — ${json.hint}` : '';
    throw new Error(`Puente ${response.status}: ${message}${hint}`);
  }
  return json ?? body;
}

function requireTokenMessage() {
  return [
    'El puente todavía no está configurado.',
    '',
    'Arranca el puente:',
    '  ~/.local/bin/craft-anything-bridge start',
    '',
    'Instala el autoarranque (una vez):',
    '  bash ~/extensions/craft-anything/scripts/autostart.sh install',
    '',
    'La primera vez crea el token en ~/.config/craft-anything/bridge.json (0600).',
    'Después vuelve a llamar a esta herramienta.',
  ].join('\n');
}

async function caStatus(args = {}) {
  let config = null;
  let configError = null;
  try {
    config = await readBridgeConfig();
  } catch (err) {
    configError = err.message;
  }

  const port = args.port || config?.port || DEFAULT_PORT;
  const base = `http://127.0.0.1:${port}`;
  let health;
  try {
    health = await bridgeJson('/health', {config, port, timeoutMs: 5000});
  } catch (err) {
    return textResult([
      `Puente: no disponible en ${base}`,
      `Motivo: ${err.message}`,
      '',
      ...(config?.token ? [] : [requireTokenMessage(), '']),
      'Arranque:',
      '  ~/.local/bin/craft-anything-bridge ensure',
      '  ~/.local/bin/craft-anything-bridge start --deep   (con permiso: 323 herramientas)',
      '',
      ...(await autostartState()),
    ].join('\n'));
  }

  const cli = health.cli?.exists ? 'instalado' : 'no instalado';
  const child = health.child?.ready ? 'listo' : 'parado';
  const engine = health.engine ? `${health.engine.name} ${health.engine.version}` : 'sin versión';
  const lines = [
    `Puente: OK en ${base} (v${health.version})`,
    `CLI: ${cli}`,
    `Motor: ${child} · ${engine} · reinicios: ${health.child?.restarts ?? 0}`,
    `Token: ${config?.token ? CONFIG_PATH : 'no encontrado'}`,
    ...(await autostartState()),
  ];
  if (configError) lines.push(`Aviso: ${configError}`);
  if (!config?.token) {
    lines.push(
      '',
      'El puente está vivo pero el plugin no encuentra el token.',
      'Reinicia el puente para que vuelva a escribir ~/.config/craft-anything/bridge.json.',
    );
  }
  if (health.child?.stderrTail?.length) {
    lines.push('', 'Últimas líneas del motor:', ...health.child.stderrTail.slice(-8).map((line) => `  ${line}`));
  }
  if (!health.cli?.exists) {
    lines.push('', 'Instala el CLI:', '  bash ~/extensions/craft-anything/scripts/install.sh');
  } else if (!health.child?.ready) {
    lines.push('', 'El puente está vivo pero el motor no arrancó. Revisa el mensaje y reinicia el puente.');
  }
  return textResult(lines.join('\n'));
}

async function caTools(args = {}) {
  const params = new URLSearchParams();
  if (typeof args.query === 'string' && args.query.trim()) params.set('q', args.query.trim());
  if (typeof args.toolset === 'string' && args.toolset.trim()) params.set('toolset', args.toolset.trim());
  if (Number.isInteger(args.limit)) params.set('limit', String(Math.min(Math.max(args.limit, 1), 200)));
  if (Number.isInteger(args.offset)) params.set('offset', String(Math.max(args.offset, 0)));
  if (args.schema === true) params.set('schema', '1');
  if (args.refresh === true) params.set('refresh', '1');

  const data = await bridgeJson(`/tools${params.toString() ? `?${params}` : ''}`, {
    port: args.port,
    timeoutMs: 30000,
  });

  if (args.schema === true) {
    return textResult(JSON.stringify(data, null, 2));
  }
  const lines = [
    `Herramientas: ${data.total} (desde ${data.offset}, límite ${data.limit})`,
    '',
  ];
  for (const tool of data.tools) {
    const description = String(tool.description || '').replace(/\s+/g, ' ').slice(0, 240);
    const toolset = tool.toolset ? ` [${tool.toolset}]` : '';
    lines.push(`- ${tool.name}${toolset}: ${description}`);
  }
  if (data.offset + data.tools.length < data.total) {
    lines.push('', `Hay más: usa offset=${data.offset + data.tools.length} para continuar.`);
  }
  return textResult(lines.join('\n'));
}

async function caCall(args = {}) {
  if (typeof args.tool !== 'string' || !args.tool.trim()) {
    return errorResult('Falta tool: indica el nombre exacto de una herramienta del motor.');
  }
  if (args.arguments !== undefined && (typeof args.arguments !== 'object' || args.arguments === null || Array.isArray(args.arguments))) {
    return errorResult('arguments debe ser un objeto JSON.');
  }
  const timeoutMs = Number.isInteger(args.timeoutMs)
    ? Math.min(Math.max(args.timeoutMs, 1000), MAX_TOOL_TIMEOUT)
    : 120000;

  const data = await bridgeJson('/call', {
    method: 'POST',
    body: {tool: args.tool, arguments: args.arguments || {}, timeoutMs},
    port: args.port,
    timeoutMs: timeoutMs + 5000,
  });

  const text = data.text || JSON.stringify(data.result, null, 2);
  if (data.ok === false) return errorResult(text || 'El motor marcó la llamada como error.');
  return textResult(text || '(sin salida)');
}

async function caProjects(args = {}) {
  const candidates = [];
  if (typeof args.root === 'string' && args.root.trim()) candidates.push(args.root.trim());
  else candidates.push(...DEFAULT_PROJECTS);

  let root = null;
  let lastError = null;
  for (const candidate of candidates) {
    try {
      const stat = await chrome.antigem.stat({path: candidate});
      if (stat.isDirectory === true || stat.isFile === false) { root = candidate; break; }
      lastError = `${candidate}: no es una carpeta`;
    } catch (err) {
      lastError = `${candidate}: ${err.message || err}`;
    }
  }
  if (!root) {
    return textResult([
      'No encontré una carpeta de proyectos.',
      ...(lastError ? [`Último error: ${lastError}`] : []),
      'Pasos:',
      '  1. Crea o abre un proyecto con las herramientas del motor (ca_tools query=project).',
      '  2. Vuelve a llamar con root="/ruta/a/Documents/Craft Anything".',
    ].join('\n'));
  }

  const entries = await chrome.antigem.listFiles({path: root, recursive: true, limit: 500});
  const manifests = entries.filter((entry) => entry.isFile && entry.name === 'craft.json').slice(0, 50);
  if (!manifests.length) {
    return textResult(`No hay proyectos (craft.json) dentro de ${root}.`);
  }

  const lines = [`Proyectos en ${root} (${manifests.length})`, ''];
  for (const entry of manifests) {
    const dir = entry.path.replace(/\/craft\.json$/, '');
    let summary = '';
    try {
      const raw = await chrome.antigem.readFile({path: entry.path});
      const data = JSON.parse(raw);
      const bits = [data.name || data.title, data.subject, data.target].filter(Boolean).slice(0, 2);
      if (bits.length) summary = ` — ${bits.join(' · ')}`;
      if (data.status) summary += ` [${data.status}]`;
    } catch { /* craft.json ilegible */ }
    lines.push(`- ${dir}${summary}`);
  }
  return textResult(lines.join('\n'));
}

async function caHelp() {
  return textResult([
    'Craft Anything desde AntiGem',
    '',
    '1. CLI instalado:  bash ~/extensions/craft-anything/scripts/install.sh',
    '   (también instala el autoarranque del puente)',
    '2. Puente vivo:    ~/.local/bin/craft-anything-bridge ensure',
    '                   start --deep para 323 herramientas (lee dentro del objetivo)',
    '   Autoarranque:   bash ~/extensions/craft-anything/scripts/autostart.sh install',
    '3. Estado:         ca_status',
    '4. Catálogo:       ca_tools { "query": "android", "limit": 20 }',
    '5. Ejecutar:       ca_call { "tool": "list_toolsets", "arguments": {} }',
    '',
    'La guía completa está en la skill "craft-anything" (get_skill).',
    'El puente escucha solo en 127.0.0.1 y exige el token de ~/.config/craft-anything/bridge.json.',
    'No muestres ese token ni lo incluyas en resultados.',
  ].join('\n'));
}

const handlers = {
  ca_status: caStatus,
  ca_tools: caTools,
  ca_call: caCall,
  ca_projects: caProjects,
  ca_help: caHelp,
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'mcp_tool_call') return;
  const handler = handlers[message.tool];
  if (!handler) {
    sendResponse(errorResult(`Herramienta desconocida: ${message.tool}`));
    return;
  }
  Promise.resolve()
    .then(() => handler(message.args || {}))
    .then(sendResponse, (err) => sendResponse(errorResult(err.message || String(err))));
  return true;
});
